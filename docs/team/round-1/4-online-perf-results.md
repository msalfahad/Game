# Agent 4 — Online, netcode and performance: round 1 results

Branch `team/agent4`, based on `b4e5f5a`. Everything below was measured by running, on my own server (port 3014) with headless socket.io clients, or in one headless Chromium emulating a 390x780 phone (device pixel ratio 3, service workers blocked).

"Before" means the `b4e5f5a` build, re-measured in this round with the same scripts unless a line says it comes from the study report.

Limits that apply to every number here:

- Headless Chromium renders in software at 2–8 FPS. I report object counts, render-target sizes and bytes on the wire, not real frame times. No real phone was used.
- All network tests ran on localhost, so there was no real latency.
- GPU memory is reported as counts of live WebGL objects, not megabytes.

Scripts and raw output are in `/tmp/claude-0/s/691903547355/scratchpad/agent4/r1/` (not committed).

## Summary

| Goal | Before | After |
|---|---|---|
| Malformed packets | 2 packets killed the process; 1 wiped a match in 2.5 s | 38 of 38 abuse cases harmless |
| A crashing game loop | Killed every room | Ends that game only; the room moves on after 4.4 s; other rooms keep 30 snapshots/s |
| Ability press with two inputs in one tick | Fired 1 of 6 | Fired 6 of 6 |
| Player goes silent while running | Ran off the ring at 2.2 s, out at 8.5 s | Stops after 3.6 units, keeps all 3 lives |
| Keyboard diagonal speed | 12.50 u/s (cardinal 8.84) | 8.82 u/s (cardinal 8.82) |
| Winner of an exact tie | Seat 0 in 100% of 2,000 finishes | Each seat 23–27% |
| WebGL buffers over 8 matches | 343 → 3,574, never freed | 313 → 1,553 in play, 119 once back in the menu |
| Shadow maps held after 8 matches | 8 (2048² each) | 0 |
| Scene resolution on Low (DPR-3 phone) | 780x1560 | 390x780 |
| Download before the title screen is usable | 7,155 KB | 1,162 KB |
| Repeat visit, title screen | 23 revalidation requests | 0 KB, served from cache |

## 1. Server hardening

### What changed

- `server/src/index.ts`: every socket handler goes through one wrapper that checks the rate limit, checks sign-in, and catches exceptions. A repeated `hello` on a signed-in socket returns the same account and no longer replaces the session. Packets over 16 KB are refused. `uncaughtException` and `unhandledRejection` are logged instead of ending the process. Accounts are flushed on `SIGTERM` and `SIGINT`.
- `server/src/guard.ts` (new): input sanitiser, room-code and text sanitisers, token bucket, guarded tick, tie-break helpers.
- `server/src/rooms.ts`: input is sanitised before any sim sees it. A client can no longer sit in two series. `series:leave` during a game now hands the hero to the bot and stops the state stream. A watchdog ends a game whose sim has not produced a snapshot for 3 s or has overrun its duration by 20 s.
- `server/src/accounts.ts`: token and name are type-checked; saves are asynchronous and atomic (temp file, then rename); accounts that never finished a game stay in memory only and are pruned after a week.

Rate limits per socket (burst, then refill per second): input 90 / 60, lobby actions 20 / 4, room-code joins 8 / 0.5, reactions 6 / 2, hello 4 / 0.2. Over-limit packets are dropped. A socket that exceeds a further allowance of 2,000 dropped packets (refilled at 50/s) is closed.

### Abuse packets

Script `abuse.mjs`. A "victim" client plays a normal Ring Rumble in its own room for the whole run. After each case the script checks that `/healthz` answers, that the victim still receives about 30 snapshots per second, and that no snapshot contains a non-finite number.

Before, three cases from the study were re-run on the `b4e5f5a` server:

| Packet | Outcome before |
|---|---|
| `room:join` with the number `12345` | Process exited (`toUpperCase is not a function`) |
| `input` with `null` during a match | Process exited (`reading 'seq'`) |
| `input` `{ax:"abc"}` in a 2-human Ring Rumble | Match ended at 2.50 s with all four players out |

After, all 38 cases pass. Result line: `RESULT: 38/38 packets harmless`; the victim finished the run on tick 2,195 with lives 3/3/3/3 and no bad numbers.

| Group | Cases | Outcome after |
|---|---|---|
| Lobby packets with wrong types (number, null, object, array, 10,000-character string, non-function ack) for `room:join`, `room:create`, `hero`, `room:mode`, `room:game`, `reaction`, `rematch:vote`, `series:leave`, `room:start`, repeated `hello`, unknown events, binary payloads | 14 | Server alive, victim at 30–31 snapshots/s |
| Every event from a socket that never said `hello` | 1 | Ignored; socket stays connected |
| `input` payloads in a match: `null`, undefined, number, string, array, string or object axes, `1e308`, `null` axes, bad `seq`, bad `pos`, non-boolean flags, 200 extra keys, `__proto__` | 14 | Attacker's own match keeps ticking with lives 3/3/3/3 and no bad numbers |
| Second `hello` while seated in a match | 1 | Same account returned; match keeps streaming |
| `series:leave` during a game | 1 | 0 snapshots sent to that socket afterwards |
| 2-human Ring Rumble, griefer sends `{ax:"abc"}` 20 times | 1 | Match still running 6 s later, lives 3/3/3/3 |
| `queue:join` during an intermission (was: two series at once) | 1 | One `match:start`, tick never goes backwards |
| 5,000 inputs in one burst | 1 | Flooding socket closed; victim unaffected |
| 20,000 `room:join` guesses in one burst | 1 | 8 answered, socket closed |
| 300 `hello` packets on one socket | 1 | 1 account created |
| One 200 KB packet | 1 | Sender disconnected |
| 40 sockets dropped mid-handshake | 1 | No effect |

### One room's crash cannot reach other rooms

Clients cannot make a sim throw any more, so these tests corrupt a sim's state from inside the process.

`isolate.mjs`, sims run directly: three sims were corrupted so their next tick throws, beside four healthy ones.

- No exception reached the process.
- All three broken sims stopped ticking.
- The four healthy sims produced 59–60 snapshots each in the next 2.0 s.

`lobbycrash.mjs`, through the real lobby: two rooms were playing; in one, `players` was set to `null`, so both the tick and the sim's own finish routine throw.

- The broken room received `match:end` and the next game's announcement 4.4 s later, with no win credited.
- The other room received 180 snapshots in the same 6 s (30.0/s).
- Three log lines were written; nothing was uncaught.

### Regression check

`exp3_full.mjs` ran all 21 online games to the end twice (42 matches, idle human and circling human). All 42 finished and the server log has no guard or watchdog lines. Sinking Ship and Laser Dodge still end early (3.6 s and 8–9 s); that is the balance agent's item, not changed here.

## 2. Input fairness

| Problem | Test | Before | After |
|---|---|---|---|
| Ability press lost when two inputs share a tick | `ult:true` then a plain input, 6 matches | Fired 1 of 6 | Fired 6 of 6 |
| Hero keeps running after its player goes silent | One "run right" input, then nothing | x = 17.4 at 1 s, fell at 2.16 s and 5.49 s, out at 8.45 s | x = 14.0 at 1 s, stopped at 14.18, 3 lives at 5 s |
| Keyboard diagonal faster than a stick | Peak speed in Paint Panic | (1,0) 8.84, stick diagonal 8.84, (1,1) 12.50 u/s | 8.82, 8.82, 8.82 u/s |
| Ties go to the lowest seat | 2,000 untouched finishes per sim | Seat 0 first in 100% (Ring Rumble, Ice Hockey, Gem Grab); Blue wins 100% of level 2v2 | Seats 25/26/25/25%, 25/25/25/25%, 26/25/24/25%; Blue/Red 52/48% and 50/50% |

How each was done:

- **Latching.** Jump and ability flags are OR-ed until the tick consumes them (2 lines in each sim's `applyInput`).
- **Stale input.** The lobby remembers each socket's last input. After 400 ms of silence it sends the sim the same input with zero axes. Clients send at 30 Hz, so this never triggers in normal play.
- **Diagonals.** The server clamps the axis vector to length 1. The online client sends and predicts with the same clamped vector (`src/net/interp.ts` `unitAxes`). In a browser, holding two arrow keys sent a vector of length 1.000; the server's peak speed was 8.57 u/s and the predicted hero stayed within 0.9 units of the server's position.
- **Ties.** Each sim draws a random order once per match and uses it only when two players are exactly level. A level 2v2 is a coin flip. The series standings sent to the client are sorted by wins with the same random tie-break.

Also fixed in `src/net`: the local jump was cleared by the network send before prediction read it, so at 30 FPS or below your own jump was not drawn. Prediction now consumes its own copy of the press. Read in code and built; not measured.

## 3. GPU leak

### What changed

- `src/core/gpu.ts` (new): `disposeTree()` frees geometries, materials and their textures, skeleton bone textures, shadow maps and instanced buffers. `keepAlive()` tags shared assets so they are skipped.
- `Engine.clearScene()` disposes the whole arena, the background image, and every object that was removed from the scene during the match (particles, projectiles, pickups, broken tiles). The engine records those removals itself, so no game module had to change.
- Six seconds after the engine stops in the menus, the last arena's GPU memory is released as well.
- The cached hero models are tagged `keepAlive` in `char3d.ts`, so they are not uploaded again each match.

### Eight consecutive matches

Script `leak.mjs`: Gem Grab x4, Snowball Smash x2, Sinking Ship x2, quitting to the menu between matches. Counts are live WebGL objects in the page, sampled 11 s into each match.

| Match | Buffers before | Buffers after | Textures before | Textures after | Framebuffers before | Framebuffers after |
|---|---|---|---|---|---|---|
| 1 Gem Grab | 343 | 313 | 49 | 37 | 14 | 14 |
| 2 Gem Grab | 618 | 371 | 58 | 44 | 15 | 14 |
| 3 Gem Grab | 856 | 494 | 68 | 45 | 16 | 14 |
| 4 Gem Grab | 1,082 | 366 | 76 | 52 | 17 | 14 |
| 5 Snowball Smash | 1,255 | 420 | 85 | 54 | 18 | 14 |
| 6 Snowball Smash | 1,474 | 348 | 95 | 54 | 19 | 14 |
| 7 Sinking Ship | 2,460 | 1,793 | 102 | 52 | 20 | 14 |
| 8 Sinking Ship | 3,574 | 1,553 | 109 | 52 | 21 | 14 |
| Just after quitting | 3,646 | 1,557 | 109 | 52 | 21 | 14 |
| 8 s later, in the menu | 3,646 | 119 | 109 | 45 | 21 | 13 |

Reading the table:

- Before, every match added to the total and nothing was ever freed. Each match kept one 2048² shadow map (8 allocated, 8 held).
- After, each match starts from the same base. Gem Grab stays between 313 and 494 buffers across four matches. Sinking Ship is high while it is being played because its 121 tiles each have their own geometry; that is a draw-call item (E6 in the study), not a leak, and it is freed afterwards.
- Textures rise from 37 to about 52 and then stop. The rise is the hero models: rivals are random, so more of the eight models get loaded and kept over the first few matches.
- Over the run the engine freed 1,346 geometries, 1,227 materials, 27 textures, 8 shadow maps and 32 skeletons.

The same holds online. A best-of-5 in the browser (`online.mjs`) showed 1,521 / 1,585 / 1,585 / 1,521 / 1,449 buffers in the five games and 31 buffers 8 s after the series, with no page errors.

### Is disposing safe?

The risk named in the study was that freeing a shared asset would turn heroes black. `release.mjs` frees the whole arena in the middle of a Ring Rumble:

- Buffers went from 260 to 35 and textures from 35 to 27 at once.
- 2.5 s later textures were back at 35 and the picture was the same (mean brightness 51.4 before, 51.6 after; screenshots `release-before.png`, `release-after.png`).
- The only large texture uploaded again was the 2048² shadow map. No 1024² hero texture was re-uploaded, so the `keepAlive` tag works.

Seven full offline matches of different mechanics (Gem Grab, Ice Hockey, Sinking Ship, Foot Brawl, Floor Is Lava, Roller Rush, Ring Rumble) ran to the results screen with no page errors.

## 4. Quality tiers

### What changed

- The post-processing targets were pinned at 2x resolution whatever the tier. They now match the canvas.
- Low is cheap: 1x resolution, no bloom, 1024² shadow map. Medium uses 1.25x on phones, bloom from a half-size source, 1024² shadows on phones. High and Ultra keep their look at the resolution the tier table always intended.
- The disabled ambient-occlusion pass and its three render targets are removed (24 KB less JavaScript). Canvas MSAA is off, because the last step is always a full-screen pass.
- The tier is saved. On a first visit, desktops and strong phones (8 or more cores and 6 GB or more) start on High; other phones start on Medium.
- `FAMILY_GRADE` values are untouched.

### Resolution per tier

Phone profile, 390x780 CSS pixels, device pixel ratio 3, Blast Zone (`tiers.mjs`).

| Tier | Pixel ratio | Canvas | Scene render target | Pixels shaded | Bloom source | Shadow map |
|---|---|---|---|---|---|---|
| Low, before (study) | 1.0 | 390x780 | 780x1560 | 1.22 MP | 195x390 | 2048² |
| High, before (study) | 1.4 | 546x1092 | 780x1560 | 1.22 MP | 195x390 | 2048² |
| Low | 1.0 | 390x780 | 390x780 | 0.30 MP | none | 1024² |
| Medium | 1.25 | 487x975 | 487x975 | 0.47 MP | 98x195 | 1024² |
| High | 1.4 | 546x1092 | 546x1092 | 0.60 MP | 195x390 | 2048² |
| Ultra | 1.75 | 682x1365 | 682x1365 | 0.93 MP | 195x390 | 2048² |

Low now shades a quarter of the pixels it did, and High half. The headless FPS meter read 8 / 7 / 6 / 5 for Low / Medium / High / Ultra in the same game. That is software rendering, so it shows the order, not real phone numbers. All four tiers were checked by eye (`tiers-sheet.png`).

### Automatic downgrade

While a match runs the engine measures real frame times. If the rate stays under 45 FPS for four one-second windows in a row, it drops one tier. Rules:

- It never raises the tier. Picking a tier in the menu re-arms it.
- The first 2.5 s of a match, hidden tabs and gaps over 1 s are ignored.
- If a drop did not make frames at least 5% faster and the device still runs at 25 FPS or more, it stops lowering. That covers a 30 FPS battery-saver cap.
- A tier reached this way is remembered for 3 days.
- It is off under browser automation, so other agents' headless tests keep the tier they select. `?autoq=1` forces it on.

Synthetic frame times (`govsim.mjs`):

| Device model | Result |
|---|---|
| Steady 60 FPS, or steady 50 FPS | No change |
| High 38, Medium 47, Low 60 FPS | High → Medium at 6.6 s, then stays |
| High 22, Medium 29, Low 44 FPS | High → Medium at 6.5 s, → Low at 12.0 s |
| 30 FPS cap at every tier | High → Medium at 6.5 s, then stops lowering |
| One 2.5 s hitch at 12 FPS | No change |
| 5 s at 20 FPS inside a 60 FPS match | One step down |

Live in the headless browser with `?autoq=1` (`govlive.mjs`), starting on High at about 5 FPS:

- 6.6 s into the match: High → Medium. Pixel ratio 1.4 → 1.25, shadow map 2048 → 1024, and the menu's quality selector changed with it.
- 12.7 s: Medium → Low. Scene target 390x780.
- It stayed on Low through the rest of the match and all of a second match.
- Picking High by hand restored High.

Persistence (`govpersist.mjs`): after an automatic drop to Medium, a reload started on Medium with the selector showing Medium. Picking High by hand cleared the remembered tier, and the next reload started on High.

## 5. Load time

### What changed

- `vite.config.ts`: after the build, a `.br` and a `.gz` copy is written beside each text file (1,052 kB → 237 kB brotli). No new dependencies.
- `server/src/static.ts` (new): serves those copies. Files without one, such as the hero models, are gzipped once and kept in memory (capped at 24 MB). Range requests and images fall through to `express.static`.
- Cache policy: hashed files under `/assets` for one year, immutable; `index.html`, `sw.js` and the manifest always revalidated; other media one day.
- `src/ui/charselect3d.ts`: the hero-select renderer and the eight models are no longer created at boot. They start when the hero screen first opens and load one at a time, selected hero first, only while that screen is showing.
- `src/net/client.ts`: when the server announces the next online game, the four heroes' models are fetched during the 5 s countdown.

### Bytes on the wire

Phone profile, measured with Chrome's network events (`load.mjs`).

| Stage | Before | After |
|---|---|---|
| Before the title screen is usable | 23 requests, 7,155 KB (models 5,155, script 1,062, images 872, fonts 53) | 15 requests, 1,162 KB (images 872, script 233, fonts 53) |
| Hero select opened | 0 KB (models already loaded) | 3,850 KB for 7 models over about 7 s, 2 of them within 1.2 s |
| World select | 1,313 KB | 1,313 KB |
| First match (Gem Grab) | 855 KB | 852 KB |
| Repeat visit, title screen | 23 requests, all answered 304 | 0 KB, served from the HTTP cache |

Headers, checked with `curl`:

| File | Before | After |
|---|---|---|
| Main script, `Accept-Encoding: br` | 1,087,422 bytes, no encoding, `max-age=0` | 238,503 bytes, `br`, `max-age=31536000, immutable` |
| Main script, gzip only | same | 294,338 bytes, `gzip` |
| `/` and `/sw.js` | `max-age=0` | `no-cache`, `br` |
| `models/zip.glb` | 655,844 bytes, `max-age=0` | 565,526 bytes, `gzip`, `max-age=86400` |

Also checked: `If-None-Match` returns 304; a range request on a voice file returns 206; two path-traversal URLs return 404; the decompressed script and model match the files on disk byte for byte (SHA-256).

A player who skips hero select and goes straight online now downloads only the four models of the first game.

## Files touched outside my assignment

| File | Edit |
|---|---|
| `server/src/sim.ts`, `hockeysim.ts`, `freesim.ts` | One import; `start()` uses `guardedInterval`; `applyInput` ORs the `jump` and `ult` flags; `finish()` uses `tieOrder` and `teamWinner`. No constants touched. 35 lines changed across the three files. |
| `src/game/char3d.ts` | `keepAlive(gltf.scene)` on load, and a new `preloadCharModel()` export. 8 lines added. |
| `src/ui/charselect3d.ts` | Renderer and model loading deferred to the first time the screen opens. Same tiles, same look. |

New files: `server/src/guard.ts`, `server/src/static.ts`, `src/core/gpu.ts`, `src/core/quality.ts`.

For Agent 5: in `rooms.ts` my edits are at the top of `joinQueue`, `createRoom` and `joinRoom`, inside `runGame` (the watchdog), the new `abortGame`, the sort in `endSeries`, `detachFromSeries` (`dropPlayer`), and `handleInput`. `index.ts` was restructured: every handler is now registered through `on(event, limit, needAuth, fn)`, so a new spectator event should be added the same way.

## Not done or not verified

- **Real devices.** No phone was used. Frame-rate gains from the tiers and the governor's 45 FPS threshold need a check on a mid-range Android phone.
- **GPU megabytes.** I counted objects, not memory.
- **High looks slightly more aliased than before.** It used to render at 2x and scale down, which smoothed edges by accident at twice the cost. The proper fix is MSAA on the post-processing target for High and Ultra; I left it for the graphics agent because it needs a real-GPU check.
- **Keyboard diagonals offline** are still 41% faster. The fix is in `src/core/input.ts`, which is not my file and would shift the balance agent's numbers.
- **Stale-input bot takeover.** A silent player's hero now stands still; it is not handed to the bot until the socket drops.
- **Hero-select second WebGL context** still stays alive during matches with its own copies of the models it loaded.
- **872 KB of images before the title** (eight hero portraits and the title background) is unchanged. So are the 13 MB of WAV voices.
- **Media cache is one day**, because those file names carry no hash. Art replaced under the same name can take up to a day to reach returning players.
- **Service worker** strategy is unchanged (network-first); it now benefits from the HTTP cache.
- **The local-jump fix** was not measured.
- Left for round 2 as instructed: reconnect to seat, full client prediction, ping display.
