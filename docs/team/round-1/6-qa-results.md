# Agent 6 — QA & bug fixes, upgrade round 1: results

Branch `team/agent6` (based on `b4e5f5a`). Everything below was verified by
running the built game in headless Chromium against my own server on port 3016.
Evidence (logs + screenshots): `/tmp/claude-0/s/691903547355/scratchpad/agent6/r1/`.

## Result in one table

| # | Goal | Status | How it was verified (final build) |
|---|---|---|---|
| 1 | BACK soft-lock (blocker) | **Fixed** | `flow-back.mjs` 31/31 |
| 2 | Blocked storage (blocker) | **Fixed** | `flow-storage.mjs` 18/18 |
| 3 | Input bugs | **Fixed** | `flow-input.mjs` 37/37 |
| 4 | Recurring 404 | **Fixed** | Sweep: 0 HTTP errors in 33 games (was 26 games with a 404); `flow-misc.mjs` |
| 5 | Connection drop, invites, names | **Fixed** | `flow-online.mjs` 29/29 |
| 6 | Developer leftovers, dead files | **Fixed** (two files left on purpose, see below) | `flow-misc.mjs`, `unused.mjs` |
| 7 | Rotation mid-match | **Fixed** | `flow-misc.mjs` (camera identical to a fresh start, 4 games, both directions) |
| — | 33-game sweep | **33/33 pass** | 0 page errors, 0 console errors, 0 HTTP errors (0 404s), 0 failed requests, no stray DOM; 27 min |
| — | Service worker | Improved | `flow-sw.mjs` 11/11 |

Totals on the final build: **155/155 flow checks, 33/33 games**. `npm run build`
and `cd server && npm run build` are clean.

## What changed, per goal

### 1. BACK soft-lock
- Cause: `show()` hid only its own six screens, so BACK from PLAY ONLINE / LEADERBOARD
  left that screen on top of the title, swallowing every tap.
- Fix: `show()` and `hideScreens()` in `src/ui/screens.ts` now hide every `.screen`
  under `#screens` — including screens other agents add later (TV, etc.).
- Also: hero select has a ◀ BACK button; the online series countdown has
  ✕ LEAVE SERIES; phone BACK on a menu reached after a match (results, countdown,
  queue, party) returns to the title; rematches reuse one history entry
  (history length stayed 3 → 3 over three matches, was +1 per match).
- Test: every menu transition asserts that exactly one screen is visible **and**
  that it owns the pixel at the screen centre, then presses PLAY to prove the
  title takes input.

### 2. Blocked storage
- New `src/core/storage.ts` (`store.get/set/remove`, try/catch + in-memory
  fallback). Used in `main.ts`, `screens.ts`, `online.ts`, `net/client.ts`.
  `daily.ts` and `tuning.ts` were already guarded.
- `install.ts`: service-worker / display-mode access cannot throw into boot.
- `index.html`: if the game script fails to start at all, the loading screen
  becomes "COULD NOT START THE GAME — TAP TO RELOAD" (tested by blocking the bundle).
- Tested in two modes — `localStorage` access throws, and every call throws:
  boots to the title, sound toggles work, a full match reaches the results
  screen, online sign-in works, 0 uncaught errors. Control: with working storage
  the settings still persist across a reload.

### 3. Input (`src/core/input.ts`)
- Keys are matched by `event.code`, with a case-insensitive `event.key` fallback:
  no stuck movement after Shift, Caps Lock works.
- Window blur, tab/app switch and `pagehide` release all keys, the touch stick
  and queued presses.
- A touch that starts on a `<button>`, a `[data-nostick]` control, ✕ or 🔊 is no
  longer also an ⚡ corner tap and never spawns a stick. Verified by outcome:
  kart and boat keep the held item when SPEED is pressed; the Night Heist TORCH
  toggles exactly once on its right edge; the bare ⚡ corner still fires.
- Also fixed while there: Space/Shift pressed on a menu are not carried into the
  match; a started match blurs the focused START button (Space could re-click
  it); gamepad stick release stops the hero; Ctrl/Cmd/Alt shortcuts are ignored.
- Note for balance (Agent 1): a button that overlaps the ⚡ corner used to fire
  **twice** per tap when its action is the same as the game's ability and has
  no cooldown. From reading the code this applies to the right edge of Musical
  Chairs RUN (not measured). Such a tap now counts once. No rule changed.

### 4. The 404
- `src/game/world.ts`: per-game art is requested only for ids in `GAME_BG`
  (`frost-4`, `inferno-4`, `dune-4` — the files that exist). Add an id there when
  adding `public/maps/<gameId>-bg.webp`.
- A background that finishes loading after its match was quit is no longer
  painted behind the next match.
- Only the background-candidate block was touched (Agent 3 owns the rest).

### 5. Connection drop, invites, names
- Lost connection while in the online flow: the socket is dropped, the 3D match
  and HUD stop, the title is shown with "📡 Connection lost — the online game was
  stopped. Tap PLAY ONLINE to reconnect." The other player keeps playing.
- Queue hang: PLAY ONLINE now always signs in on a fresh socket before anything
  is queued. After a drop: PLAY ONLINE → QUICK PLAY → "1/4 players in queue. Bots
  join in 5s…" → series starts.
- A drop while the player is on the title or in the offline menus changes nothing.
- Invite link: `?server=` is remembered before the query is stripped; the
  generated link carries `room` and `server`.
- Notices float above the current screen (`#titleBanner`, fixed, z-index 46), so
  "📋 Invite link copied" is visible on the party screen.
- `server/src/accounts.ts` `sanitizeName`: any-script letters/marks/digits.
  "محمد" is kept; `<b>x</b>&"quote` still becomes `bxbquote`.

### 6. Developer leftovers and dead files
- FPS badge, TUNING button/panel, **saved tuning values** and the `window.__ba`
  test handle exist only with `?debug=1`. (A player who once set "bot skill 50 %"
  no longer keeps it forever: verified, a saved half-length match is ignored.)
- Deleted `src/assets/loader.ts`, `src/assets/character-models.ts` (imported by
  nothing, referenced missing files).
- `shoot.html` + `src/shoot.ts` are a working developer tool (renders hero
  portraits), so they were **moved** to `scripts/dev/` instead of deleted. Vite
  dev still serves them (`/scripts/dev/shoot.html` → 200); I did not run a render.
- `dist/` contains no developer files: 117 files, 35.9 MB, no `assets-staging`.

### 7. Rotation
- `IsoCamera.frame()` takes a zoom number **or** a function of orientation and
  re-evaluates it on resize; the climb camera keeps its follow offset.
- `match.ts:158` and `net/onlinehockey.ts:70` pass the function form.
- Verified numerically: after rotating, camera position and aspect equal a fresh
  start in that orientation for Ice Hockey, Race Kart, Gem Grab and The Great
  Escape, portrait→landscape and landscape→portrait.

### Extra: service worker (`public/sw.js`)
Page cached under one key (an invite-link first visit still starts offline);
failed requests no longer answered with `index.html`; old hashed bundles pruned;
`/leaderboard` and `/healthz` never cached; cache name `ba-v2`.

## For the lead: files outside my assignment

| File | Owner | Edit |
|---|---|---|
| `src/main.ts` | shared | `?debug=1` gating, `store`, history/popstate handling, `__booted`, `__ba` |
| `src/net/client.ts` | Agent 4 | 7 `localStorage` calls → `store` (no logic change) |
| `src/net/onlinehockey.ts` | Agent 4 | line 70: zoom passed as a function |
| `src/game/match.ts` | — | line 158: zoom passed as a function |
| `server/src/accounts.ts` | Agent 4 | `sanitizeName` regex |

### Expected merge conflicts (checked with `git merge-tree` against the branches as they were during this round)

| With | File | How to resolve |
|---|---|---|
| Agent 4 | `server/src/accounts.ts` | Keep Agent 4's version. Then in **both** places that clean a name (`sanitizeName` and the inline `clean` in `hello`) replace `/[^\w\- ]/g` with `/[^\p{L}\p{M}\p{N}_\- ]/gu`. |
| Agent 5 | `src/net/client.ts` | Keep Agent 5's structure; write `store.get(…)` / `store.set(…)` where it says `localStorage.getItem` / `setItem`, and keep `import { store } from '../core/storage'`. |
| Agent 5 | `src/net/onlinehockey.ts` | `this.engine.camera.frame(HALF, this.spectator ? tvZoom(1.28) : (portrait) => (portrait ? 1.62 : 1.28));` |
| Agent 5 | `src/main.ts` | Keep both sides. My lines to keep: the `if (DEBUG) { loadTuning(); startFpsMeter(); }` block, the `popstate` handler, `__booted = true` after `show('scrTitle')`, and the `__ba` line at the end. |

No conflict with `team/agent1`, `team/agent3` or `worktree-agent-a0e47d074ff5d1127`
(6 commits, touches the menus/HUD) as they stood at the end of my round. A trial
merge of those three with `team/agent6` in a throw-away tree type-checks (client
and server). I did **not** run the harness on that merge — the branches were
still moving.

Things to know after merging:
- TV mode installs its own `net.cb.onDisconnect`, so my "drop the socket" handler
  does not interfere with its auto-reconnect.
- Agent 5 also calls `resolveServerUrl()` in `main.ts` before `offerInviteJoin()`.
  Mine is inside `offerInviteJoin()`. Both are harmless together.
- Any new menu screen should be a `.screen` inside `#screens`; `show()` then
  hides it automatically.
- Other agents' harnesses that read `#fpsMeter` or use the TUNING panel need
  `?debug=1` now.

**Re-run after merging:** `scripts/qa/README.md`. Short version:

```bash
npm run build && (cd server && npm run build)
PORT=3016 DATA_DIR=/tmp/ba-qa-data node server/dist/index.js &
QA_BASE=http://localhost:3016/ scripts/qa/all.sh quick   # ~6 min, 155 checks
QA_BASE=http://localhost:3016/ scripts/qa/all.sh         # + the 33-game sweep, ~30 min
```

## Sweep (final build, offline, 390x780, idle player)

33/33 started and reached the results screen. 0 uncaught errors, 0 console
errors or warnings, 0 HTTP errors, 0 failed requests, nothing left in the DOM
after the results, no control off-screen. Screenshots:
`agent6/r1/sweep/<game>-{a,b,c,end}.png`; table: `agent6/r1/sweep-final.log`.

Information for the balance agent (not a pass criterion, one idle run per game,
taken on **my** branch, which has none of Agent 1's tuning):
- Idle player still won: `inferno-1` Lava Hockey, `dune-4` Night Heist.
- Results screen reached by the 20 s sample: `inferno-2`, `dune-4`, `mech-2`,
  `pirate-2`. The sweep samples at 2 / 8 / 20 s, so "20 s" means "over by then".

## Not done / not verified

- **GPU memory leak (study B3)** — not in this round's goals; `clearScene()` lives
  in `engine.ts` (Agent 4).
- **`src/game/backdrop.ts`, `src/game/skydome.ts`** — still imported by nothing
  (`node scripts/qa/unused.mjs` lists them). Left in place because they are
  graphics files Agent 3 may pick up; delete after the merge if still listed.
- **`src/game/games/race.ts`** ships in the bundle but no game uses the `race`
  mechanic; removing it means editing the game registry (not my file).
- **Source map** (`dist/assets/*.js.map`, 3.9 MB, full source) is still published;
  one line in `vite.config.ts` if the owner agrees.
- **13 MB of WAV voices and 7 MB of 2D sprite sheets** still ship (study report).
- No real phone, no real gamepad: touch is real Chromium touch events, the
  gamepad test stubs `navigator.getGamepads`, audio cannot be heard here.
- The portrait render tool was moved but not run end to end.
- Not tested against GitHub Pages (not reachable from the sandbox).
- The sweep and flows ran on `team/agent6` only, not on a merge of all branches.
- Hot Potato's leftover `document` listener after ✕ and the per-frame smoothing
  issues (study m4, m14) are untouched.

## Proposed for round 2

1. Re-run the whole harness on the merged branch and fix what the merge breaks.
2. GPU leak: dispose per-match resources in `clearScene()`, verified with the
   GL object counters from the study round (target: flat after match 2).
3. Extend the sweep with pass criteria for the other agents' work: no idle win,
   no match under 25 s, no overlapping HUD boxes, landscape 640x360 pass.
4. `dispose()` hook for game modules (stale listeners / timers after ✕).
5. Persist QUALITY, confirm on ✕ in online matches, rename button for players.
6. Shrink the download: Opus voices, drop unused sprite sheets, hide source maps.
