# game-shot

Screenshot and play any web game in headless Chrome: tap and press keys through a round, read the score from the page, crop and zoom into details, put many shots on one contact sheet, launch it as a Telegram Mini App member, and catch its JavaScript errors. One command, **no dependencies**.

```bash
node skills/game-shot/scripts/game-shot.mjs http://localhost:5173/ shot.jpg --start "#play" --keys "d:1500" --hide ".hud"
# {"url":"http://localhost:5173/","out":"/…/shot.jpg","width":780,"height":1688,"started":true,"errors":[],"warnings":[]}
```

- Emulates a phone (390x844 @2x, touch) by default; `--preset desktop` (1280x720) or `--preset poster` (4:5, 720x900).
- Clicks your start button once it is enabled, holds keys and taps on a timeline like a player, hides HUD elements right before the shot.
- Reads any page expression into the JSON (`--eval "game.score"`), so a run can report score, draw calls or replay length.
- Crops and zooms (`--crop 100,300,80,80 --zoom 4`) to judge texture detail at phone size.
- `--telegram` fakes a Telegram Mini App member launch (signed `initData` when you give it a test bot token) to see member-only screens.
- `contact-sheet.mjs` lays a folder of shots out on one labelled image.
- Prints one JSON line and sets the exit code: **0** clean, **1** the page threw or logged `console.error`, **2** usage / Chrome / load failure, **3** the frame is blank (one flat colour, even after a second try 1 s later). Handy in CI and for AI coding agents.
- Talks to Chrome over the DevTools protocol with Node's built-in `fetch` and `WebSocket`; no Puppeteer, no npm install.

It also ships as an [Agent Skill](skills/game-shot/SKILL.md) so a coding agent (e.g. Claude Code) can look at the game it is building.

## Requirements

| | Tested |
|---|---|
| Node.js | 24.16 (needs 22.4+ for the global `WebSocket`) |
| Google Chrome | 158 |
| OS | macOS. Windows: the tests run on GitHub's `windows-latest` (`.github/workflows/test.yml`), not yet on a real machine. |

Chrome is looked up in the usual install folders (`/Applications`, `~/Applications`; on Windows `Program Files`, `Program Files (x86)`, `%LOCALAPPDATA%`; Chrome, Chromium, Canary, Edge). Set `CHROME_PATH` to use another binary.

## Usage

```
game-shot <url> <out.jpg|out.png> [options]

  --preset phone|desktop|poster  viewport (default phone)
  --size WxH        custom viewport in CSS px (pixel ratio 1 unless --dpr; touch emulation
                    follows --preset, so add --preset desktop for a mouse page)
  --dpr N           device pixel ratio
  --ready SEL       wait until SEL exists first (e.g. canvas, for games that load assets before creating it)
  --start SEL       click SEL once it exists and is not disabled
  --keys SPEC       hold keys in turn: "d:1500,ArrowLeft:600,space:200" (ms each)
  --tap STEP        tap during play (repeat, or join steps with ";"): TARGET[@MS[:HOLD]]
                    TARGET = X,Y (CSS px) | X%,Y% | selector; MS after play starts; HOLD ms down
  --wait MS         wait after start/keys/taps before the shot (default 2500)
  --eval EXPR       page expression read after the wait, printed as "eval" in the JSON
  --hide SEL        selectors hidden just before the shot, e.g. ".hud,.joystick"
  --crop X,Y,W,H    keep only this viewport rect (CSS px), or --crop SEL for an element
  --zoom N          render N times larger (with or without --crop)
  --telegram        launch as a Telegram Mini App member (fake Telegram.WebApp, official script blocked)
  --telegram-user JSON   the fake user, e.g. '{"id":42,"first_name":"Ann"}'
  --telegram-invoice S   what openInvoice answers: paid (default), cancelled, failed, pending
  --telegram-insets T,B[,CT,CB]  safe-area insets in CSS px (device top/bottom, Telegram's controls top/bottom)
  --telegram-fullscreen  isFullscreen true, insets of an iPhone in full screen (47,34,46,0) unless set
  --allow-blank     a one-colour frame is fine: no second try, no exit 3
  --timeout MS      max wait for load, --ready and --start (default 15000)
```

Taps are touches on the phone and poster presets (the page sees `pointerType: "touch"` and then a `click`) and mouse clicks on desktop. Keys and taps share one clock that starts right after the `--start` click; `--wait` begins when both are done.

`HIDE` and `KEYS` environment variables work as fallbacks for `--hide` and `--keys`. The output format follows the file extension (`.png`, otherwise JPEG at quality 85). `npm link` (or `npm i -g .`) puts a `game-shot` command on your PATH.

Examples:

```bash
# Poster for a store page or social post: gameplay, no HUD
game-shot https://example.com/my-game/ poster.jpg --preset poster --start "#go" --hide ".hud" --wait 3000

# Before/after a visual change: same flags twice
game-shot http://localhost:5173/ before.jpg --start "#go" --wait 2000
game-shot http://localhost:5173/ after.jpg  --start "#go" --wait 2000

# CI smoke test: fail the job on any runtime error
game-shot http://localhost:4173/ smoke.jpg --wait 3000 || exit 1

# Play a tap game for a few seconds and read the score and draw calls
game-shot http://localhost:5173/ run.jpg --start "#go" --tap "50%,60%@0;50%,60%@900;50%,60%@1800" --wait 3000 \
  --eval "({ score: game.score, drawCalls: renderer.info.render.calls })"
# the JSON line then ends with  "taps":3,"eval":{"score":…,"drawCalls":…}

# Texture detail at phone size: a 60x60 px patch, 4x larger
game-shot http://localhost:5173/ rock.png --start "#go" --crop 160,420,60,60 --zoom 4

# Member-only screen of a Telegram Mini App, against a local server that uses a test bot token
GAME_SHOT_BOT_TOKEN="$TEST_BOT_TOKEN" game-shot http://localhost:5173/ member.jpg --telegram --tap "#tip@500" --wait 1000

# Does the HUD clear Telegram's full-screen controls? (the HUD should sit below 47 + 46 CSS px)
game-shot http://localhost:5173/ fullscreen.jpg --telegram-fullscreen --start "#go" --wait 1500

# Look at 20 shots at once
node skills/game-shot/scripts/contact-sheet.mjs sheet.jpg shots/ --cols 5
```

### Fake Telegram launch

`--telegram` answers any `telegram.org/js/*` request with an empty script (the official `telegram-web-app.js` would replace an injected `Telegram.WebApp` with an empty one) and installs a fake `window.Telegram.WebApp` before the page's own scripts run: `initData` / `initDataUnsafe` for a fake user (a random id per run unless `--telegram-user` sets one), `isVersionAtLeast()` true, `MainButton` / `BackButton` / `HapticFeedback` / in-memory `CloudStorage`, the `--tg-*` CSS variables, and an `openInvoice` that answers `paid`. Every method call is recorded in `window.gameShotTelegram.calls`, so `--eval "gameShotTelegram.calls"` shows what the page asked Telegram to do. Each entry is an array `[method, ...args]` with callback arguments left out, in call order, e.g. `[["ready"], ["expand"], ["HapticFeedback.impactOccurred", "light"], ["openInvoice", "https://t.me/$abc"]]`; button methods are prefixed with the button (`"MainButton.setText"`).

`--telegram-insets T,B[,CT,CB]` sets `safeAreaInset` (device: notch / home bar) and `contentSafeAreaInset` (Telegram's own close and menu row) and the matching `--tg-safe-area-inset-*` / `--tg-content-safe-area-inset-*` CSS variables; `--telegram-fullscreen` also sets `isFullscreen` and defaults the insets to an iPhone in full screen (`47,34,46,0`). Use them to check that a HUD clears Telegram's controls without a phone.

The `hash` in `initData` is a dummy unless `GAME_SHOT_BOT_TOKEN` is set; then it is signed exactly like Telegram signs launch data, so a server that checks it with the same token accepts the fake user. Use a **test** bot's token against a local or staging server: a signed launch is a real login. (`initData` has no Ed25519 `signature` field, so servers that check only that will reject it.) Without the token the JSON carries a warning that `initData` is unsigned. When the page's own Telegram login request (a URL with `telegram` and `auth`, `login`, `session` or `sign` in it) answers 4xx/5xx, a warning says the login was refused and the page ran as a guest: the server's token and `GAME_SHOT_BOT_TOKEN` differ, or the server was not restarted after its token changed.

### Blank frames

A frame of one flat colour (every pixel within 24 of one colour) means the game drew nothing: still loading, crashed, or the page reloaded itself mid-shot (a dev server such as Vite re-optimising its dependencies does this). game-shot then waits 1 s and shoots again; if the frame is still flat the JSON has `"blank": true` and the exit code is 3. A page that loads the same URL twice is named in the warnings. Crops are not judged; `--allow-blank` reports a flat frame without the second try or exit 3.

### Contact sheet

```
contact-sheet <out.jpg|out.png> <image|folder>... [--cols N] [--width PX] [--no-labels]
```

Lays the images out in a grid (a folder adds its `.png/.jpg/.jpeg/.webp/.gif` files sorted by name), each labelled with its file name, and prints `{"out","width","height","cols","images","files"}`. Exit 2 if an image is missing or unreadable. `npm link` also installs it as `game-shot-sheet`.

Headless Chrome renders WebGL with SwiftShader (software), so frame rates are low and heavy post effects may differ slightly from a GPU. Judge composition and colour, not FPS.

## Use it as an Agent Skill

Copy (or symlink) `skills/game-shot/` into your agent's skills folder, e.g. `.claude/skills/game-shot/` in your project or `~/.claude/skills/game-shot/`. The agent then reaches for it when it needs to see the game, check for errors or make a poster. `skills/game-shot/evals/evals.json` holds behaviour test cases (prompt → expected agent behaviour) in the skill-creator format.

## Development

```bash
npm test   # runs both CLIs against the sample pages in test/fixtures (needs Chrome)
```

CI (`.github/workflows/test.yml`) runs `npm test` and one CLI shot of a sample page on `windows-latest` and `macos-latest` with Node 22, using the Chrome preinstalled on GitHub's images. The shot is uploaded as a build artifact.

## License

MIT
