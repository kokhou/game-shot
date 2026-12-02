import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { run, fixture, tmp, imageSize, pngPixels } from "./helpers.mjs";

test("clean page: exit 0, no errors, phone-sized JPEG", () => {
  const out = join(tmp(), "clean.jpg");
  const r = run([fixture("clean.html"), out, "--wait", "200"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.errors, []);
  assert.equal(r.json.out, out);
  assert.deepEqual(imageSize(out), { width: 780, height: 1688 });
});

test("page with JS errors: exit 1 and every error reported", () => {
  const out = join(tmp(), "throws.jpg");
  const r = run([fixture("throws.html"), out, "--wait", "300"]);
  assert.equal(r.code, 1);
  assert.equal(r.json.errors.length, 2, JSON.stringify(r.json.errors));
  assert.match(r.json.errors.join("\n"), /console\.error: texture failed to load/);
  assert.match(r.json.errors.join("\n"), /exception: Error: boom at frame 3/);
  assert.deepEqual(imageSize(out), { width: 780, height: 1688 });
});

test("start button is clicked once enabled, keys are held, HUD is hidden", () => {
  const out = join(tmp(), "play.png");
  const r = run([fixture("start-hud.html"), out, "--wait", "200", "--start", "#go", "--keys", "d:400", "--hide", ".hud"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.started, true);
  const px = pngPixels(out);
  assert.deepEqual(imageSize(out), { width: 780, height: 1688 });
  assert.deepEqual(px(390, 844), [0x20, 0xc0, 0x40], "world turned green after start");
  assert.deepEqual(px(20, 20), [0x20, 0xc0, 0x40], "HUD hidden");
  assert.deepEqual(px(770, 1678), [0xff, 0x00, 0xff], "key d was held");
});

test("without --start the title screen stays and the HUD shows", () => {
  const out = join(tmp(), "title.png");
  const r = run([fixture("start-hud.html"), out, "--wait", "200"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.started, false);
  const px = pngPixels(out);
  assert.deepEqual(px(390, 1200), [0x20, 0x40, 0xc0]);
  assert.deepEqual(px(20, 20), [0xff, 0x00, 0x00]);
});

test("size presets and custom sizes set the image dimensions", () => {
  const dir = tmp();
  const cases = [
    [["--preset", "poster"], { width: 720, height: 900 }],
    [["--preset", "desktop"], { width: 1280, height: 720 }],
    [["--size", "800x600"], { width: 800, height: 600 }],
    [["--size", "400x300", "--dpr", "3"], { width: 1200, height: 900 }],
  ];
  for (const [i, [flags, size]] of cases.entries()) {
    const out = join(dir, `s${i}.jpg`);
    const r = run([fixture("clean.html"), out, "--wait", "0", ...flags]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(imageSize(out), size, flags.join(" "));
  }
});

test("HIDE and KEYS environment variables work like --hide and --keys", () => {
  const out = join(tmp(), "env.png");
  const r = run([fixture("start-hud.html"), out, "--wait", "200", "--start", "#go"], { HIDE: ".hud", KEYS: "d:300" });
  assert.equal(r.code, 0, r.stderr);
  const px = pngPixels(out);
  assert.deepEqual(px(20, 20), [0x20, 0xc0, 0x40]);
  assert.deepEqual(px(770, 1678), [0xff, 0x00, 0xff]);
});

test("usage mistakes exit 2 with a message on stderr", () => {
  const out = join(tmp(), "x.jpg");
  for (const args of [[], [fixture("clean.html")], [fixture("clean.html"), out, "--bogus"], [fixture("clean.html"), out, "--preset", "tv"], [fixture("clean.html"), out, "--size", "big"]]) {
    const r = run(args);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.stderr, /usage|unknown|preset|size/i);
  }
});

test("--help prints usage and exits 0", () => {
  const r = run(["--help"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /--preset/);
});

test("a CHROME_PATH that does not exist exits 2 and names the variable", () => {
  const r = run([fixture("clean.html"), join(tmp(), "x.jpg")], { CHROME_PATH: "/nowhere/chrome" });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /CHROME_PATH/);
});

test("a page that cannot load exits 2", () => {
  const r = run(["http://127.0.0.1:9/", join(tmp(), "x.jpg"), "--wait", "0"]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /ERR_|load/i);
});

test("a start selector that never appears is a warning, not a crash", () => {
  const out = join(tmp(), "nostart.jpg");
  const r = run([fixture("clean.html"), out, "--wait", "0", "--start", "#play", "--timeout", "500"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.started, false);
  assert.match(r.json.warnings.join("\n"), /#play/);
});

test("--ready waits for a late canvas; the JSON reports the pixel size", () => {
  const out = join(tmp(), "late.png");
  const r = run([fixture("late-canvas.html"), out, "--wait", "100", "--ready", "canvas", "--preset", "poster"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.json.width, r.json.height], [720, 900]);
  assert.deepEqual(r.json.warnings, []);
  assert.deepEqual(pngPixels(out)(360, 450), [0x20, 0xc0, 0x40]);
});
