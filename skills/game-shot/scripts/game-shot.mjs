#!/usr/bin/env node
// game-shot: screenshot a web game page in headless Chrome via the DevTools protocol. No dependencies.
// Exit codes: 0 = shot saved, no JS errors; 1 = shot saved, page had JS errors; 2 = usage, Chrome or load failure.
// Run with --help for usage.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { extname, join, posix, resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";

const USAGE = `usage: game-shot <url> <out.jpg|out.png> [options]

Opens <url> in headless Chrome, optionally clicks a start button and holds keys,
waits, hides HUD elements, then saves a screenshot. Prints one JSON line:
  {"url","out","width","height","started","errors":[],"warnings":[]}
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
  --hide SEL        CSS selectors hidden just before the shot, e.g. ".hud,.joystick"
  --wait MS         wait after starting / keys before the shot (default 2500)
  --timeout MS      max wait for page load, --ready and --start (default 15000)
  --help            show this help

env: CHROME_PATH (Chrome/Chromium binary), HIDE and KEYS (same as --hide / --keys)`;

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

/** Take one screenshot. Returns { url, out, width, height, started, errors, warnings }. */
export async function shoot({ url, out, preset = "phone", size, dpr, ready, start, keys, hide, wait = 2500, timeout = 15000 }) {
  const view = { ...PRESETS[preset] };
  if (size) Object.assign(view, size, { dpr: 1 });
  if (dpr) view.dpr = dpr;
  const steps = parseKeys(keys);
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
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const evaluate = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
    /** Poll a page expression until it returns something truthy, or give up after `timeout` ms. */
    const waitFor = async (expr) => {
      for (const until = Date.now() + timeout; Date.now() < until; await sleep(100)) {
        const v = await evaluate(expr);
        if (v) return v;
      }
      return null;
    };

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
      const box = await waitFor(`(() => { const e = document.querySelector(${JSON.stringify(start)}); if (!e || e.disabled) return null;
        const r = e.getBoundingClientRect(); return r.width && r.height ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
      if (box) {
        for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
        started = true;
      } else warnings.push(`--start ${start} not found, not visible or still disabled after ${timeout} ms`);
    }
    for (const { key, ms } of steps) {
      const k = keyInfo(key);
      await send("Input.dispatchKeyEvent", { type: "keyDown", ...k });
      await sleep(ms);
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...k, text: undefined });
    }
    await sleep(wait);
    if (hide) await evaluate(`document.querySelectorAll(${JSON.stringify(hide)}).forEach((e) => e.style.visibility = "hidden"); 1`);
    await sleep(60); // let the hidden HUD repaint
    const format = extname(out).toLowerCase() === ".png" ? "png" : "jpeg";
    const shot = await send("Page.captureScreenshot", format === "png" ? { format } : { format, quality: 85 });
    if (!shot.result?.data) throw new FatalError(`screenshot failed: ${shot.error?.message ?? "no data"}`);
    writeFileSync(out, Buffer.from(shot.result.data, "base64"));
    return { url, out, width: view.width * view.dpr, height: view.height * view.dpr, started, errors, warnings };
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
      case "--hide": opts.hide = next(); break;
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
