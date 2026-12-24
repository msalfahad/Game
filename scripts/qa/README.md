# QA harness

Headless-browser regression tests for Bash Arena. They drive the **built** game
exactly like a player (taps, keys, rotation, network drops) and print one
`PASS` / `FAIL` line per check. Each script exits non-zero if any check fails.

## Run it

```bash
npm run build && (cd server && npm run build)          # build what you want to test
PORT=3016 DATA_DIR=/tmp/ba-qa-data node server/dist/index.js &   # serves dist/ + the online server

QA_BASE=http://localhost:3016/ scripts/qa/all.sh        # everything, ~20-30 min
QA_BASE=http://localhost:3016/ scripts/qa/all.sh quick  # all flows, no 33-game sweep, ~6 min
node scripts/qa/flow-back.mjs                           # or one script at a time
```

Needs `playwright-core` and a Chromium. In the team sandbox both are found
automatically. Elsewhere: `npm i --no-save playwright-core && npx playwright-core install chromium`,
or point the harness at existing copies:

| Variable | Meaning | Default |
|---|---|---|
| `QA_BASE` | URL of the game under test | `http://localhost:3016/` |
| `QA_OUT` | Folder for logs and screenshots | `<tmp>/bash-arena-qa` |
| `QA_MODULES` | Folder that contains `node_modules/playwright-core` | repo, then the sandbox tools folder |
| `QA_CHROMIUM` | Chromium executable | `/opt/pw-browsers/chromium`, else Playwright's own |

Use `localhost` (not `127.0.0.1`) in `QA_BASE`: the game only registers its
service worker on https or localhost, and `flow-sw` needs it. Run **one**
script at a time — they are CPU-heavy on a software renderer.

## What each script proves

| Script | Time | Checks |
|---|---|---|
| `unused.mjs` | 1 s | No browser. Lists source files nothing imports; fails if developer folders (`assets-staging`, `scripts`, `docs`, …) are inside `dist/`. |
| `flow-back.mjs` | 45 s | **No menu traps the player.** BACK from PLAY ONLINE and LEADERBOARD returns to a title that takes input; queue CANCEL, party LEAVE, the whole local menu chain, ✕ in a match, phone BACK on the results screen; rematches do not pile up history entries. |
| `flow-storage.mjs` | 30 s | **Blocked storage.** With `localStorage` throwing on access, and with every call throwing: boots to the title, toggles work, a match runs to the results screen, online sign-in works, 0 uncaught errors. Control: settings still persist when storage works. |
| `flow-input.mjs` | 90 s | **Input.** No stuck key after Shift, Caps Lock, keys without `code`, window blur / tab switch release keys and the touch stick, Space on a menu is not carried into the match and cannot re-click START, gamepad release; kart + boat SPEED keeps the held item, Night Heist TORCH toggles once, ✕ / 🔊 never spawn a stick, the bare ⚡ corner still works. |
| `flow-online.mjs` | 45 s | **Online edge cases** (needs the server). Arabic name kept, markup stripped; "invite link copied" notice visible on the party screen; invite link carries and remembers `?server=`; a connection lost mid-match stops the match, shows the title and a clear message while the other player keeps playing; PLAY ONLINE → QUICK PLAY works again afterwards; LEAVE SERIES in the countdown; a drop in the queue; a drop while playing offline changes nothing. |
| `flow-misc.mjs` | 2.5 min | FPS badge / TUNING / saved tuning / debug handle only with `?debug=1`; correct background picture and **0 requests with an error** in four games; rotating the phone mid-match gives exactly the camera of a fresh start in that orientation (hockey, kart, a standard arena, a top-down game); a failed script download turns the loading screen into "tap to reload". |
| `flow-sw.mjs` | 10 s | Service worker: installs, the page is cached once without the invite query, old bundles are pruned, the leaderboard is never cached, the game opens offline (also from an invite link), an uncached file fails as a missing file. |
| `sweep.mjs` | 12-25 min | **All 33 games** offline on a 390x780 phone with an idle player: each must start, reach the results screen and produce 0 uncaught errors, 0 console errors/warnings, 0 HTTP errors (404s), 0 failed requests, no stray DOM. Screenshots at 2 s / 8 s / 20 s and at the results screen. Also prints (information only) which games an idle player won and which ended in under 25 s. `node scripts/qa/sweep.mjs frost-1,dune-4` runs a subset. |

## How it works

- `lib.mjs` installs Playwright's virtual clock and turns WebGL draw calls into
  no-ops while fast-forwarding (`turbo`), so game logic runs at 60 virtual fps
  without paying for software rendering. One honest frame is drawn before each
  screenshot (`shot`). A full match takes 10-60 s of real time.
- Every page is created with `serviceWorkers: 'block'` (except in `flow-sw`), so
  a cached old build can never mask the build under test.
- Scripts that need to look inside the game open it with `?debug=1`, which
  exposes `window.__ba = { engine, input, match }` (never present for players).
- `newPage()` returns a `log` with uncaught errors, console errors/warnings,
  HTTP responses >= 400 and failed requests; tests assert these stay empty.

## Adding a check

Copy the shape of `flow-back.mjs`: `const c = checker('name')`, then
`c.ok(condition, 'what the player should see', detail)` and `c.done()` at the
end. Add the script name to `steps` in `all.sh`.
