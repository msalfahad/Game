# Agent 6 — QA & bug hunt (read-only round)

Build tested: the shared copy at `http://localhost:3001` (commit `b312e8f`), headless Chromium, software GL.
Nothing under `/home/user/Game` was edited, built or committed.

## How I tested

| What | How | Where the evidence is |
|---|---|---|
| Smoke sweep, all 33 games, offline, phone portrait 390x780, touch | One browser, fresh page per game. Honest frames at 2 s / 8 s / 20 s of game time, then the match is fast-forwarded with the player AFK until the results screen. Records page errors, console errors, failed requests, HUD text, extra DOM nodes, off-screen buttons, leftovers after results. | `agent6/sweep.log`, `agent6/sweep/results.json`, `agent6/sweep/<game>-{a,b,c,end}.png` |
| Offline flows | ✕ quit mid-match → other game, finish → REMATCH x4 → OTHER GAMES, 8 more start/quit cycles, with live WebGL object counters | `agent6/flow1.log`, `agent6/flow1/` |
| Misc | storage blocked, stuck keys, mute/music, install button (iOS UA), daily card (clock set to a chosen day), rotate portrait<->landscape in 6 games, one landscape 640x360 frame of all 33 games, first 12 s of the fast-ending games sampled every 0.5 s | `agent6/flow2a.log`, `agent6/flow2b.log`, `agent6/flow2/` |
| Online (real time) | leaderboard up/down, quick play → bots → game → intermission → game 2 → ✕ quit → re-queue → phone BACK; party create → invite link in a 2nd browser context → 2v2 toggle → start → guest leaves → connection drop → reconnect | `agent6/flow3.log`, `agent6/flow3b.log`, `agent6/flow3/` |
| Targeted | leaderboard with server unreachable, Night Heist without any time tricks, corner-tap double fire | `agent6/flow4.log`, `agent6/flow4/` |
| Code review | every file in `src/` and `server/src/` for the bug classes in the brief | file:line in each finding |

All paths above are under `/tmp/claude-0/s/691903547355/scratchpad/`.

**Fast-forward method (reusable).** `tools/agent6/lib.mjs` installs Playwright's virtual clock and no-ops WebGL draw calls while fast-forwarding, so game logic runs at 60 virtual fps without paying for software rendering; one honest frame is drawn before each screenshot. A full match takes 10–50 s of real time instead of 8 minutes, and the whole 33-game sweep to the results screen takes about 12 minutes. Every finding that could be an artefact of this trick was re-checked without it (noted per finding).

**Good news first.** Across 33 full matches, 13 extra start/quit cycles and the online series: **0 uncaught page errors, 0 crashes, every game started, every game reached its results screen**, the ✕ quit left no buttons or overlays behind, REMATCH and OTHER GAMES work, the daily card works, quick play, party rooms, the invite banner, reactions and the intermission all work.

Severity: **blocker** = player cannot continue / game unusable for a group of players; **major** = clearly broken, hurts most sessions; **minor** = wrong but survivable; **polish**.
"Verified" = reproduced by running. "Code" = read in code only.

---

## BLOCKERS

### B1. ◀ BACK on PLAY ONLINE and on LEADERBOARD does nothing — the player is stuck
- **Where:** `src/ui/online.ts:125` and `:151` call `show('scrTitle')`; `src/ui/screens.ts:35-43` `show()` only hides its own six screens, never the online ones (`scrOnlineHome`, `scrBoard`, …).
- **Repro:** title → 🏆 LEADERBOARD → ◀ BACK. Or title → 🌐 PLAY ONLINE → ◀ BACK.
- **Observed (verified):** both screens stay on top. DOM after BACK: visible screens = `scrTitle` **and** `scrBoard` / `scrOnlineHome`; the element at the screen centre belongs to the online screen; PLAY cannot be tapped ("subtree intercepts pointer events"). The leaderboard has no other button, so the only way out is reloading the page. Screenshot `agent6/flow3/online-after-back.png`.
- **Fix:** in `show()` also hide the online screens (call the already-exported `hideOnlineScreens()`, or keep one shared list of screen ids). Effort **S**, risk low.

### B2. If the browser blocks storage the game never leaves "LOADING ARENA…"
- **Where:** unguarded `localStorage` at `src/ui/screens.ts:156-157,167,172`, `src/main.ts:101,106`, `src/net/client.ts:16,27,34,41,94,98-99`, `src/ui/online.ts:416`. (Only `tuning.ts` and `daily.ts` use try/catch.)
- **Repro:** open the game where `localStorage` throws (Safari with "Block all cookies", some in-app browsers, a cross-site iframe embed with third-party storage blocked).
- **Observed (verified):** `SecurityError: The operation is insecure.` thrown during boot, loading overlay stays forever (`agent6/flow2/storage-blocked.png`). Second variant, storage readable but `setItem` throws (quota / old private mode): MUSIC and ALL SOUND buttons throw and keep showing "ON".
- **Fix:** one `safeStorage` helper (`get/set/remove` in try/catch with an in-memory fallback) used everywhere. Effort **S**, risk low.

### B3. Every match leaks GPU memory; nothing is ever disposed
- **Where:** `src/core/engine.ts:110` `clearScene()` only detaches children. There are 3 `dispose()` calls in the whole client. Per match the game creates and abandons: a 2048² shadow map (`src/game/world.ts:148`), a 1200x1607 or 1920x1072 background texture (`world.ts:133`, ≈ 8–10 MB on the GPU each), floor/halo canvas textures, hundreds of tile/prop meshes, and one new `BoxGeometry` + material **per spark** (`src/game/match.ts:74`, same in `src/net/onlinefreeroam.ts`).
- **Measured (verified, live GL objects = created − deleted, `agent6/flow1.log`):**

| Point in session | textures | buffers | VAOs | framebuffers |
|---|---|---|---|---|
| title | 8 | 0 | 0 | 0 |
| in match 1 | 51 | 1,213 | 675 | 14 |
| after match 2 (one full Slip & Slide) | 60 | 6,220 | 1,977 | 15 |
| after 6 matches | 96 | 25,155 | 6,914 | 19 |
| after 14 matches | 186 | 34,355 | 9,574 | 27 |

  Growth per match: about +9 textures, +1 framebuffer/renderbuffer (the shadow map), +1,000 to +5,500 buffers. Deletions were never observed.
- **Impact (estimate, not measured in bytes):** roughly 35–45 MB of GPU memory per match (shadow map + background alone). A phone tab is normally killed somewhere in the hundreds of MB, i.e. after about 8–12 matches, and an online best-of-5 is 5 matches. There is also no `webglcontextlost` handler, so a lost context is a frozen black screen.
- **Fix:** (1) `clearScene()` traverses and disposes geometries, materials and their maps, and `light.shadow.map`; skip the cached hero GLB masters. (2) Share one particle geometry/material pool for sparks. (3) Cache background textures per family. (4) Add `webglcontextlost` → reload prompt. Effort **M**, risk medium (shared hero materials must not be disposed — test with the counters above; target is flat numbers after match 2).

---

## MAJOR

### M1. Four games are over in under 10 seconds, and four can be won without touching the screen
Verified with the player completely idle on NORMAL: the sweep (`agent6/sweep.log`) plus two extra runs per game sampled every 0.5 s (`agent6/flow2a.log`, section "first seconds"; the first of the two runs was printed to the console only, its numbers are quoted here). This does not need rule changes, only numbers.

| Game | What happens | Cause in code |
|---|---|---|
| **Sinking Ship** `pirate-2` | At 1.0 s **all four players have lost a life** (both runs). Match over at 5–6 s; in one run two bots were already at 0 lives at 4.5 s. | Tiles crack 0.8 s after being stood on, from the first frame, no start grace (`breaktiles.ts:153`). Bots re-pick a target only every 0.76–1.14 s (`breaktiles.ts:120`), and the nearest tile is the one they stand on. |
| **Floor Is Lava** `inferno-2` | Idle player melts at 3.0 s; two bots melt soon after and the match ends at 5.5 s (run 1) and 8 s (run 2) of a 75 s clock. | 2.6 s grace (`lavafloor.ts:54`) but the tile under you breaks during it; bots hop late (`lavafloor.ts:245`). |
| **Laser Dodge** `mech-2` | Bots are hit from the first second and lose 5–6 of their 9 lives within 12 s. In the sweep and in the daily test all three were out by 9–10 s and the **idle player won** with 1 life. | Bots do not jump the lasers reliably. |
| **Night Heist** `dune-4` | Lights out at ~4.5 s, cop blinded at 9.5–10 s (three runs). **Idle robber wins.** | Exposure adds per beam (`maze.ts:341`), two bot torches fill 6 s in ~3 s. |
| **Blast Zone** `inferno-3`, **Cannon Blast** `pirate-1` | **Idle player wins** (76 HP and 40 HP left); Crate Brawl idle = 2nd. | Bots target each other; an idle player is rarely hit. |

- Also verified: **the Daily Challenge was completed on the first try by an idle player in 10 s** (Laser Dodge day): "🏆 YOU WIN … 📅 DAILY COMPLETE! 🔥 1-day streak".
- In the other direction, **Avalanche Run** `frost-4`: bots reached 65 m at 8 s and the match still ended on time with the leader at 14 m — nobody reached the summit in 60 s.
- **Proposed numbers (rules untouched):** Sinking Ship: 3 s start grace before any tile cracks, bot retarget ≤ 0.35 s and never the current tile. Floor Is Lava: tiles do not start breaking until the grace ends; bots plan one tile ahead. Laser Dodge: bots jump when a beam is within 1 tile. Night Heist: cap exposure gain at 1.5 beams. Throw fights: bots pick the highest-HP target 50 % of the time. Effort **M**, risk low. Owner: balance agents; QA re-runs the idle sweep as the regression test (target: an idle player never finishes 1st, no match shorter than 25 s).

### M2. Night Heist is a black screen on portrait phones
- **Where:** `src/game/world.ts:141` night fog is linear from `halfSize*1.6` (48) to `halfSize*4.5` (135). `src/core/camera.ts` `frameTopDown` pulls the camera back for portrait: at 390x780 the camera is ≈125 units away, so everything is ≈88 % fogged to near-black; on a 19.5:9 phone it is 100 %.
- **Repro:** PLAY → Dune Clash → Night Heist on a portrait phone.
- **Observed (verified, also re-checked with no time tricks):** during the "4 s bright reveal" the map is black, heroes invisible, the torch shows nothing (`agent6/flow4/maze-honest-2.png`, `agent6/flow4/torch-tap-left.png`). In landscape the same game is visible (`agent6/flow2/land-dune-4.png`).
- **Fix:** scale the fog range by the same portrait factor as the camera, or disable distance fog for top-down games and darken with the light rig only. Effort **S**, risk low.

### M3. Movement keys stick when Shift (jump) is used; Caps Lock disables WASD
- **Where:** `src/core/input.ts:71-83` compares `e.key` to lower-case `'a' 'd' 'w' 's'` only.
- **Repro:** desktop: hold D, press Shift to jump, release D while Shift is still down → the browser reports key-up `'D'` → the hero keeps running right with no key held. Caps Lock on → WASD do nothing.
- **Observed (verified with the event sequence a real browser sends):** hero keeps running after release (`agent6/flow2/keys-0.png` → `keys-1-no-keys-held.png`); upper-case `A` is ignored (`keys-2-capslock-A-held.png`).
- **Fix:** use `e.code` (`KeyA`, `KeyD`, …) or lower-case `e.key`; clear all keys on `blur` and `visibilitychange`. Effort **S**, risk low.

### M4. Touch: buttons inside the bottom-right corner also fire the ⚡ ability
- **Where:** `src/core/input.ts:153` treats any touch in the bottom-right 150x150 px as "ability" before checking what was touched. The button's own `pointerdown` handler cannot stop it (different event).
- **Verified mechanism:** Night Heist TORCH button, tap the left part → "🔦 ON"; tap the right 26 px (inside the corner) → toggles twice, stays off (`agent6/flow4.log` lines "torch tap left/right", `agent6/flow4/torch-tap-*.png`).
- **Consequence in Race Kart and River Rush (code):** `ability()` = use item (`kart.ts:412`, `boat.ts:653`) and the SPEED button sits fully inside the corner (`kart.ts:748-750`, `boat.ts:1114-1115`). **Every press of SPEED throws away the item you are holding.** Sprint and Dodge Brawl already work around this ("dedupes corner+button", `sprint.ts:143`; `dodgeball.ts:157`), kart and boat do not.
- **Fix:** in `onTouchStart` skip the corner rule when the target is inside a game button (`closest('button,[data-nostick]')`), and skip it entirely for games that draw their own buttons. Effort **S**, risk low.

### M5. HUD elements are stacked on top of each other in 8 games
All verified in portrait 390x780 (sweep screenshots). Clock sits at top 64 px, objective at 100 px (`styles.css:107-108`), ✕ and 🔊 at top 64 px right (`styles.css:109-110`), taunt bubble at 20 %.

| Game | Overlap | Code | Screenshot |
|---|---|---|---|
| River Rush | minimap covers the clock and the objective | `boat.ts:1111` (top:70px) | `sweep/wild-1-b.png` |
| Croc River Raft | same | `raft.ts:563` | `sweep/sky-1-b.png` |
| Roller Rush Duo | progress bar covers clock and objective | `coaster.ts:381` | `sweep/sky-4-b.png` |
| Olympic Sprint | race timer covers the clock (which is a frozen "2:00"); lane panel covers the objective; **DASH and PUNCH buttons overlap by ~14 px** | `sprint.ts:713-718` | `sweep/pirate-4-b.png` |
| Musical Chairs | music notes over the objective text | `musicalchairs.ts:534` | `sweep/dune-2-b.png` |
| Dodge Brawl | score panel over the objective; taunt over both | `dodgeball.ts:475` | `sweep/sky-2-b.png` |
| Foot Brawl | RED score chip is under the ✕ button | `foosball.ts:490` | `sweep/wild-4-b.png` |
| Night Heist | "ESCAPE" role label over the objective | `maze.ts:515` | `sweep/dune-4-a.png` |
| Watermelon Bomb | taunt bubble covers the fuse countdown and cuts the objective | `hotpotato.ts:259` | `sweep/wild-3-b.png` |

- Landscape 640x360 is worse: the River Rush minimap sits on top of your boat (`flow2/land-wild-1.png`); Dodge Brawl stacks clock, objective, score, banner and taunt in one pile (`flow2/land-sky-2.png`).
- **Fix:** one HUD layout contract: a top-centre column (clock → objective → game widget) built with flex, a reserved right column for ✕/🔊, game widgets mount into a slot instead of fixed pixel offsets, and the taunt bubble moves below the slot. Hide the default clock in games that draw their own timer. Effort **M**, risk low.

### M6. Rotating the phone mid-match breaks the framing
- **Where:** the portrait/landscape zoom is chosen once at match start (`src/game/match.ts:156-158`); `IsoCamera.onResize` re-frames with the old zoom (`src/core/camera.ts:185-196`).
- **Repro:** start Ice Hockey in landscape, rotate to portrait (or the reverse). Same for Race Kart.
- **Observed (verified):** landscape→portrait: the left and right goalkeepers are cut off by the screen edges (`flow2/rot-frost-1-4-to-portrait.png` vs the correct `sweep/frost-1-b.png`). Portrait→landscape: the rink shrinks to about a third of the width (`flow2/rot-frost-1-2-to-landscape.png` vs `rot-frost-1-3-landscape-start.png`).
- **Fix:** store the zoom as a function `(portrait) => number` and re-evaluate it in `onResize`. Effort **S**, risk low.

### M7. Losing the connection mid-match leaves a zombie match, and the queue then hangs
- **Where:** `src/ui/online.ts:305-308` shows the online home on disconnect but never calls `hooks.stopMatch`. Likely cause of the stuck queue (from code, not traced): the `queue:join` sent while offline is buffered and flushed on reconnect before the new `hello` is acknowledged (`src/net/client.ts:93-94`), so the server's `guard` drops it (`server/src/index.ts`).
- **Repro:** in an online match, drop the connection. Then press QUICK PLAY, restore the connection.
- **Observed (verified, `agent6/flow3b.log`):** the menu appears with "Disconnected from server." but the match keeps rendering underneath (HUD still mounted, FPS badge 7 instead of ~60, clock frozen at 1:41) — battery drain, and "Signed in as …" still shown. QUICK PLAY shows "Waiting for players…" and stays there after the network returns (no bot fill, no error).
- **Fix:** on disconnect call `stopMatch()`, reset `inMatch`, show a "reconnecting…" state, disable the lobby buttons until `hello` completes, and re-send the queue request after it. Effort **S–M**, risk low.

### M8. Party invite flow: three defects
1. **No feedback after INVITE FRIENDS when the share sheet is unavailable.** The "📋 Invite link copied" notice is inserted into the hidden title screen (`online.ts:351`, `:430-441`). Verified: notice in DOM, not visible on the party screen. Fix: render it on the current screen. **S**.
2. **`?server=` is dropped from invite links.** `offerInviteJoin()` strips the query (`online.ts:369`) before `resolveServerUrl()` ever reads it (`client.ts:24-29`). Verified: after opening `?room=CODE&server=…`, `localStorage['ba-server']` is `null`. On GitHub Pages without a baked `VITE_SERVER_URL` the invited friend gets a "Server URL for online play" prompt. Fix: call `resolveServerUrl()` first. **S**.
3. **Non-Latin names are erased.** `server/src/accounts.ts:55-58` strips everything outside `[A-Za-z0-9_\- ]`. Verified: name "محمد" → "Signed in as Basher3686". There is also no way to change your name later (`online.ts:391`). Fix: `/[^\p{L}\p{N}_\- ]/gu` + a rename button; note names are inserted with `innerHTML` at `online.ts:274,470,522`, so switch those to `textContent` at the same time. **S**, risk low.

### M9. Developer tools are visible to players
- **FPS badge** always on, top-left, over the first player card, turns red at low fps (`src/main.ts:20`, `src/ui/fps.ts`). Visible in every screenshot.
- **⚙️ TUNING** on the title screen (`src/ui/screens.ts:70,124-136`): any player can set bot skill to 50 % and hazards to 0 %, which also applies to the Daily Challenge (`agent6/flow2/tuning-drawer.png`).
- **Fix:** show both only with `?debug=1` (or `import.meta.env.DEV`). Effort **S**, risk none.

### M10. Status effects are invisible on the 3D heroes (code)
- **Where:** `src/game/player.ts:659-673` tints `pieceMats` and `THREE.Sprite` only. All 8 heroes now use GLB models (`char3d.ts:12`), for which `pieceMats` is empty and `sprite` is a `Group`.
- **Effect:** frozen (blue), zapped (black), hit flash (red), shielded and invulnerable (55 % opacity) no longer show at all. Players cannot tell why they cannot move or why a rival cannot be hit.
- **Fix:** per-instance material clones (or an emissive/colour uniform per model) driven by the same tint; add a shield bubble mesh and a blink for invulnerability. Effort **M**, risk low. Needs a visual check on a real device.

### M11. Portrait framing cuts players off and wastes the bottom of the screen
- **Observed (verified):** in square arenas a player pushed to the near-left/right wall is half off-screen (`sweep/classic-4-b.png`, `frost-3-b.png`, `inferno-3-c.png`, `inferno-4-b.png`). The bottom 25–30 % of the screen is empty, pure black in Mech and Classic (`sweep/mech-2-a.png`, `classic-2-b.png`).
- **Where:** `src/core/camera.ts:44-48` (`portrait = max(1, 0.6/aspect)`).
- **Fix:** compute the camera distance from the projected near corners, and shift the look-at down so the arena sits lower with the thumbs below it. Effort **S–M**, risk low. Shared with the graphics agent.

---

## MINOR

| # | Bug | Where | Status | Fix (effort) |
|---|---|---|---|---|
| m1 | A 404 on every match start for `maps/<gameId>-bg.webp` (25 of 33 games; only frost-4, inferno-4, dune-4 exist). Console error + wasted round trip before the real background loads. A late-arriving background from a match you just quit is applied to the next match's scene (shared scene, no token check). | `world.ts:126-140` | 404 verified; race is code | Static list of game ids that have art; ignore callbacks from an old world (S) |
| m2 | Hero select has no BACK button; you cannot return to the title. Each finished match leaves one history entry (history length 3→7 after 4 rematches), so the phone BACK button appears dead on menus. | `screens.ts:82-93`, `main.ts:31-36` | verified | Add BACK; `history.back()` when a match finishes normally (S) |
| m3 | KO taunt + slow-motion fire for **every life lost by anyone**, including rivals who fell by themselves and **your own teammate** (Dodge Brawl: Zap gloats "Too slow, big guy!" at his partner). Always the same single line per hero. An idle player "gloats". | `match.ts:226-236`, `taunt.ts:15-25`, `data/taunts.ts` | verified (`sweep/sky-2-b.png`) | Only taunt on eliminations you caused or suffered, skip teammates, 3 lines per hero, 8 s cooldown (S) |
| m4 | Games have no cleanup hook. Watermelon Bomb leaves a `document` pointer listener alive after ✕ quit (stale `pass()` on later taps). Real-time `setTimeout`s (round restart 1.4 s in Musical Chairs restarts the desert music over the menu; 900 ms finish timers in 6 games) are never cancelled. | `context.ts:64-73`, `hotpotato.ts:285`, `musicalchairs.ts:461-465`, `match.ts:268-284` | code | Add `dispose()` to `GameModule`, call it from `Match.stop()` and `finish()`; replace timeouts with game-time counters (M) |
| m5 | Results title says "FULL TIME!" when your team lost (you are 3rd, not last). Ties are always resolved in the player's favour (stable sort, you are index 0). Co-op raft shows a 1–4 ranking of "Wiped out". | `screens.ts:346-350`, `freeroam.ts:143-145` | verified in sweep | Team-aware title; shared places on ties (S) |
| m6 | Leaderboard lists accounts with 0 wins and gives them medals; it is labelled "series wins" but counts single games; wins against bots count, and four games are idle-winnable. | `accounts.ts:92-105,112`, `rooms.ts:380-381`, `online.ts:121` | verified (`flow3.log`) | Count series, require ≥1 win, require ≥2 humans (S) |
| m7 | Daily: day changes at 00:00 UTC (03:00 in Kuwait). The date hash is weak: the same game on consecutive days (29 & 30 Dec 2026 = Robot Rumble; 29 & 30 Jan 2027 = Laser Dodge). The DONE card is still a button. | `daily.ts:19-21,35-39` | verified by computing the hash | Local-day key, better mix, no repeat of yesterday (S) |
| m8 | Text errors: Sprint says "200 m" on the card, the track and the HUD, results say "wins the 100 m dash". Night Heist card says 5 s, in-game says 6 s. Title says "tap right for ⚡" but only the bottom-right corner works. Dodge Brawl teams are LEFT/RIGHT, Foot Brawl BLUE/RED. Great Escape card says "survive the guard" while you may be the guard. Online clock shows "2:00" until the first server state. | `maps.ts:146-147,171`, `sprint.ts:789`, `maze.ts:118`, `screens.ts:65` | verified | Copy pass (S) |
| m9 | Landscape: the JUMP button is 18 px under the ✕, and ✕ quits instantly with no confirmation (in online it leaves the series). | `dodge.ts:99`, `main.ts:91-94` | verified (button boxes in `flow2b.log`) | Move ✕ to top-left or require a second tap (S) |
| m10 | QUALITY choice is not saved (always "High" after reload). Space pressed in a menu queues an ability that fires on the first frame of the next match. | `screens.ts:149-150`, `input.ts:75` | verified / code | Persist; gate keys on `enabled` (S) |
| m11 | Service worker: network-first, so no stale build while online (good). But the cache name never changes and old hashed bundles are never pruned (+1.1 MB per deploy); any failed request falls back to `index.html`, including images and JSON; a first visit through an invite link is cached under the `?room=` URL so a later offline start finds nothing; nothing is pre-cached; no fetch timeout on bad connections. | `public/sw.js:4,29` | code | Version the cache with the build hash, navigation-only fallback with `ignoreSearch`, precache the shell (S–M) |
| m12 | Server: a player in a series countdown can join the queue or create a room (`s.match` is null between games) and end up in two series. FFA series ties go to the lowest seat. Bots lose their "(bot)" tag in the series score. | `rooms.ts:97,140,158,397-401`, `online.ts:470` | code | Check `s.series` too (S) |
| m13 | No `visibilitychange` handling anywhere: music keeps playing in a background tab; an online player who switches app stands still while the match continues. | grep: none in `src/` | code | Pause music, show "paused/away" (S) |
| m14 | Several smoothings are per-frame instead of per-second (hero turn `*0.25`, camera shake `*0.9`, sand drift), so 120 Hz phones behave differently from 60 Hz. | `player.ts:412`, `camera.ts:216`, `physics.ts:55-56` | code | Use `1 - exp(-k*dt)` (S) |
| m15 | Visual glitches seen in frames: laser beams drawn far outside the arena into the void (`sweep/sheet3.png`, Robot Rumble / Conveyor Chaos); a huge dark cone tree in the foreground in Rolling Logs and Watermelon Bomb; Sky arenas washed out to white (Dodge Brawl, Wind Gauntlet); a large black block on the Croc River horizon (`sweep/sky-1-b.png`); the "200 M" track decal is mirrored (`flow2/rot-pirate-4-2-to-landscape.png`); party cards use the old 2D cartoon art (`flow3/party-2v2.png`). | various | verified in frames | With the graphics agent (S each) |

---

## Chaos events and KO slow-motion (brief item 4)

Read in code (`src/game/chaos.ts`, `src/game/taunt.ts`, `src/core/engine.ts:81-103`, `src/game/match.ts:226-236`); the KO slow-mo and taunts were also seen firing in the sweep.

1. **Slow-mo is one shared slot.** `slowmo()` overwrites the scale and keeps the longer timer. A KO during the 4.5 s chaos SLOW-MO changes the rest of it from 0.5x to 0.45x (harmless); but the timers are real-time while `hitstop` zeroes game time, so a burst of KOs produces stop → crawl → stop.
2. **It fires far too often.** Every life lost by any player = 0.07–0.12 s freeze + 0.5–0.7 s at 0.4–0.45x. In Sinking Ship there are ~11 life losses in the first 5 game seconds, so the opening is almost entirely in slow motion; in 3-lives games a full match can contain up to 12. On a phone this reads as lag. Proposal: slow-mo only for eliminations and for the local player's own life loss, with a 3 s cooldown.
3. **GIANT MODE** scales the model 1.35x and the player-vs-player radius, but not the wall clamp (`physics.ts:107-113`), tile footprint or ring-out test — giants visibly clip walls and stand on a tile they cover twice over. Cosmetic.
4. **SPEED RUSH** is x2 top speed for 7 s (`physics.ts:38`). On ice (Slip & Slide) and on the shrinking ring it mostly throws everyone, bots included, out of the arena; bots do not adapt their steering. Proposal: x1.5 in `icepush`/`pushout`, or exclude the event there.
5. **SLOW-MO chaos** halves game time for 4.5 real seconds but the match clock, music and input sampling are not signalled — the HUD clock simply runs slow. Add a screen tint or clock colour so it reads as an event, not a stall.
6. Chaos banners (1.8 s) share the single banner element with game banners, so "YOU FELL!" can be replaced instantly by "🦣 GIANT MODE!".

---

## Leftover junk and weight

| Item | Shipped to players? | Size | Note |
|---|---|---|---|
| `shoot.html`, `src/shoot.ts` (portrait render tool) | No (not in `dist/`) | — | Move to `scripts/` |
| `src/assets/loader.ts`, `src/assets/character-models.ts`, `src/game/backdrop.ts`, `src/game/skydome.ts` | No (imported by nothing) | 384 lines | Delete; they reference files that do not exist (`voices/zip-in-*.wav`) |
| `src/game/games/race.ts` | Yes, in the bundle | 178 lines | No game uses the `race` mechanic |
| `dist/assets/index-*.js.map` | **Yes** | 3.9 MB | Full source published; set `sourcemap: false` or `'hidden'` |
| `public/audio/voices/*.wav` (48 files) | **Yes** | 13 MB | Uncompressed WAV up to 962 KB per bark; Opus/MP3 would be ~1.5 MB total |
| `public/chars/anim/*.png` | **Yes** | 7.2 MB | 2D fallback sheets; never loaded now that all 8 heroes have GLBs |
| `assets-staging/` | No, but in git | 36 MB | Bloats the clone (`.git` is 83 MB) |
| `dist/` total | | 37 MB | JS is one 1.09 MB chunk |
| `as any` casts | | 76 | Mostly `(p as any)._res` / `_outAt` — add the fields to `Player` |
| TODO / FIXME | | 0 | |
| Absolute paths | `index.html` and `styles.css` use `/fonts/…` | | Vite rewrites them to relative in `dist/` (checked), so the Pages sub-path is safe |
| localStorage keys | `bash-arena-tuning`, `ba-daily`, `muteMusic`, `muteAll`, `ba-token`, `ba-name`, `ba-server` | | Only the first two are guarded — see B2 |

---

## Per-game smoke table (offline, portrait 390x780, NORMAL, player idle)

Columns: started = HUD and clock appeared; errors = uncaught page errors; 404 = the background probe (m1); idle result = final place of a player who never touches the screen and roughly when the match ended (game seconds, ±5 s, includes the 6 s victory parade).

| # | Game | Started | Errors | 404 | Idle result | Visual / other issue seen |
|---|---|---|---|---|---|---|
| 1 | frost-1 Ice Hockey Brawl | yes | 0 | yes | 3rd, ~75 s | Framing breaks on rotation (M6) |
| 2 | frost-2 Slip & Slide | yes | 0 | yes | 4th, ~60 s | — |
| 3 | frost-3 Snowball Smash | yes | 0 | yes | 4th, 110 s | Player half off-screen at left wall (M11) |
| 4 | frost-4 Avalanche Run | yes | 0 | no | 3rd, 65 s | Nobody reaches the summit (M1) |
| 5 | inferno-1 Lava Hockey | yes | 0 | yes | 3rd, ~70 s | Same as #1 |
| 6 | inferno-2 Floor Is Lava | yes | 0 | yes | 4th, **5.5–8 s** | Whole match under 6 s (M1) |
| 7 | inferno-3 Blast Zone | yes | 0 | yes | **1st (idle win)** | Player cut at left edge |
| 8 | inferno-4 Volcano Rush | yes | 0 | no | 4th, 65 s | Player ring cut at bottom-left |
| 9 | dune-1 Race Kart | yes | 0 | yes | 4th, 65 s | SPEED uses your item (M4) |
| 10 | dune-2 Musical Chairs | yes | 0 | yes | 4th, ~25 s | Notes over objective (M5) |
| 11 | dune-3 The Great Escape | yes | 0 | yes | lose as guard, 65 s | Card text vs role (m8) |
| 12 | dune-4 Night Heist | yes | 0 | no | **1st (idle win), 9.5 s** | **Black screen in portrait (M2)**; label over objective |
| 13 | wild-1 River Rush | yes | 0 | yes | 4th, 65 s | Minimap covers clock + objective (M5); SPEED uses item (M4) |
| 14 | wild-2 Rolling Logs | yes | 0 | yes | 4th, ~40 s | Big cone tree in foreground |
| 15 | wild-3 Watermelon Bomb | yes | 0 | yes | 4th, ~30 s | Taunt covers countdown; cone tree |
| 16 | wild-4 Foot Brawl | yes | 0 | no | lose 0–2, 70 s | RED score under ✕; title "FULL TIME!" on a loss |
| 17 | sky-1 Croc River Raft | yes | 0 | no | lose, 55 s | Minimap covers clock; black block on horizon |
| 18 | sky-2 Dodge Brawl | yes | 0 | yes | lose on lives, 85 s | Score over objective; gloat at teammate; washed out |
| 19 | sky-3 Wind Gauntlet | yes | 0 | yes | 4th, 75 s | Washed-out white arena |
| 20 | sky-4 Roller Rush Duo | yes | 0 | no | lose, 50 s | Progress bar covers clock + objective |
| 21 | mech-1 Gear Bash | yes | 0 | yes | 4th, 55 s | Black void under arena |
| 22 | mech-2 Laser Dodge | yes | 0 | yes | **1st (idle win), ~10 s** (both runs that were played to the end) | Bots die in seconds (M1); black void |
| 23 | mech-3 Robot Rumble | yes | 0 | yes | 4th, 65 s | Laser drawn outside the arena |
| 24 | mech-4 Conveyor Chaos | yes | 0 | yes | 4th, 50 s | Laser drawn outside the arena |
| 25 | pirate-1 Cannon Blast | yes | 0 | yes | **1st (idle win)** | — |
| 26 | pirate-2 Sinking Ship | yes | 0 | yes | 3rd, **5–6 s** | Everyone loses a life in the first second (M1) |
| 27 | pirate-3 Treasure Scramble | yes | 0 | yes | 4th, 65 s | — |
| 28 | pirate-4 Olympic Sprint | yes | 0 | no | 4th, 80 s | Timer over clock, DASH/PUNCH overlap, 200 m vs 100 m |
| 29 | classic-1 Ring Rumble | yes | 0 | yes | 4th, 65 s | Black void under arena |
| 30 | classic-2 Gem Grab | yes | 0 | yes | 4th, 70 s | Black void under arena |
| 31 | classic-3 Paint Panic | yes | 0 | yes | 4th, 70 s | — |
| 32 | classic-4 Crate Brawl | yes | 0 | yes | 2nd, 100 s | Player half off-screen at left wall |
| 33 | classic-5 Mallet Mash | yes | 0 | yes | 4th, 65 s | — |

In all 33: the FPS badge overlaps the first player card (M9); no buttons were off-screen; nothing but the hidden `#taunt` node was left in the DOM after results.

---

## Not verified / limits
- No real phone, no real GPU: the leak is proven by object counts; the "crash after about 8–12 matches" is an estimate. Colours and brightness come from a software renderer (Night Heist was cross-checked against its own landscape frame, so that finding does not depend on the renderer).
- Audio cannot be heard here: music-related notes (m4, m13) are from code.
- M4 for kart/boat and M10 are from code; the M4 mechanism itself was reproduced on the TORCH button.
- GitHub Pages was not reachable: the "no server configured" leaderboard text and the server-URL prompt are from code.
- Idle results are one run per game; they are random, so treat "idle win" as "happens", not "always".

---

## Summary

**Top 8 proposals**
1. Fix the BACK soft-lock on Play Online / Leaderboard (B1, S).
2. Guard every `localStorage` call so blocked storage cannot stop the boot (B2, S).
3. Dispose GPU resources between matches and pool spark particles; add a context-lost handler (B3, M).
4. Tune the four sub-10-second games and the four idle-winnable ones; keep the idle sweep as a permanent regression test (M1, M).
5. Fix Night Heist's portrait black screen (fog range) and re-frame on rotation (M2, M6, S).
6. Fix input: stuck/Caps-Lock keys and the corner-tap that fires abilities through buttons, which wastes kart/boat items (M3, M4, S).
7. One HUD layout contract so clocks, objectives, minimaps, scores and taunts stop overlapping; hide the FPS badge and TUNING from players (M5, M9, M).
8. Harden online: clean up on disconnect, re-queue after reconnect, keep `?server=` in invites, allow non-Latin names, show the "link copied" notice (M7, M8, S–M).

**What Agent 6 should own in the upgrade rounds**
- The regression harness (`tools/agent6/`): the 12-minute 33-game sweep, the GL leak counters, and the flow scripts, re-run after every other agent's change, with pass criteria (0 page errors, leak counters flat, no idle wins, no match under 25 s, no overlapping HUD boxes).
- The fixes that are pure bug work and touch no game rules: B1, B2, B3, M3, M4, M6, M7, M8, m1, m2, m4, m10, m11, and removing the dead files.
- Final sign-off screenshots (portrait and landscape) for every game before a build is published.
