import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { run, fixture, tmp, pngPixels, imageSize } from "./helpers.mjs";

const WHITE = [255, 255, 255], BLUE = [0x20, 0x40, 0xc0];

test("--tap X,Y taps the page at CSS px coordinates, on phone and desktop", () => {
  for (const [preset, dpr] of [["phone", 2], ["desktop", 1]]) {
    const out = join(tmp(), `tap-${preset}.png`);
    const r = run([fixture("tap.html"), out, "--preset", preset, "--wait", "200", "--tap", "100,200"]);
    assert.equal(r.code, 0, r.stderr);
    const px = pngPixels(out);
    assert.deepEqual(px(100 * dpr, 200 * dpr), WHITE, `${preset}: tapped spot painted`);
    assert.deepEqual(px(300 * dpr, 500 * dpr), BLUE, `${preset}: elsewhere untouched`);
  }
});

test("--eval puts a page expression's value into the JSON, read right before the shot", () => {
  const r = run([fixture("tap.html"), join(tmp(), "e.jpg"), "--wait", "0", "--eval", "({ score: game.score, title: document.title })"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.eval, { score: 0, title: "tap" });
});

test("--eval awaits a promise; a throwing expression is a warning, not a page error", () => {
  let r = run([fixture("clean.html"), join(tmp(), "e.jpg"), "--wait", "0", "--eval", "new Promise((r) => setTimeout(() => r(42), 50))"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.eval, 42);
  r = run([fixture("clean.html"), join(tmp(), "e.jpg"), "--wait", "0", "--eval", "game.score"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.eval, null);
  assert.deepEqual(r.json.errors, []);
  assert.match(r.json.warnings.join("\n"), /--eval.*game is not defined/);
  r = run([fixture("clean.html"), join(tmp(), "e.jpg"), "--wait", "0", "--eval", "0 / 0"]);
  assert.equal(r.json.eval, "NaN", "values JSON cannot hold come back as strings");
});

test("taps follow a timeline: @ms after play starts, :hold ms down, % of the viewport, selectors clicked", () => {
  const r = run([fixture("tap.html"), join(tmp(), "t.jpg"), "--wait", "100",
    "--tap", "50%,50%@0", "--tap", "#jump@400;10,10@700:300", "--eval", "({ score: game.score, taps })"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.taps, 3);
  const [first, jump, last] = r.json.eval.taps;
  assert.deepEqual([first.type, first.x, first.y], ["touch", 195, 422], "50%,50% of the 390x844 phone viewport, as a touch");
  assert.deepEqual(jump, { type: "click", target: "jump" }, "a touch on a button fires its click");
  assert.deepEqual([last.x, last.y], [10, 10]);
  assert.ok(last.t - first.t >= 550 && last.t - first.t < 1200, `third tap ~700 ms after the first (got ${last.t - first.t})`);
  assert.ok(last.held >= 280, `held ~300 ms (got ${last.held})`);
  assert.equal(r.json.eval.score, 12);
});

test("on desktop taps are mouse clicks; taps without @ms come 500 ms apart", () => {
  const r = run([fixture("tap.html"), join(tmp(), "t.jpg"), "--preset", "desktop", "--wait", "0", "--tap", "100,100;200,100", "--eval", "taps"]);
  assert.equal(r.code, 0, r.stderr);
  const [a, b] = r.json.eval;
  assert.deepEqual([a.type, b.type], ["mouse", "mouse"]);
  assert.ok(b.t - a.t >= 350 && b.t - a.t < 1000, `500 ms apart (got ${b.t - a.t})`);
});

test("keys and taps run side by side on the same clock", () => {
  const r = run([fixture("tap.html"), join(tmp(), "k.jpg"), "--wait", "0", "--keys", "d:800", "--tap", "10,10@300", "--eval", "taps"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.eval.map((e) => e.type), ["keydown", "touch", "keyup"], "the tap lands while d is held");
});

test("a tap selector that is missing is a warning and is not counted", () => {
  const r = run([fixture("tap.html"), join(tmp(), "t.jpg"), "--wait", "0", "--tap", "#nope", "--tap", "#jump"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.taps, 1);
  assert.match(r.json.warnings.join("\n"), /--tap #nope/);
});

test("a bad --tap step is a usage error", () => {
  const r = run([fixture("tap.html"), join(tmp(), "t.jpg"), "--tap", "@500"]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /--tap/);
});

test("--crop X,Y,W,H keeps only that region; --zoom renders it larger", () => {
  const dir = tmp();
  let out = join(dir, "crop.png");
  let r = run([fixture("quadrants.html"), out, "--wait", "0", "--crop", "195,0,195,422"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.json.width, r.json.height], [390, 844]);
  assert.deepEqual(imageSize(out), { width: 390, height: 844 });
  let px = pngPixels(out);
  assert.deepEqual(px(5, 5), [0, 255, 0]);
  assert.deepEqual(px(385, 839), [0, 255, 0]);

  out = join(dir, "zoom.png");
  r = run([fixture("quadrants.html"), out, "--wait", "0", "--crop", "10,10,40,40", "--zoom", "4"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(imageSize(out), { width: 320, height: 320 }, "40 CSS px x dpr 2 x zoom 4");
  px = pngPixels(out);
  assert.deepEqual(px(120, 120), [255, 255, 255], "the 10 px dot at 20,20 now covers 80..160 px");
  assert.deepEqual(px(40, 40), [255, 0, 0]);
});

test("--crop SEL crops to an element's box", () => {
  const out = join(tmp(), "el.png");
  const r = run([fixture("quadrants.html"), out, "--wait", "0", "--preset", "desktop", "--crop", "#br"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(imageSize(out), { width: 640, height: 360 });
  assert.deepEqual(pngPixels(out)(320, 180), [255, 255, 0]);
});

test("--crop with a missing selector warns and shoots the whole viewport; bad crop/zoom values are usage errors", () => {
  const out = join(tmp(), "nocrop.jpg");
  const r = run([fixture("quadrants.html"), out, "--wait", "0", "--crop", "#nope"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(imageSize(out), { width: 780, height: 1688 });
  assert.match(r.json.warnings.join("\n"), /--crop #nope/);
  for (const bad of [["--crop", "1,2,0,4"], ["--zoom", "0"], ["--zoom", "x"]]) {
    const u = run([fixture("quadrants.html"), out, ...bad]);
    assert.equal(u.code, 2, bad.join(" "));
  }
});

/** Telegram's initData check, written from the Mini App docs (independent of game-shot's code, via Web Crypto). */
async function initDataValid(initData, token) {
  const p = new URLSearchParams(initData), hash = p.get("hash");
  p.delete("hash");
  const check = [...p].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const hmac = async (key, msg) => new Uint8Array(await crypto.subtle.sign("HMAC",
    await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), new TextEncoder().encode(msg)));
  const secret = await hmac(new TextEncoder().encode("WebAppData"), token);
  return Buffer.from(await hmac(secret, check)).toString("hex") === hash;
}

const TG_EVAL = "({ member, sdkAnswered, initData: Telegram.WebApp.initData, user: Telegram.WebApp.initDataUnsafe.user })";

test("without --telegram the Mini App page renders as the plain web", () => {
  const out = join(tmp(), "web.png");
  const r = run([fixture("telegram.html"), out, "--wait", "0", "--eval", "member"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.eval, false);
  assert.equal(r.json.telegram, undefined);
});

test("--telegram launches the page as a Telegram member: official SDK blocked, fake WebApp kept", () => {
  const out = join(tmp(), "member.png");
  const r = run([fixture("telegram.html"), out, "--wait", "0", "--telegram", "--eval", TG_EVAL], { GAME_SHOT_BOT_TOKEN: "" });
  assert.equal(r.code, 0, r.stderr);
  const { member, sdkAnswered, initData, user } = r.json.eval;
  assert.equal(member, true);
  assert.equal(sdkAnswered, true, "telegram-web-app.js was answered locally (empty), not fetched");
  assert.deepEqual(JSON.parse(new URLSearchParams(initData).get("user")), user);
  assert.ok(Number.isInteger(user.id) && user.first_name, JSON.stringify(user));
  assert.deepEqual(r.json.telegram, { user, signed: false });
  assert.deepEqual(pngPixels(out)(390, 844), [0x20, 0xc0, 0x40], "member screen");
});

test("GAME_SHOT_BOT_TOKEN signs initData so a server holding that token accepts it; --telegram-user sets the user", async () => {
  const token = "123456:TEST-token-for-game-shot";
  const r = run([fixture("telegram.html"), join(tmp(), "m.jpg"), "--wait", "0",
    "--telegram-user", '{"id":42,"first_name":"Ann","language_code":"zh"}', "--eval", TG_EVAL], { GAME_SHOT_BOT_TOKEN: token });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.telegram.signed, true);
  assert.deepEqual([r.json.eval.user.id, r.json.eval.user.first_name, r.json.eval.user.language_code], [42, "Ann", "zh"]);
  assert.equal(await initDataValid(r.json.eval.initData, token), true);
  assert.equal(await initDataValid(r.json.eval.initData, "999:other-bot"), false);
});

test("the fake openInvoice answers paid (or --telegram-invoice STATUS); WebApp calls are recorded", () => {
  for (const [flags, status] of [[[], "paid"], [["--telegram-invoice", "cancelled"], "cancelled"], [["--telegram-invoice", "failed"], "failed"]]) {
    const r = run([fixture("telegram.html"), join(tmp(), "i.jpg"), "--wait", "200", "--telegram", ...flags,
      "--tap", "#tip", "--eval", "({ status: invoiceStatus, calls: gameShotTelegram.calls.map((c) => c[0]) })"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json.eval.status, status);
    assert.deepEqual(r.json.eval.calls, ["ready", "expand", "openInvoice"]);
  }
});

test("bad --telegram-user JSON or invoice status is a usage error", () => {
  for (const bad of [["--telegram-user", "{nope"], ["--telegram-user", '{"first_name":"no id"}'], ["--telegram-invoice", "maybe"]]) {
    const r = run([fixture("telegram.html"), join(tmp(), "x.jpg"), ...bad]);
    assert.equal(r.code, 2, bad.join(" "));
    assert.match(r.stderr, /--telegram/);
  }
});
