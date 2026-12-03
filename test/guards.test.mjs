import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { run, runAsync, fixture, tmp, pngPixels } from "./helpers.mjs";
import { isFlat } from "../skills/game-shot/scripts/game-shot.mjs";

/** A tiny RGB PNG whose pixel (x, y) is colour(x, y). */
function png(width, height, colour) {
  const rows = [];
  for (let y = 0; y < height; y++) rows.push(Buffer.from([0, ...Array.from({ length: width }, (_, x) => colour(x, y)).flat()]));
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, "ascii"); data.copy(b, 8);
    return b; // CRC left zero: decodePng does not check it
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

test("isFlat: one colour (give or take a little noise) is flat; anything drawn on it is not", () => {
  assert.equal(isFlat(png(8, 8, () => [0, 0, 0])), true);
  assert.equal(isFlat(png(8, 8, (x, y) => [250 - ((x + y) % 3) * 5, 250, 250])), true, "JPEG-like noise");
  assert.equal(isFlat(png(8, 8, (x, y) => (x === 4 && y === 4 ? [255, 255, 255] : [0, 0, 0]))), false, "one bright pixel");
  assert.equal(isFlat(png(8, 8, (x) => [x * 30, 0, 0])), false, "a gradient");
});

test("a page that draws nothing: second try after 1 s, then exit 3 with blank: true", () => {
  const r = run([fixture("blank.html"), join(tmp(), "b.jpg"), "--wait", "0"]);
  assert.equal(r.code, 3, r.stderr);
  assert.equal(r.json.blank, true);
  assert.match(r.json.warnings.join("\n"), /blank frame.*shot again/);
  assert.match(r.json.warnings.join("\n"), /still blank/);
});

test("--allow-blank: a flat frame is reported but exits 0; a crop is never judged blank", () => {
  let r = run([fixture("blank.html"), join(tmp(), "b.jpg"), "--wait", "0", "--allow-blank"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.blank, true);
  assert.doesNotMatch(r.json.warnings.join("\n"), /shot again/);
  r = run([fixture("quadrants.html"), join(tmp(), "c.jpg"), "--wait", "0", "--crop", "200,0,100,100"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.blank, undefined);
});

test("a page that reloads itself mid-shot is named in the warnings", () => {
  const r = run([fixture("reload.html"), join(tmp(), "r.jpg"), "--wait", "600"]);
  assert.equal(r.code, 3, r.stderr);
  assert.match(r.json.warnings.join("\n"), /reloaded itself during the shot/);
});

test("--telegram-insets and --telegram-fullscreen set safeAreaInset, contentSafeAreaInset and the --tg-*-inset-* CSS", () => {
  const EVAL = "({ fs: Telegram.WebApp.isFullscreen, safe: Telegram.WebApp.safeAreaInset, content: Telegram.WebApp.contentSafeAreaInset, css: getComputedStyle(document.documentElement).getPropertyValue('--tg-safe-area-inset-top') })";
  let out = join(tmp(), "fs.png");
  let r = run([fixture("insets.html"), out, "--wait", "0", "--telegram-fullscreen", "--eval", EVAL], { GAME_SHOT_BOT_TOKEN: "" });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.eval.fs, true);
  assert.deepEqual(r.json.eval.safe, { top: 47, bottom: 34, left: 0, right: 0 });
  assert.deepEqual(r.json.eval.content, { top: 46, bottom: 0, left: 0, right: 0 });
  assert.equal(r.json.eval.css.trim(), "47px");
  assert.deepEqual([r.json.telegram.fullscreen, r.json.telegram.insets], [true, { top: 47, bottom: 34, contentTop: 46, contentBottom: 0 }]);
  const px = pngPixels(out);
  assert.deepEqual(px(100, 2 * 93 + 10), [255, 255, 255], "HUD sits below 47 + 46 CSS px");
  assert.deepEqual(px(100, 2 * 80), [0x20, 0x40, 0xc0], "nothing above it");

  r = run([fixture("insets.html"), join(tmp(), "i.png"), "--wait", "0", "--telegram-insets", "20,10", "--eval", EVAL]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.eval.fs, false);
  assert.deepEqual([r.json.eval.safe.top, r.json.eval.safe.bottom, r.json.eval.content.top], [20, 10, 0]);
  for (const bad of ["1", "1,2,3", "a,b", "-1,0"]) {
    const u = run([fixture("insets.html"), join(tmp(), "x.jpg"), "--telegram-insets", bad]);
    assert.equal(u.code, 2, bad);
  }
});

test("--telegram warns when initData is unsigned, and when the page's Telegram login is refused", async () => {
  let r = run([fixture("telegram.html"), join(tmp(), "u.jpg"), "--wait", "0", "--telegram"], { GAME_SHOT_BOT_TOKEN: "" });
  assert.match(r.json.warnings.join("\n"), /unsigned/);
  r = run([fixture("telegram.html"), join(tmp(), "s.jpg"), "--wait", "0", "--telegram"], { GAME_SHOT_BOT_TOKEN: "1:made-up" });
  assert.doesNotMatch(r.json.warnings.join("\n"), /unsigned/);

  // A server whose token differs from the one game-shot signs with: it refuses the login.
  const page = `<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:0;background:#2040c0}</style><p>hub</p>
    <script>fetch("/api/auth/telegram", { method: "POST", body: Telegram.WebApp.initData }).then((r) => (document.title = r.status));</script>`;
  const server = createServer((req, res) => {
    if (req.url === "/api/auth/telegram") { res.writeHead(401).end('{"error":"bad initData"}'); return; }
    res.writeHead(200, { "Content-Type": "text/html" }).end(page);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    r = await runAsync([url, join(tmp(), "g.jpg"), "--wait", "300", "--telegram"], { GAME_SHOT_BOT_TOKEN: "1:other-token" });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.json.warnings.join("\n"), /Telegram login refused \(HTTP 401 from .*\/api\/auth\/telegram\)/);
  } finally {
    server.close();
  }
});

test("WebApp calls are recorded as [method, ...args] without callbacks", () => {
  const r = run([fixture("telegram.html"), join(tmp(), "c.jpg"), "--wait", "200", "--telegram", "--tap", "#tip", "--eval", "gameShotTelegram.calls"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.eval, [["ready"], ["expand"], ["openInvoice", "https://t.me/$tip"]]);
});
