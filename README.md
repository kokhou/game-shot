# game-shot

Screenshot any web game in headless Chrome, catch its JavaScript errors, and make clean 4:5 posters, from one command with **no dependencies**.

```bash
node skills/game-shot/scripts/game-shot.mjs http://localhost:5173/ shot.jpg --start "#play" --keys "d:1500" --hide ".hud"
# {"url":"http://localhost:5173/","out":"/…/shot.jpg","width":780,"height":1688,"started":true,"errors":[],"warnings":[]}
```

- Emulates a phone (390x844 @2x, touch) by default; `--preset desktop` (1280x720) or `--preset poster` (4:5, 720x900).
- Clicks your start button once it is enabled, holds keys like a player, hides HUD elements right before the shot.
- Prints one JSON line and sets the exit code: **0** clean, **1** the page threw or logged `console.error`, **2** usage / Chrome / load failure. Handy in CI and for AI coding agents.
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
  --hide SEL        selectors hidden just before the shot, e.g. ".hud,.joystick"
  --wait MS         wait after start/keys before the shot (default 2500)
  --timeout MS      max wait for load, --ready and --start (default 15000)
```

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
```

Headless Chrome renders WebGL with SwiftShader (software), so frame rates are low and heavy post effects may differ slightly from a GPU. Judge composition and colour, not FPS.

## Use it as an Agent Skill

Copy (or symlink) `skills/game-shot/` into your agent's skills folder, e.g. `.claude/skills/game-shot/` in your project or `~/.claude/skills/game-shot/`. The agent then reaches for it when it needs to see the game, check for errors or make a poster. `skills/game-shot/evals/evals.json` holds behaviour test cases (prompt → expected agent behaviour) in the skill-creator format.

## Development

```bash
npm test   # runs the CLI against the sample pages in test/fixtures (needs Chrome)
```

CI (`.github/workflows/test.yml`) runs `npm test` and one CLI shot of a sample page on `windows-latest` and `macos-latest` with Node 22, using the Chrome preinstalled on GitHub's images. The shot is uploaded as a build artifact.

## License

MIT
