import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
export const CLI = join(here, "..", "skills", "game-shot", "scripts", "game-shot.mjs");
export const fixture = (name) => pathToFileURL(join(here, "fixtures", name)).href;
const dirs = [];
process.on("exit", () => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
/** A fresh temp folder, removed when the test process exits. */
export const tmp = () => { const d = mkdtempSync(join(tmpdir(), "game-shot-test-")); dirs.push(d); return d; };

/** Run the CLI; returns { code, json, stdout, stderr }. */
export function run(args, env = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, ...env }, timeout: 60_000 });
  let json = null;
  try { json = JSON.parse(r.stdout.trim().split("\n").pop()); } catch {}
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
}

/** Pixel size of a JPEG or PNG file. */
export function imageSize(file) {
  const b = readFileSync(file);
  if (b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  let i = 2;
  while (i < b.length) {
    const marker = b[i + 1], len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  throw new Error("not a JPEG/PNG: " + file);
}

/** Decode an 8-bit RGB/RGBA PNG and return pixel(x, y) -> [r, g, b]. */
export function pngPixels(file) {
  const b = readFileSync(file);
  const width = b.readUInt32BE(16), height = b.readUInt32BE(20), colorType = b[25];
  const bpp = colorType === 6 ? 4 : 3;
  const idat = [];
  for (let i = 8; i < b.length;) {
    const len = b.readUInt32BE(i), type = b.toString("ascii", i + 4, i + 8);
    if (type === "IDAT") idat.push(b.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0, up = y ? out[(y - 1) * stride + x] : 0;
      const ul = y && x >= bpp ? out[(y - 1) * stride + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) { const p = a + up - ul, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - ul); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : ul; }
      out[y * stride + x] = v & 255;
    }
  }
  return (x, y) => [...out.subarray(y * stride + x * bpp, y * stride + x * bpp + 3)];
}

/** Like run(), without blocking this process (so a server in the test can answer the page). */
export function runAsync(args, env = {}) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env } });
    let stdout = "", stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (code) => {
      let json = null;
      try { json = JSON.parse(stdout.trim().split("\n").pop()); } catch {}
      resolve({ code, json, stdout, stderr });
    });
  });
}
