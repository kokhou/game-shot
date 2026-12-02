#!/usr/bin/env node
// contact-sheet: put many screenshots on one image, in a labelled grid, so they can be looked at in one go.
// Uses game-shot's headless Chrome; no dependencies. Exit 0 = sheet saved, 2 = usage, Chrome or image failure.
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { shoot } from "./game-shot.mjs";

const USAGE = `usage: contact-sheet <out.jpg|out.png> <image|folder>... [options]

Lays the images out in a grid (in the order given; a folder adds its .png/.jpg/.jpeg/.webp/.gif files
sorted by name) with each file name under its image, and saves one sheet. Prints one JSON line:
  {"out","width","height","cols","images","files":[]}
Exit code: 0 = sheet saved, 2 = usage / missing image / Chrome failure.

options:
  --cols N       images per row (default: about square, ceil(sqrt(count)))
  --width PX     sheet width in px (default 1600); row height follows the images
  --no-labels    no file names under the images
  --help         show this help

env: CHROME_PATH (Chrome/Chromium binary)`;

const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
class UsageError extends Error {}

function parseArgs(argv) {
  const opts = { width: 1600, labels: true, inputs: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => { if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value`); return argv[++i]; };
    const int = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new UsageError(`${a} needs a whole number > 0`); return n; };
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--cols") opts.cols = int(next());
    else if (a === "--width") opts.width = int(next());
    else if (a === "--no-labels") opts.labels = false;
    else if (a.startsWith("-")) throw new UsageError(`unknown option ${a}`);
    else opts.inputs.push(a);
  }
  if (opts.help) return opts;
  if (opts.inputs.length < 2) throw new UsageError("need <out.jpg|out.png> and at least one image or folder");
  opts.out = resolve(opts.inputs.shift());
  opts.files = opts.inputs.flatMap((p) => {
    const abs = resolve(p);
    if (!existsSync(abs)) throw new UsageError(`image not found: ${p}`);
    if (!statSync(abs).isDirectory()) return [abs];
    return readdirSync(abs).filter((f) => IMAGE.test(f)).sort().map((f) => join(abs, f)).filter((f) => f !== opts.out);
  });
  if (!opts.files.length) throw new UsageError(`no images (.png .jpg .jpeg .webp .gif) in ${opts.inputs.join(" ")}`);
  return opts;
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Make the sheet. Returns { out, width, height, cols, images, files }. */
export async function contactSheet({ out, files, cols = Math.ceil(Math.sqrt(files.length)), width = 1600, labels = true }) {
  const dir = mkdtempSync(join(tmpdir(), "game-shot-sheet-"));
  try {
    const cells = files.map((f) => `<figure><img src="${pathToFileURL(f).href}">${labels ? `<figcaption>${esc(basename(f))}</figcaption>` : ""}</figure>`).join("\n");
    const page = join(dir, "sheet.html");
    writeFileSync(page, `<!doctype html><meta charset="utf-8"><style>
      html,body{margin:0;background:#111}
      main{display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:8px;padding:8px;align-items:start}
      figure{margin:0} img{display:block;width:100%;height:auto;background:#333;min-height:20px}
      figcaption{font:13px/1.3 ui-monospace,Menlo,Consolas,monospace;color:#ddd;padding:4px 0 0;overflow-wrap:anywhere}
    </style><main>${cells}</main><script>
      Promise.all([...document.images].map((i) => i.decode().catch(() => { window.broken = (window.broken || []).concat(i.src); })))
        .then(() => document.body.appendChild(Object.assign(document.createElement("i"), { id: "done" })));
    </script>`);
    const r = await shoot({ url: pathToFileURL(page).href, out, preset: "desktop", size: { width, height: 600 }, ready: "#done", wait: 0, fitHeight: true, evalExpr: "window.broken || []" });
    if (r.eval?.length) throw new Error(`could not read ${r.eval.length} image(s): ${r.eval.map((u) => decodeURIComponent(u.replace(/^file:\/\/\/?/, ""))).join(", ")}`);
    return { out, width: r.width, height: r.height, cols, images: files.length, files };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function main(argv) {
  try {
    const opts = parseArgs(argv);
    if (opts.help) { console.log(USAGE); return 0; }
    console.log(JSON.stringify(await contactSheet(opts)));
    return 0;
  } catch (e) {
    console.error(`contact-sheet: ${e.message}${e instanceof UsageError ? `\n\n${USAGE}` : ""}`);
    return 2;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isMain) process.exitCode = await main(process.argv.slice(2));
