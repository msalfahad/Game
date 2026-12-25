# QA harness

Headless-browser regression tests for Bash Arena. They drive the **built** game
exactly like a player (taps, keys, rotation, network drops) and print one
`PASS` / `FAIL` line per check. Each script exits non-zero if any check fails.

## Run it

```bash
npm run build && (cd server && npm run build)          # build what you want to test
PORT=3016 DATA_DIR=/tmp/ba-qa-data node server/dist/index.js &   # serves dist/ + the online server

QA_BASE=http://localhost:3016/ scripts/qa/all.sh merged # after every merge: everything, under 15 min   (npm run qa)
QA_BASE=http://localhost:3016/ scripts/qa/all.sh quick  # menu / input / online flows, layout, fit, ~20 min     (npm run qa:quick)
QA_BASE=http://localhost:3016/ scripts/qa/all.sh perf   # per-game frame budget + HUD layout, ~3 min     (npm run qa:perf)
QA_BASE=http://localhost:3016/ scripts/qa/all.sh        # full: merged + every match played to the end   (npm run qa:full)
node scripts/qa/flow-back.mjs                           # or one script at a time
```

`all.sh` prints, per script, its `FAIL` lines, the detail lines of failing
games, the `(balance …)` information lines, one summary line with the time it
took, and a total. Exit code 0 only if every script passed. Full logs and
screenshots are in `QA_OUT`.

Needs `playwright-core` and a Chromium. In the team sandbox both are found
automatically. Elsewhere: `npm i --no-save playwright-core && npx playwright-core install chromium`,
or point the harness at existing copies:

| Variable | Meaning | Default |
|---|---|---|
| `QA_BASE` | URL of the game under test | `http://localhost:3016/` |
| `QA_OUT` | Folder for logs and screenshots | `<tmp>/bash-arena-qa` |
| `QA_MODULES` | Folder that contains `node_modules/playwright-core` | repo, then the sandbox tools folder |
| `QA_CHROMIUM` | Chromium executable | `/opt/pw-browsers/chromium`, else Playwright's own |
| `QA_SEED` | Random seed of `games.mjs` | `12345` |

Use `localhost` (not `127.0.0.1`) in `QA_BASE`: the game only registers its
service worker on https or localhost, and `flow-sw` needs it. Run **one**
script at a time — they are CPU-heavy on a software renderer.

## What each script proves

| Script | Time | Checks |
|---|---|---|
| `unused.mjs` | 1 s | No browser. Lists source files nothing imports; fails if developer folders (`assets-staging`, `scripts`, `docs`, …) are inside `dist/`. |
| `size.mjs` | 20 s | **Download size.** `dist/` total and by folder; no source map, no WAV, no PNG over 100 kB, no picture over 600 kB; main script size (brotli); 48 MP3 voices and 8 light hero models present. Then a real first visit with Chrome's network counters: bytes transferred until the title, for hero select, for world select and for a first match, each against a budget (`BUDGET` at the top of the file). |
| `gpu-leak.mjs` | 70 s | **GPU / memory leaks.** Ten mixed matches in one page, counting live WebGL buffers, textures, framebuffers and shader programs straight from the GL context. Menu counts must plateau, a repeated game must not be heavier, no listener may stay on `window` / `document` (the match that left it is named), no stray DOM, at most two WebGL contexts, the hero-select context holds nothing during a match, JS heap (after a forced GC) and DOM size do not grow. `gpu-leak.mjs 30` = long session; `gpu-leak.mjs 66 all` = every game twice (finds which game leaks). |
| `wind-model.mjs` | 1 s | **Wind Gauntlet model.** No browser. The gust schedule in `src/game/windmodel.ts` and its server copy `server/src/wind.ts` are identical (same constants, same wind at every tick for 58 seeds); no gust before 6 s, every gust is announced, turns at least 60 degrees and is stronger than a hero can walk; the first gusts cannot carry a standing hero from the middle over the edge, the last one can only be survived from the upwind side. |
| `wind-balance.mjs` | 6 min | **Wind Gauntlet can be won and lost** (not in `all.sh`). Offline, 10 matches each for a player who does nothing, one who only pushes against the wind, and one who runs upwind before each gust: last place / lives lost / wins must land in the agreed ranges, somebody falls in at least 8 of 10 matches, nobody before 6 s, the island is level when the match ends. `wind-balance.mjs smart 10 hard` = one kind, another difficulty. |
| `wind-view.mjs` | 30 s | **Wind Gauntlet visuals** (not in `all.sh`). Warning before the gust, the island leans more in a gust than in the calm, heroes stay glued to the leaning floor, the YOU marker sits on its hero on a tilted island, a hero is seen falling, quitting mid-gust levels the shared scene and the next game has no tilt. Screenshots of calm / warning / gust / fall / landscape. |
| `wind-online.mjs` | 95 s | **Wind Gauntlet online** (needs the server; real time; not in `all.sh`). One phone hosts a friends room with three server bots: the match reaches the podium, the phone shows calm / warning / gust and leans, lives are lost, the bots drift the way the phone's arrow points, the local hero's prediction corrections stay small in gusts. `node scripts/wind-sim.mjs 300` plays hundreds of matches on the server simulation alone for the same balance numbers. |
| `games.mjs` | 2-4 min | **Every game, 10 s each**, Medium tier, 390x780. (a) *Frame budget*: draw calls, triangles, textures, geometries, shader programs, scene objects and CPU time per frame, each compared with `perf-baseline.json`; more than 20 % over fails. (b) *HUD layout* at 390x780, 360x640 and 640x360: controls off-screen, overlapping controls / HUD parts, buttons under 40 px, compared with `hud-baseline.json`. See "Baselines" below. |
| `flow-back.mjs` | 45 s | **No menu traps the player.** BACK from PLAY WITH FRIENDS and LEADERBOARD returns to a title that takes input; PLAY → finding players CANCEL (also from CHANGE HERO, and nothing starts afterwards), party room LEAVE, the whole local menu chain, ✕ in a match, phone BACK on the results screen; rematches do not pile up history entries. |
| `flow-storage.mjs` | 30 s | **Blocked storage.** With `localStorage` throwing on access, and with every call throwing: boots to the title, toggles work, a match runs to the results screen, online sign-in works, 0 uncaught errors. Control: settings still persist when storage works. |
| `flow-input.mjs` | 90 s | **Input.** No stuck key after Shift, Caps Lock, keys without `code`, window blur / tab switch release keys and the touch stick, Space on a menu is not carried into the match and cannot re-click START, gamepad release; kart + boat SPEED keeps the held item, Night Heist TORCH toggles once, ✕ / 🔊 never spawn a stick, the bare ⚡ corner still works. |
| `flow-online.mjs` | 45 s | **Online edge cases** (needs the server). Arabic name kept, markup stripped; "invite link copied" notice visible on the party screen; invite link carries and remembers `?server=`; a connection lost mid-match stops the match, shows the title and a clear message while the other player keeps playing; PLAY finds a party again afterwards; a drop while "finding players" starts the same party offline; LEAVE PARTY in the countdown; a drop in the queue; a drop while playing offline changes nothing. |
| `flow-party.mjs` | 6 min | **The PLAY party** (round 4; starts its own file server and game servers, `QA_BASE` is not used — build `dist/` and `server/dist/` first). *No server* (a server that never answers, and a build with no server set up; English and Arabic): title order, one tap → finding players → the same party against bots within about 3 s with no message; PLAY WITH FRIENDS, LEADERBOARD and the TV each show a friendly translated screen with BACK. *Offline party*: 5 different games (at most 2 per world), card "GAME n OF 5" with standings and countdown, result rows +10/+6/+3/+1, totals add up to 100, podium order by the rules, PLAY AGAIN, HOME; the idle rule (prompt, tap, "you were away", the question on the next card) and no idle rule in PICK A GAME. *With a server*: PLAY online, result, card 2, AFK prompt and removal banner, a friends room playing a party and a host-picked single game, PLAY AGAIN. `offline` / `online` as the argument run one half. Screenshots `party-*.png`. |
| `flow-misc.mjs` | 2.5 min | FPS badge / TUNING / saved tuning / debug handle only with `?debug=1`; correct background picture and **0 requests with an error** in four games; rotating the phone mid-match gives exactly the camera of a fresh start in that orientation (hockey, kart, a standard arena, a top-down game); a failed script download turns the loading screen into "tap to reload". |
| `flow-sw.mjs` | 10 s | Service worker: installs, the page is cached once without the invite query, old bundles are pruned, the leaderboard is never cached, the game opens offline (also from an invite link), an uncached file fails as a missing file. |
| `flow-phone.mjs` | 35 s | **Phone behaviour.** A tab in the background for a minute: sound suspended, nothing scheduled, the match neither runs on nor jumps ahead, and it carries on afterwards. All 48 voice clips load and decode; a bark plays at match start. Low / Medium load the light hero models, High the full ones, hero select always the light ones. Automatic quality: steps down for a slow GPU, leaves the tier alone when the CPU is the limit, takes back a step that bought no frames. |
| `fit.mjs` | 2.5 min | **Every screen fits every phone and tablet** (needs the server for the online screens). Eleven device sizes with touch — iPhone SE 375x548, iPhone 15 Safari 393x659 / 393x745, Pro Max 430x739, the installed app 393x852 with a 59 / 34 px notch and home bar, Android 360x560 and 412x800, iPad 768x954 and 1024x698, phones on their side 659x393 and 852x393 with side insets — times title, settings, hero select, world select, game list, all 33 how-to cards, the Arabic pages, seven matches (one per camera family), results, online lobby, party room, intermission, series over, leaderboard and the TV lobby. Fails on: document scroll, a screen that scrolls, an element off-screen or under the notch / home bar, a tap target under 44 px, text clipped in a button, overlapping buttons, a list panel too short to use, a board that is not inside the free area or not as big as it allows, a layout that differs after rotating there and back. Also the iPhone-only Add-to-Home-Screen note. The safe-area insets are emulated with `?debug=1&safe=top,bottom,left,right` (or `__setSafe()`); `FIT_SHOTS=dir` saves a screenshot of every case; `fit.mjs menus` skips matches and online. |
| `sweep.mjs` | 3 min (`--fast`) / 12-25 min | **All 33 games** offline on a 390x780 phone with an idle player: each must start, reach the results screen and produce 0 uncaught errors, 0 console errors/warnings, 0 HTTP errors (404s), 0 failed requests, no stray DOM. Prints the balance lines: games an idle player **won**, matches decided in **under 25 s** or lasting **over 120 s** of play. Without `--fast`: honest frames and screenshots at 2 s / 8 s / 20 s and at the results screen. `node scripts/qa/sweep.mjs frost-1,dune-4` runs a subset. |
| `phone.mjs` | 5 min | Not in any mode; information. Mid-range phone emulation (390x780 at device pixel ratio 3, CPU slowed 4x): CPU time per frame for five representative games on Low / Medium / High, plus what each tier asks of the GPU (pixels, shadow map, draw calls, triangles). GPU time itself cannot be measured here (software renderer). |

## Baselines

`games.mjs` compares with two committed files. Both are rewritten by
`node scripts/qa/games.mjs --update` — do that **only for an intended change**
(new art that is meant to cost more, a HUD problem that was fixed), look at the
diff, and commit it with the change.

- `perf-baseline.json` — per game: draw calls, triangles, textures,
  geometries, programs, scene objects (exact: the run is seeded and the clock
  frozen, so they repeat to the unit) and CPU time in units of a fixed
  calibration loop. A value more than 20 % (plus a small absolute slack) over
  the baseline fails with `FRAME BUDGET <what> <now> is N% over the baseline`.
  CPU time is the 20th-percentile frame, best of up to three windows, and is
  scaled by how much slower the *whole run* was than the baseline — a busy
  machine slows every game alike and does not fail; one game getting slower
  than the others does.
- `hud-baseline.json` — per viewport, each known *kind* of collision
  (`overlap: mute x objective`) and the games it was seen in. A new kind
  fails as `NEW`; a known kind showing up in clearly more games fails as
  `SPREAD`; a kind that disappeared prints `FIXED` (run `--update` to drop it).
  The faint ⚡ corner hint lying under a game button is reported as
  information only.

`size.mjs` has its budgets in the file (`BUDGET`), measured on the round-2
build plus about 20 %.

## How it works

- `lib.mjs` offers two virtual clocks. `clock: 'playwright'` (the default, used
  by the older flows) is Playwright's. `clock: 'fast'` is the harness's own: it
  replaces `performance.now`, `Date.now`, timers and `requestAnimationFrame`
  inside the page, so `turbo(page, ms)` runs every frame and timer of the next
  `ms` in one call — about 10x faster. Switches on `window`:
  `__natural = false` (time moves only when the test says so: repeatable
  numbers), `__rafPaused = true` (a hidden tab), `__frameMs = 33` (a slow
  device), `__tick(ms)` (this frame used `ms` of CPU).
- WebGL draw calls are no-ops while fast-forwarding, so game logic runs at 60
  virtual fps without paying for software rendering. One honest frame is drawn
  before each screenshot (`shot`).
- `probes: true` counts live WebGL objects per context (`window.__glCounts()`)
  and listeners on `window` / `document` (`window.__listenerCounts()`);
  `seed: n` makes `Math.random` repeatable (`window.__reseed(n)` restarts it).
- `hudCheck(page)` returns the layout problems of the current screen.
- Every page is created with `serviceWorkers: 'block'` (except in `flow-sw`), so
  a cached old build can never mask the build under test.
- Scripts that need to look inside the game open it with `?debug=1`, which
  exposes `window.__ba = { engine, input, match }` (never present for players).
- `newPage()` returns a `log` with uncaught errors, console errors/warnings,
  HTTP responses >= 400 and failed requests; tests assert these stay empty.

## Game modules: the `dispose()` contract

The engine frees everything in the scene between matches, including meshes a
game detached mid-match. What it cannot see is anything a game put **outside**
the scene and its own UI div: listeners on `window` / `document`, timers,
audio. A game that does that must implement `dispose()` (see `GameModule` in
`src/game/context.ts`); `Match.stop()` calls it on finish, on ✕ and before the
next match, possibly more than once. `gpu-leak.mjs 66 all` shows whether a game
needs it.

## Adding a check

Copy the shape of `flow-back.mjs`: `const c = checker('name')`, then
`c.ok(condition, 'what the player should see', detail)` and `c.done()` at the
end. Add the script name to `flows` in `all.sh`.
