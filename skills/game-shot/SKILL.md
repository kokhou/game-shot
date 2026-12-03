---
name: game-shot
description: Screenshot and play a web game page in headless Chrome, catching its JS errors. Use to see what a browser game renders, to compare before/after a visual change, to smoke-test a page for runtime errors, to make a clean 4:5 poster, to tap or press keys through a round and read numbers from the page (score, draw calls, replay length), to zoom into a detail, to lay many shots on one contact sheet, or to see a Telegram Mini App's member-only screens.
---

# game-shot

`scripts/game-shot.mjs` opens a page in headless Chrome over the DevTools protocol, can click a start button, hold keys and tap on a timeline like a player, read a page expression, hide HUD selectors, crop, and save a JPEG or PNG. It prints one JSON line and exits **0** (no JS errors), **1** (shot saved, page threw or logged `console.error`), **2** (usage mistake, Chrome missing, page did not load) or **3** (blank: one flat colour, still after a second try 1 s later; `"blank": true`). `scripts/contact-sheet.mjs` puts many images on one labelled sheet.

Tested with Node 24.16 and Google Chrome 158 on macOS (2026-12-03). Needs Node 22.4+ (global `WebSocket`). Chrome is found in the usual macOS and Windows install folders; `CHROME_PATH` overrides.

## Steps

1. **Get a URL.** Local dev server (`http://localhost:5173/...`), a deployed page, or `file://` for a static file. If the game is not served yet, start its dev server first and wait until it answers.
2. **Read the start screen and the game's state.** Find the selector of the button that starts play (grep the game's HTML/JS for the title screen). Games that create their canvas after loading assets need `--ready canvas`. If you need numbers, find where the game keeps them on `window` (or expose them, e.g. `window.game = { score, renderer }`).
3. **Shoot.**
   ```bash
   node <skill-dir>/scripts/game-shot.mjs <url> <out.jpg> [--preset phone|desktop|poster] [--start SEL] [--keys "d:1500"] [--tap "50%,70%@0;50%,70%@800"] [--eval EXPR] [--hide ".hud"] [--wait 2500]
   ```
   `node <skill-dir>/scripts/game-shot.mjs --help` lists every option and the `--tap` step format. Save shots outside the source tree (a scratch or `.tmp/` folder) unless the user wants them kept.
4. **Read the result.** Done means all four checked:
   - exit code and `errors`: report every error line verbatim on exit 1; on exit 2 read stderr and fix the cause (start the server, set `CHROME_PATH`, fix the flag); on exit 3 the game drew nothing: read the warnings (a reload mid-shot means the dev server was still settling: shoot again), check the page loads in a browser, and use `--allow-blank` only when a flat frame is the right picture.
   - `warnings`: a missed `--start`, `--ready`, `--tap` selector, `--crop` selector, a throwing `--eval`, an unsigned or refused Telegram login means the shot or the numbers are not what you asked for; fix it and shoot again.
   - `eval` / `taps`: the numbers you came for are there and `taps` equals the taps you planned.
   - the image itself: open it and look. A black or empty frame, a loading screen or a title screen where gameplay was expected is a failed shot, whatever the exit code.

## Recipes

- **Before/after a visual change**: shoot the same URL with identical flags before editing and after, name them `before.jpg` / `after.jpg`, and compare the two images side by side.
- **Poster / store shot (4:5, 720x900)**: `--preset poster --start SEL --hide "<HUD selectors>" --wait 3000`. Pick a `--wait`, `--keys` or `--tap` that lands on an action moment.
- **Play a tap game through a round**: `--start SEL --tap "50%,60%@0;50%,60%@900;50%,60%@1800" --wait 4000 --eval "({ score: game.score, best: localStorage.best })"`. Times are ms after the start click; keys and taps share that clock. On phone and poster a tap is a real touch (`pointerType` `touch`, then `click`); on desktop a mouse click. A selector target taps the element's centre at that moment, e.g. `--tap "#retry@6000"`. Taps are DevTools round trips (10–20 ms each), so a tap that must land on an exact frame belongs in an in-page bot flag (e.g. `?bot=1`) instead.
- **Numbers from the page**: `--eval` runs after `--wait`, awaits promises, and lands in the JSON as `eval`. Draw calls: `"renderer.info.render.calls"` (with `renderer.info.autoReset = false` the count covers every pass); replay length: whatever the game stores, e.g. `"replay.duration"`; several at once: return an object. Report the measured value, not the plan.
- **Inspect a detail at phone size**: `--crop X,Y,W,H` (CSS px of the viewport) or `--crop SEL`, plus `--zoom 3`, e.g. a rock texture or a HUD icon. Output size is crop × pixel ratio × zoom.
- **Many shots at once**: `node <skill-dir>/scripts/contact-sheet.mjs sheet.jpg <shots folder or files…> [--cols N] [--width 1600]`, then open the one sheet instead of every image. Each image keeps its file name as a label; name shots so the label says what it is.
- **Telegram Mini App member screens**: `--telegram` blocks `telegram.org/js/*` and injects a fake `Telegram.WebApp` (random user id per run, `--telegram-user '{"id":42,"first_name":"Ann"}'` to pin one). Its `initData` hash is a dummy unless `GAME_SHOT_BOT_TOKEN` holds a bot token; then it is signed like Telegram's, so a **local** server run with that same **test** token logs the fake user in (`"telegram":{"signed":true}` in the JSON). `openInvoice` answers `paid` (`--telegram-invoice cancelled|failed|pending`), and every WebApp call is listed in `gameShotTelegram.calls` for `--eval`: an array of `[method, ...args]` entries in call order, callbacks left out (`["openInvoice", "https://t.me/$abc"]`, `["MainButton.setText", "Play"]`). A `Telegram login refused (HTTP 401 …)` warning means the server checks with another token than `GAME_SHOT_BOT_TOKEN` (or was not restarted after its token changed): the shot shows the guest screen.
- **HUD vs Telegram's controls**: `--telegram-fullscreen` (iPhone full screen: `safeAreaInset` 47/34, `contentSafeAreaInset` top 46, `isFullscreen` true, matching `--tg-*-inset-*` CSS) or `--telegram-insets T,B[,CT,CB]`; the HUD must sit below top + content-top.
- **Desktop layout**: `--preset desktop` (1280x720 @1x, no touch). Phone is the default (390x844 @2x, touch emulation on).
- **Error smoke test only**: `--wait 3000` and check the exit code; the image is still worth a glance.

## Gotchas

- WebGL runs on SwiftShader (software) in headless mode: slow frame rates and some missing post effects are the environment, not the game. Judge composition and colour, not FPS.
- Keys are real key events (`key` and `code` set: `d` → `KeyD`, `space` → `Space`, `ArrowLeft`). Games that read keys only on `requestAnimationFrame` need steps of at least a few hundred ms.
- `--start` and taps are real input at a point; an overlay covering the target catches them instead.
- A page without `<meta name="viewport" content="width=device-width">` lays out 980 px wide on the phone preset; tap coordinates stay in the 390 px viewport.
- `--hide` sets `visibility: hidden`, so layout does not shift.
- A signed `--telegram` launch is a real login on any server holding that token: point it at local or staging servers with a test bot's token only.
