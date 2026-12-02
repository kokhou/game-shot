---
name: game-shot
description: Screenshot a web game page in headless Chrome and catch its JS errors. Use to see what a browser game actually renders, to compare before/after a visual change, to smoke-test a page for runtime errors, or to make a clean 4:5 poster or store shot without the HUD.
---

# game-shot

`scripts/game-shot.mjs` opens a page in headless Chrome over the DevTools protocol, can click a start button and hold keys like a player, hides HUD selectors, and saves a JPEG or PNG. It prints one JSON line and exits **0** (no JS errors), **1** (shot saved, page threw or logged `console.error`), or **2** (usage mistake, Chrome missing, page did not load). No npm install.

Tested with Node 24.16 and Google Chrome 158 on macOS. Needs Node 22.4+ (global `WebSocket`). Chrome is found in the usual macOS and Windows install folders; `CHROME_PATH` overrides.

## Steps

1. **Get a URL.** Local dev server (`http://localhost:5173/...`), a deployed page, or `file://` for a static file. If the game is not served yet, start its dev server first and wait until it answers.
2. **Read the start screen.** Find the selector of the button that starts play (grep the game's HTML/JS for the title screen). Games that create their canvas after loading assets need `--ready canvas`.
3. **Shoot.**
   ```bash
   node <skill-dir>/scripts/game-shot.mjs <url> <out.jpg> [--preset phone|desktop|poster] [--start SEL] [--keys "d:1500,space:200"] [--hide ".hud"] [--ready canvas] [--wait 2500]
   ```
   `node <skill-dir>/scripts/game-shot.mjs --help` lists every option. Save shots outside the source tree (a scratch or `.tmp/` folder) unless the user wants them kept.
4. **Read the result.** Done means all three checked:
   - exit code and `errors`: report every error line verbatim on exit 1; on exit 2 read stderr and fix the cause (start the server, set `CHROME_PATH`, fix the flag).
   - `warnings`: a missed `--start` or `--ready` means the shot shows the wrong screen; fix the selector and shoot again.
   - the image itself: open it and look. A black or empty frame, a loading screen or a title screen where gameplay was expected is a failed shot, whatever the exit code.

## Recipes

- **Before/after a visual change**: shoot the same URL with identical flags before editing and after, name them `before.jpg` / `after.jpg`, and compare the two images side by side.
- **Poster / store shot (4:5, 720x900)**: `--preset poster --start SEL --hide "<HUD selectors>" --wait 3000`. Pick a `--wait` or `--keys` that lands on an action moment.
- **Gameplay, not the title screen**: `--start SEL`, then `--keys` to move (each step is held for its ms, in order), then `--wait`.
- **Desktop layout**: `--preset desktop` (1280x720 @1x, no touch). Phone is the default (390x844 @2x, touch emulation on).
- **Error smoke test only**: `--wait 3000` and check the exit code; the image is still worth a glance.

## Gotchas

- WebGL runs on SwiftShader (software) in headless mode: slow frame rates and some missing post effects are the environment, not the game. Judge composition and colour, not FPS.
- Keys are real key events (`key` and `code` set: `d` → `KeyD`, `space` → `Space`, `ArrowLeft`). Games that read keys only on `requestAnimationFrame` need steps of at least a few hundred ms.
- `--start` is a real mouse click at the element's centre; an overlay covering the button catches it instead.
- `--hide` sets `visibility: hidden`, so layout does not shift.
