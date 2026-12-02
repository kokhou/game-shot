import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { run, fixture, tmp, pngPixels, imageSize } from "./helpers.mjs";

const SHEET = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "game-shot", "scripts", "contact-sheet.mjs");
const sheet = (args) => {
  const r = spawnSync(process.execPath, [SHEET, ...args], { encoding: "utf8", timeout: 60_000 });
  let json = null;
  try { json = JSON.parse(r.stdout.trim().split("\n").pop()); } catch {}
  return { code: r.status, json, stderr: r.stderr };
};

/** Two 640x360 desktop shots: a red one and a green one. */
function twoShots(dir) {
  const files = [["red.png", "#tl"], ["green.png", "#tr"]].map(([name, sel]) => {
    const out = join(dir, name);
    assert.equal(run([fixture("quadrants.html"), out, "--preset", "desktop", "--wait", "0", "--crop", sel]).code, 0);
    return out;
  });
  return files;
}

test("contact sheet: images side by side in a grid, one JSON line", () => {
  const dir = tmp();
  const [red, green] = twoShots(dir);
  const out = join(dir, "sheet.png");
  const r = sheet([out, red, green, "--cols", "2", "--width", "400", "--no-labels"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.json.out, r.json.images, r.json.cols], [out, 2, 2]);
  const size = imageSize(out);
  assert.equal(size.width, 400);
  assert.ok(size.height > 110 && size.height < 135, `one row of 16:9 cells ~122 px tall (got ${size.height})`);
  assert.equal(r.json.height, size.height);
  const px = pngPixels(out);
  assert.deepEqual(px(100, Math.round(size.height / 2)), [255, 0, 0]);
  assert.deepEqual(px(300, Math.round(size.height / 2)), [0, 255, 0]);
});

test("contact sheet: a folder expands to its images in name order, labelled with file names", () => {
  const dir = tmp();
  twoShots(dir);
  copyFileSync(join(dir, "red.png"), join(dir, "a-first.png"));
  writeFileSync(join(dir, "notes.txt"), "not an image");
  const out = join(tmp(), "sheet.jpg");
  const r = sheet([out, dir, "--cols", "3", "--width", "600"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.files.map((f) => f.split(/[\\/]/).pop()), ["a-first.png", "green.png", "red.png"]);
  assert.equal(imageSize(out).width, 600);
  assert.ok(r.json.height > 130, "labels add height under each image");
});

test("contact sheet: missing images or no images are usage errors (exit 2)", () => {
  const out = join(tmp(), "s.jpg");
  for (const args of [[out, join(tmp(), "missing.png")], [out, tmp()], [out]]) {
    const r = sheet(args);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.stderr, /usage|not found|no images/i);
  }
});

test("contact sheet: a file that is not a readable image fails with exit 2 and names it", () => {
  const dir = tmp();
  writeFileSync(join(dir, "broken.png"), "not a png");
  const r = sheet([join(tmp(), "s.jpg"), join(dir, "broken.png")]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /could not read 1 image.*broken\.png/);
});

test("contact sheet: --help prints usage and exits 0", () => {
  const r = spawnSync(process.execPath, [SHEET, "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /--cols/);
});
