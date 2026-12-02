#!/usr/bin/env node
// game-shot: screenshot a web game page in headless Chrome via the DevTools protocol. No dependencies.
// Exit codes: 0 = shot saved, no JS errors; 1 = shot saved, page had JS errors; 2 = usage, Chrome or load failure.
// Run with --help for usage.
import { spawn } from "node:child_process";
import { createHmac, randomInt } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { extname, join, posix, resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = `usage: game-shot <url> <out.jpg|out.png> [options]

Opens <url> in headless Chrome, optionally clicks a start button, holds keys and taps on a
timeline, waits, reads a page expression, hides HUD elements, then saves a screenshot.
Prints one JSON line:
  {"url","out","width","height","started","errors":[],"warnings":[]}
  plus "taps" (taps sent), "eval" (--eval value) and "telegram" ({user, signed}) when used.
Exit code: 0 = no JS errors, 1 = JS errors on the page, 2 = usage / Chrome / load failure.

options:
  --preset phone|desktop|poster  viewport (default phone 390x844 @2x; desktop 1280x720 @1x;
                                 poster 360x450 @2x = 720x900, 4:5)
  --size WxH        custom viewport in CSS px (pixel ratio 1 unless --dpr; keeps the
                    preset's touch emulation, so add --preset desktop for a mouse page)
  --dpr N           device pixel ratio
  --ready SEL       wait until SEL exists before doing anything else (e.g. canvas)
  --start SEL       click SEL (a real mouse click) once it exists and is not disabled
  --keys SPEC       hold keys in turn after starting: "d:1500,ArrowLeft:600,space:200" (ms)
  --tap STEP        tap during play; repeat the flag or join steps with ";". STEP is
                    TARGET[@MS[:HOLD]]: TARGET is X,Y in CSS px, X%,Y% of the viewport, or a
                    selector (its centre); MS is ms after play starts (default 500 after the
                    previous tap); HOLD is ms held down (default 50). Touch on phone/poster,
                    mouse on desktop. Keys and taps run side by side from the same start;
                    each tap is a DevTools round trip, so expect a few tens of ms of jitter.
  --wait MS         wait after starting / keys / taps before the shot (default 2500)
  --eval EXPR       evaluate EXPR in the page after the wait (promises awaited) and put the
                    value in the JSON as "eval", e.g. "({score: game.score})"
  --hide SEL        CSS selectors hidden just before the shot, e.g. ".hud,.joystick"
  --crop X,Y,W,H    keep only this viewport rect (CSS px); or --crop SEL for an element's box
  --zoom N          render the shot (or the crop) N times larger, e.g. 3 to inspect texture
  --telegram        launch as a Telegram Mini App member: blocks telegram.org/js/* and injects a
                    fake Telegram.WebApp with initData for a fake user (random id per run).
                    Signed with GAME_SHOT_BOT_TOKEN when set, so a local server using that
                    (test!) bot token accepts it. Method calls land in gameShotTelegram.calls.
  --telegram-user JSON   the fake user, e.g. '{"id":42,"first_name":"Ann"}' (implies --telegram)
  --telegram-invoice S   what openInvoice answers: paid (default), cancelled, failed, pending
  --timeout MS      max wait for page load, --ready and --start (default 15000)
  --help            show this help

env: CHROME_PATH (Chrome/Chromium binary), HIDE and KEYS (same as --hide / --keys),
     GAME_SHOT_BOT_TOKEN (signs --telegram initData; use a test bot's token)
See also contact-sheet.mjs (next to this script) to put many shots on one image.`;

const PRESETS = {
  phone: { width: 390, height: 844, dpr: 2, mobile: true },
  desktop: { width: 1280, height: 720, dpr: 1, mobile: false },
  poster: { width: 360, height: 450, dpr: 2, mobile: true }, // 4:5, 720x900 px
};

class UsageError extends Error {}
class FatalError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Where to look for Chrome, in order: CHROME_PATH, then the usual install folders for the platform. */
export function chromeCandidates(platform = process.platform, env = process.env) {
  const list = env.CHROME_PATH ? [env.CHROME_PATH] : [];
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean);
    for (const app of [["Google", "Chrome", "Application", "chrome.exe"], ["Chromium", "Application", "chrome.exe"], ["Microsoft", "Edge", "Application", "msedge.exe"]])
      for (const root of roots) list.push(win32.join(root, ...app));
  } else if (platform === "darwin") {
    for (const root of ["/Applications", posix.join(env.HOME ?? homedir(), "Applications")])
      for (const app of ["Google Chrome.app/Contents/MacOS/Google Chrome", "Chromium.app/Contents/MacOS/Chromium", "Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary"])
        list.push(posix.join(root, app));
  }
  return list;
}

function findChrome() {
  if (process.env.CHROME_PATH && !existsSync(process.env.CHROME_PATH))
    throw new FatalError(`CHROME_PATH points to a file that does not exist: ${process.env.CHROME_PATH}`);
  const candidates = chromeCandidates();
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new FatalError(`Chrome not found. Install Google Chrome or set CHROME_PATH to a Chrome/Chromium binary.\nLooked in:\n  ${candidates.join("\n  ")}`);
  return found;
}

/** "d", "ArrowLeft", "space", "Shift"... -> CDP Input.dispatchKeyEvent fields. */
function keyInfo(name) {
  const named = { space: " ", enter: "Enter", esc: "Escape", escape: "Escape", tab: "Tab", shift: "Shift", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight" };
  const key = named[name.toLowerCase()] ?? name;
  if (key === " ") return { key, code: "Space", text: " ", windowsVirtualKeyCode: 32 };
  if (/^[a-z]$/i.test(key)) return { key, code: "Key" + key.toUpperCase(), text: key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
  if (/^[0-9]$/.test(key)) return { key, code: "Digit" + key, text: key, windowsVirtualKeyCode: key.charCodeAt(0) };
  const vk = { Enter: 13, Escape: 27, Tab: 9, Shift: 16, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
  return { key, code: key, windowsVirtualKeyCode: vk[key] ?? 0 };
}

/** "d:1500,ArrowLeft:600" -> [{ key: "d", ms: 1500 }, ...]; a missing duration means 500 ms. */
function parseKeys(spec = "") {
  return spec.split(",").map((s) => s.trim()).filter(Boolean).map((step) => {
    const i = step.lastIndexOf(":");
    const k = i > 0 ? { key: step.slice(0, i), ms: Number(step.slice(i + 1)) } : { key: step, ms: 500 };
    if (!Number.isFinite(k.ms) || k.ms < 0) throw new UsageError(`bad --keys step "${step}" (want key:ms)`);
    return k;
  });
}

/**
 * "--tap" values -> [{ target, at, hold }]. Each value holds one or more steps split by ";":
 * TARGET[@AT[:HOLD]] where TARGET is "X,Y" in CSS px (or "50%,80%" of the viewport) or a CSS selector,
 * AT is ms after play starts (default: 500 ms after the previous tap) and HOLD how long the finger stays down (default 50).
 */
export function parseTaps(values = []) {
  const taps = [];
  for (const step of values.flatMap((v) => v.split(";")).map((s) => s.trim()).filter(Boolean)) {
    const m = /^(.*?)(?:@(\d+)(?::(\d+))?)?$/s.exec(step);
    const target = m[1].trim();
    if (!target) throw new UsageError(`bad --tap step "${step}" (want X,Y or a selector, then optional @ms[:hold])`);
    const xy = /^(-?\d+(?:\.\d+)?)(%?)\s*,\s*(-?\d+(?:\.\d+)?)(%?)$/.exec(target);
    const at = m[2] !== undefined ? Number(m[2]) : taps.length ? taps.at(-1).at + 500 : 0;
    taps.push({ target: xy ? { x: Number(xy[1]), xPct: !!xy[2], y: Number(xy[3]), yPct: !!xy[4] } : target, at, hold: m[3] !== undefined ? Number(m[3]) : 50 });
  }
  return taps;
}

const INVOICE_STATUSES = ["paid", "cancelled", "failed", "pending"];

/**
 * Telegram Mini App launch data for `user`: "user=…&auth_date=…&hash=…". Signed the way Telegram does
 * (HMAC-SHA256 with the key HMAC("WebAppData", token)) when a bot token is given, else with a dummy hash.
 */
export function telegramInitData(user, token, authDate = Math.floor(Date.now() / 1000)) {
  const fields = { user: JSON.stringify(user), auth_date: String(authDate) };
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const hash = token ? createHmac("sha256", createHmac("sha256", "WebAppData").update(token).digest()).update(check).digest("hex") : "0".repeat(64);
  return new URLSearchParams({ ...fields, hash }).toString();
}

/**
 * Runs in the page before its own scripts (serialised with toString): a stand-in for telegram-web-app.js.
 * window.Telegram.WebApp cannot be replaced, so a copy of the official script that slips through cannot wipe it.
 * Every method call is recorded in window.gameShotTelegram.calls for --eval.
 */
function fakeTelegram({ initData, user, invoice }) {
  const calls = [];
  window.gameShotTelegram = { calls };
  const rec = (name, fn = () => {}) => (...args) => { calls.push([name, ...args.filter((a) => typeof a !== "function")]); return fn(...args); };
  const later = (cb, ...v) => typeof cb === "function" && setTimeout(() => cb(...v), 0);
  const button = (name) => {
    const b = { isVisible: false, isActive: true, isProgressVisible: false, text: "", color: "#2481cc", textColor: "#ffffff" };
    for (const m of ["setText", "onClick", "offClick", "show", "hide", "enable", "disable", "showProgress", "hideProgress", "setParams"])
      b[m] = rec(`${name}.${m}`, (v) => {
        if (m === "show" || m === "hide") b.isVisible = m === "show";
        if (m === "setText") b.text = v;
        return b;
      });
    return b;
  };
  const store = new Map();
  const theme = { bg_color: "#17212b", text_color: "#f5f5f5", hint_color: "#708499", link_color: "#6ab3f3", button_color: "#5288c1",
    button_text_color: "#ffffff", secondary_bg_color: "#232e3c", header_bg_color: "#17212b", accent_text_color: "#6ab2f2",
    section_bg_color: "#17212b", section_header_text_color: "#6ab3f3", subtitle_text_color: "#708499", destructive_text_color: "#ec3942" };
  const inset = { top: 0, bottom: 0, left: 0, right: 0 };
  const webApp = {
    initData, initDataUnsafe: { user, auth_date: Number(new URLSearchParams(initData).get("auth_date")), hash: new URLSearchParams(initData).get("hash") },
    version: "8.0", platform: "ios", colorScheme: "dark", themeParams: theme, isExpanded: true, isActive: true, isFullscreen: false,
    isOrientationLocked: false, isClosingConfirmationEnabled: false, isVerticalSwipesEnabled: true,
    viewportHeight: innerHeight, viewportStableHeight: innerHeight, safeAreaInset: inset, contentSafeAreaInset: inset,
    headerColor: theme.header_bg_color, backgroundColor: theme.bg_color, bottomBarColor: theme.secondary_bg_color,
    MainButton: button("MainButton"), SecondaryButton: button("SecondaryButton"), BackButton: button("BackButton"), SettingsButton: button("SettingsButton"),
    HapticFeedback: { impactOccurred: rec("HapticFeedback.impactOccurred"), notificationOccurred: rec("HapticFeedback.notificationOccurred"), selectionChanged: rec("HapticFeedback.selectionChanged") },
    CloudStorage: {
      setItem: rec("CloudStorage.setItem", (k, v, cb) => { store.set(k, String(v)); later(cb, null, true); }),
      getItem: rec("CloudStorage.getItem", (k, cb) => later(cb, null, store.get(k) ?? "")),
      getItems: rec("CloudStorage.getItems", (ks, cb) => later(cb, null, Object.fromEntries(ks.map((k) => [k, store.get(k) ?? ""])))),
      removeItem: rec("CloudStorage.removeItem", (k, cb) => { store.delete(k); later(cb, null, true); }),
      removeItems: rec("CloudStorage.removeItems", (ks, cb) => { ks.forEach((k) => store.delete(k)); later(cb, null, true); }),
      getKeys: rec("CloudStorage.getKeys", (cb) => later(cb, null, [...store.keys()])),
    },
    isVersionAtLeast: () => true,
    openInvoice: rec("openInvoice", (url, cb) => later(cb, invoice)),
    showPopup: rec("showPopup", (p, cb) => later(cb, p?.buttons?.[0]?.id ?? "")),
    showAlert: rec("showAlert", (m, cb) => later(cb)),
    showConfirm: rec("showConfirm", (m, cb) => later(cb, true)),
    requestWriteAccess: rec("requestWriteAccess", (cb) => later(cb, true)),
    requestContact: rec("requestContact", (cb) => later(cb, false)),
    checkHomeScreenStatus: rec("checkHomeScreenStatus", (cb) => later(cb, "unsupported")),
  };
  for (const m of ["ready", "expand", "close", "onEvent", "offEvent", "sendData", "openLink", "openTelegramLink", "switchInlineQuery", "shareToStory",
    "setHeaderColor", "setBackgroundColor", "setBottomBarColor", "enableClosingConfirmation", "disableClosingConfirmation",
    "enableVerticalSwipes", "disableVerticalSwipes", "requestFullscreen", "exitFullscreen", "lockOrientation", "unlockOrientation", "addToHomeScreen"])
    webApp[m] = rec(m);
  const tg = {};
  Object.defineProperty(tg, "WebApp", { get: () => webApp, set() {}, enumerable: true });
  Object.defineProperty(window, "Telegram", { get: () => tg, set() {}, enumerable: true });
  const css = () => {
    const st = document.documentElement.style;
    st.setProperty("--tg-viewport-height", innerHeight + "px");
    st.setProperty("--tg-viewport-stable-height", innerHeight + "px");
    for (const k of ["top", "bottom", "left", "right"]) { st.setProperty(`--tg-safe-area-inset-${k}`, "0px"); st.setProperty(`--tg-content-safe-area-inset-${k}`, "0px"); }
    for (const [k, v] of Object.entries(theme)) st.setProperty(`--tg-theme-${k.replaceAll("_", "-")}`, v);
  };
  if (document.documentElement) css(); else addEventListener("DOMContentLoaded", css);
}

/** Take one screenshot. Returns { url, out, width, height, started, errors, warnings }. */
export async function shoot({ url, out, preset = "phone", size, dpr, ready, start, keys, taps, evalExpr, hide, crop, zoom = 1, telegram, fitHeight, wait = 2500, timeout = 15000 }) {
  const view = { ...PRESETS[preset] };
  if (size) Object.assign(view, size, { dpr: 1 });
  if (dpr) view.dpr = dpr;
  const steps = parseKeys(keys);
  const tapSteps = parseTaps(taps);
  const chromePath = findChrome();
  const profile = mkdtempSync(join(tmpdir(), "game-shot-chrome-"));
  const chrome = spawn(chromePath, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--autoplay-policy=no-user-gesture-required",
    "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "about:blank",
  ], { stdio: "ignore" });
  let chromeFailed = null;
  const exited = new Promise((r) => chrome.once("close", r));
  chrome.once("error", (e) => { chromeFailed = e; });
  const errors = [], warnings = [];
  let ws;
  try {
    // Port 0 lets Chrome pick a free port; it writes the port it chose to <profile>/DevToolsActivePort.
    let port;
    for (let i = 0; i < 150 && !port && !chromeFailed && chrome.exitCode === null; i++) {
      try { port = Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]) || undefined; } catch { await sleep(100); }
    }
    if (!port) throw new FatalError(`Chrome did not start: ${chromePath}${chromeFailed ? ` (${chromeFailed.message})` : ""}`);
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const failAll = (why) => { for (const [, p] of pending) p.reject(new FatalError(why)); pending.clear(); };
    await new Promise((res, rej) => {
      ws.addEventListener("open", res, { once: true });
      ws.addEventListener("error", () => rej(new FatalError("could not connect to Chrome's DevTools socket")), { once: true });
    });
    ws.addEventListener("close", () => failAll("Chrome closed the DevTools connection (crashed?)"));
    ws.addEventListener("message", (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id && pending.has(m.id)) { pending.get(m.id).resolve(m); pending.delete(m.id); return; }
      if (m.method === "Runtime.exceptionThrown") errors.push("exception: " + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push("console.error: " + m.params.args.map((a) => a.value ?? a.description).join(" "));
    });
    /** One DevTools call; rejects if Chrome goes away or does not answer within 30 s. */
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const i = ++id;
      const timer = setTimeout(() => { pending.delete(i); reject(new FatalError(`Chrome did not answer ${method}`)); }, 30_000);
      pending.set(i, { resolve: (m) => { clearTimeout(timer); resolve(m); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      if (ws.readyState !== WebSocket.OPEN) return pending.get(i).reject(new FatalError(`Chrome closed the DevTools connection before ${method}`));
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const evaluate = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
    /** Page expression for the visible box of the element matching `sel` (null if missing, hidden or `extra` is truthy). */
    const boxOf = (sel, extra = "false") => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || ${extra}) return null;
      const r = e.getBoundingClientRect(); return r.width && r.height ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; })()`;
    const centre = (r) => r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    /** Poll a page expression until it returns something truthy, or give up after `timeout` ms. */
    const waitFor = async (expr) => {
      for (const until = Date.now() + timeout; Date.now() < until; await sleep(100)) {
        const v = await evaluate(expr);
        if (v) return v;
      }
      return null;
    };

    let tgInfo;
    if (telegram) {
      const user = { id: randomInt(700_000_000, 800_000_000), first_name: "Player", username: "game_shot_player", language_code: "en", allows_write_to_pm: true, ...telegram.user };
      const token = process.env.GAME_SHOT_BOT_TOKEN || undefined;
      tgInfo = { user, signed: !!token };
      // Answer the official script with an empty one: it would replace Telegram.WebApp with an empty initData.
      await send("Fetch.enable", { patterns: [{ urlPattern: "*telegram.org/js/*" }] });
      ws.addEventListener("message", (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.method === "Fetch.requestPaused") send("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/javascript" }, { name: "Access-Control-Allow-Origin", value: "*" }], body: "" }).catch(() => {});
      });
      const cfg = { initData: telegramInitData(user, token), user, invoice: telegram.invoice ?? "paid" };
      await send("Page.addScriptToEvaluateOnNewDocument", { source: `(${fakeTelegram})(${JSON.stringify(cfg)});` });
    }
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: view.dpr, mobile: view.mobile });
    if (view.mobile) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const nav = await send("Page.navigate", { url });
    if (nav.error || nav.result?.errorText) throw new FatalError(`could not load ${url}: ${nav.error?.message ?? nav.result.errorText}`);
    if (!(await waitFor("document.readyState === 'complete'"))) warnings.push(`page still loading after ${timeout} ms`);
    if (ready && !(await waitFor(`!!document.querySelector(${JSON.stringify(ready)})`))) warnings.push(`--ready ${ready} not found after ${timeout} ms`);

    let started = false;
    if (start) {
      const box = centre(await waitFor(boxOf(start, "e.disabled")));
      if (box) {
        for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
        started = true;
      } else warnings.push(`--start ${start} not found, not visible or still disabled after ${timeout} ms`);
    }
    // Keys and taps share one timeline that starts now (right after the start click); both run side by side.
    const t0 = Date.now();
    const holdKeys = async () => {
      for (const { key, ms } of steps) {
        const k = keyInfo(key);
        await send("Input.dispatchKeyEvent", { type: "keyDown", ...k });
        await sleep(ms);
        await send("Input.dispatchKeyEvent", { type: "keyUp", ...k, text: undefined });
      }
    };
    let tapped = 0;
    const tapAll = async () => {
      for (const { target, at, hold } of tapSteps) {
        await sleep(t0 + at - Date.now());
        let p;
        if (typeof target === "string") {
          p = centre(await evaluate(boxOf(target)));
          if (!p) { warnings.push(`--tap ${target} not found or not visible at ${at} ms`); continue; }
        } else {
          p = { x: target.xPct ? (target.x / 100) * view.width : target.x, y: target.yPct ? (target.y / 100) * view.height : target.y };
        }
        if (view.mobile) {
          await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y }] });
          await sleep(hold);
          await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        } else {
          await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
          await send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
          await sleep(hold);
          await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
        }
        tapped++;
      }
    };
    await Promise.all([holdKeys(), tapAll()]);
    await sleep(wait);
    if (fitHeight) { // grow the viewport to the page's full height (used by contact-sheet.mjs)
      view.height = Math.ceil(await evaluate("document.body.scrollHeight"));
      await send("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: view.dpr, mobile: view.mobile });
      await sleep(100);
    }
    let evalValue;
    if (evalExpr !== undefined) {
      const r = await send("Runtime.evaluate", { expression: evalExpr, returnByValue: true, awaitPromise: true, silent: true });
      const ex = r.result?.exceptionDetails;
      if (ex || r.error) warnings.push(`--eval threw: ${ex?.exception?.description?.split("\n")[0] ?? ex?.text ?? r.error.message}`);
      // NaN, Infinity, -0 and BigInt do not survive JSON: report them as strings ("NaN").
      evalValue = ex || r.error ? null : r.result.result.value ?? r.result.result.unserializableValue ?? null;
    }
    if (hide) await evaluate(`document.querySelectorAll(${JSON.stringify(hide)}).forEach((e) => e.style.visibility = "hidden"); 1`);
    await sleep(60); // let the hidden HUD repaint
    // Crop: a viewport rect in CSS px or an element's box, turned into page coordinates for the clip.
    let clip;
    if (crop || zoom !== 1) {
      const whole = { x: 0, y: 0, width: view.width, height: view.height };
      let r = typeof crop === "string" ? await evaluate(boxOf(crop)) : crop ?? whole;
      if (!r) { warnings.push(`--crop ${crop} not found or not visible; shot the whole viewport`); r = whole; }
      const scroll = await evaluate("({ x: scrollX, y: scrollY })");
      clip = { x: r.x + scroll.x, y: r.y + scroll.y, width: r.width, height: r.height, scale: zoom };
    }
    const format = extname(out).toLowerCase() === ".png" ? "png" : "jpeg";
    const shot = await send("Page.captureScreenshot", { format, ...(format === "jpeg" && { quality: 85 }), ...(clip && { clip }) });
    if (!shot.result?.data) throw new FatalError(`screenshot failed: ${shot.error?.message ?? "no data"}`);
    writeFileSync(out, Buffer.from(shot.result.data, "base64"));
    const pxW = Math.round((clip?.width ?? view.width) * view.dpr * zoom), pxH = Math.round((clip?.height ?? view.height) * view.dpr * zoom);
    const result = { url, out, width: pxW, height: pxH, started, errors, warnings };
    if (tapSteps.length) result.taps = tapped;
    if (evalExpr !== undefined) result.eval = evalValue;
    if (tgInfo) result.telegram = tgInfo;
    return result;
  } finally {
    try { ws?.close(); } catch {}
    try { if (chrome.exitCode === null && !chromeFailed) { chrome.kill(); await Promise.race([exited, sleep(3000)]); } } catch {}
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
}

function parseArgs(argv) {
  const opts = {}, positional = [];
  const num = (flag, v) => { const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new UsageError(`${flag} needs a number`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => { if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value`); return argv[++i]; };
    switch (a) {
      case "--help": case "-h": opts.help = true; break;
      case "--preset": opts.preset = next(); if (!PRESETS[opts.preset]) throw new UsageError(`unknown preset "${opts.preset}" (phone, desktop, poster)`); break;
      case "--size": {
        const m = /^(\d+)x(\d+)$/.exec(next());
        if (!m) throw new UsageError(`--size wants WxH, e.g. 800x600`);
        opts.size = { width: Number(m[1]), height: Number(m[2]) };
        break;
      }
      case "--dpr": opts.dpr = num(a, next()); if (!opts.dpr) throw new UsageError("--dpr must be > 0"); break;
      case "--ready": opts.ready = next(); break;
      case "--start": opts.start = next(); break;
      case "--keys": opts.keys = next(); break;
      case "--tap": (opts.taps ??= []).push(next()); break;
      case "--eval": opts.evalExpr = next(); break;
      case "--hide": opts.hide = next(); break;
      case "--crop": {
        const v = next(), m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*$/.exec(v);
        if (m && !(Number(m[3]) > 0 && Number(m[4]) > 0)) throw new UsageError("--crop width and height must be > 0");
        opts.crop = m ? { x: Number(m[1]), y: Number(m[2]), width: Number(m[3]), height: Number(m[4]) } : v;
        break;
      }
      case "--telegram": opts.telegram ??= {}; break;
      case "--telegram-user": {
        let user;
        try { user = JSON.parse(next()); } catch { throw new UsageError("--telegram-user wants JSON, e.g. '{\"id\":42,\"first_name\":\"Ann\"}'"); }
        if (!user || typeof user !== "object" || !Number.isInteger(user.id)) throw new UsageError("--telegram-user needs an integer \"id\"");
        (opts.telegram ??= {}).user = user;
        break;
      }
      case "--telegram-invoice": {
        const v = next();
        if (!INVOICE_STATUSES.includes(v)) throw new UsageError(`--telegram-invoice is one of ${INVOICE_STATUSES.join(", ")}`);
        (opts.telegram ??= {}).invoice = v;
        break;
      }
      case "--zoom": opts.zoom = num(a, next()); if (!opts.zoom) throw new UsageError("--zoom must be > 0"); break;
      case "--wait": opts.wait = num(a, next()); break;
      case "--timeout": opts.timeout = num(a, next()); break;
      default:
        if (a.startsWith("-")) throw new UsageError(`unknown option ${a}`);
        positional.push(a);
    }
  }
  if (opts.help) return opts;
  if (positional.length !== 2) throw new UsageError("need exactly <url> and <out.jpg|out.png>");
  [opts.url, opts.out] = positional;
  opts.out = resolve(opts.out);
  opts.hide ??= process.env.HIDE || undefined;
  opts.keys ??= process.env.KEYS || undefined;
  return opts;
}

export async function main(argv) {
  try {
    const opts = parseArgs(argv);
    if (opts.help) { console.log(USAGE); return 0; }
    const result = await shoot(opts);
    console.log(JSON.stringify(result));
    return result.errors.length ? 1 : 0;
  } catch (e) {
    if (e instanceof UsageError) { console.error(`game-shot: ${e.message}\n\n${USAGE}`); return 2; }
    console.error(`game-shot: ${e instanceof FatalError ? e.message : e.stack}`);
    return 2;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isMain) process.exitCode = await main(process.argv.slice(2));
