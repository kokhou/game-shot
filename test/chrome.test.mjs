import { test } from "node:test";
import assert from "node:assert/strict";
import { chromeCandidates } from "../skills/game-shot/scripts/game-shot.mjs";

test("Chrome candidates: CHROME_PATH wins, then the platform's usual install folders", () => {
  assert.equal(chromeCandidates("darwin", { CHROME_PATH: "/x/chrome", HOME: "/Users/a" })[0], "/x/chrome");
  assert.ok(chromeCandidates("darwin", { HOME: "/Users/a" }).includes("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
  const win = chromeCandidates("win32", { PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" });
  assert.ok(win.includes("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"), win.join("\n"));
  assert.ok(win.includes("C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe"));
  assert.ok(win.every((p) => !p.includes("/")), "Windows paths use backslashes");
});
