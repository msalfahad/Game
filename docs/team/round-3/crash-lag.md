# Round 3 — crashes, freezes and lag

Branch `team3/crashlag`, based on `000a624`. Everything below was run, on this
branch, with the scripts named next to each result. Numbers that could not be
measured are listed under "Not done / not verified" at the end.

## How it was tested

| Script (all new, `scripts/qa/`) | What it does | Result on the final build |
|---|---|---|
| `monkey.mjs` | Seeded random play of all 33 offline games: keys, touch stick, every on-screen button, ability and jump spam, resize / rotate (down to 120 x 90), tab hide, blur; each session plays one match to the end, quits one in the countdown and one mid-match. Checks page and console errors, unhandled rejections, NaN / Infinity, heroes outside the world, matches that never end, results that never come, HUD or buttons left behind, timers, listeners, render loops and sounds that outlive the match. | 33 sessions (99 matches), seed 1: 30 PASS + 3 re-run PASS (see C8) |
| `flow-edge.mjs` | No WebGL, WebGL1 only, context loss, 0 x 0 and 1 x 1 window, 2560 x 320, 320 x 1800, DPR 3, reduced motion, audio missing / throwing / blocked, hero models blocked, slow 4G, 5 minutes in a background tab, plus four stuck-state repros (S1 to S4). | 54/54 (11 of these failed on `000a624`) |
| `monkey-online.mjs` | Quick play through a whole best-of-5 with bots, rematch, BACK; a two-phone party that leaves in the lobby, the countdown, mid-match and between games; each of the 21 online games with 12 s of random input, then leave. | 50/50 over two runs (the first hit its time limit after 13 of the 21 games; the other 8 were run separately) |
| `server-soak.mjs` | Own server on a free port. Every online game once in parallel party rooms, then 20 rooms (1 to 4 humans each, random drops) playing whole series. | 74/74 |
| `net-lag.mjs` | Real client behind a WebSocket proxy that adds latency and TCP-style loss. | 9/9 (lossy lines are reported, not judged) |
| `profile.mjs` | 10 s CDP CPU + allocation profile per game, mid-match, 390 x 780, 4x CPU throttle, scripted busy thumb. | table below |
| `all.sh quick` (existing suite) | 155 flow checks + asset checks. | ALL PASSED |

## Part A — crashes, freezes, stuck states (worst first)

| # | What the player sees | Repro | Cause | Status |
|---|---|---|---|---|
| C1 | **The match never ends.** On a device where an audio context cannot be made (no Web Audio, blocked audio device, too many contexts) the arena freezes on its last frame; the results screen never comes. Every beep also throws. | `flow-edge.mjs only=E8a,E8b` | `src/core/audio.ts:45-54`: `ctx()` throws; `Match.finish()` (`src/game/match.ts:373`) calls `SFX.playMusic()` after it has already stopped the loop, so the throw strands the match. | Fixed in `bdd5acd` (audio file: tester's area, 12-line fix) |
| C2 | **Next match ends the moment it starts**, with the previous match's heroes in the winners' parade. Knocked out on the last life, quit with X, start another match before the old game's delayed finish fires (0.3 to 0.9 s; the arena build of the next match blocks the page for longer than that on a slow phone). | `flow-edge.mjs only=S3` | `setTimeout(() => this.doFinish(), …)` in `icepush.ts:235`, `breaktiles.ts:302`, `pushout.ts:229`, `hockey.ts:158`, `dodge.ts`, `boat.ts:964`; all matches share one `Match`, so `ctx.finish` (`match.ts:172`) ended whatever match was running. | Fixed in `298d505` |
| C3 | **A dead match keeps reacting to taps.** Every quit of Watermelon Bomb leaves one more `pointerdown` listener on `document`; the old match (heroes, scene, closures) stays alive and handles taps on the menu. | `flow-edge.mjs only=S1` (listeners 0, 1, 2, 3 over three quits); monkey `wild-3` | `src/game/games/hotpotato.ts:302` adds the listener, only `doFinish()` removed it. | Fixed in `298d505` (new `GameModule.dispose()`) |
| C4 | **Match music over the menu.** Quit Musical Chairs in the 1.4 s gap between two rounds: the next round starts on the title screen and switches the music back to the match theme (measured bass note 98 Hz, menu theme is 130.8 Hz). | `flow-edge.mjs only=S2` | `src/game/games/musicalchairs.ts:478-482`, an unguarded `setTimeout`. | Fixed in `298d505` |
| C5 | **Hero stays a flat sprite for the whole session** after one failed model download. | `flow-edge.mjs only=E9` (block `*.glb`, play, unblock, play again) | `src/game/char3d.ts:49` cached failed loads as "no model". | Fixed in `eb5b8b2` |
| C6 | **Blank arena under a live HUD** while the WebGL context is lost (GPU reset, memory pressure). three.js restores it by itself and the match continues, but nothing told the player. | `flow-edge.mjs only=E3` (`renderer.forceContextLoss()`) | No `webglcontextlost` handling anywhere in `src`. | Message added in `2d718a5` (engine: tester's area, 9 lines). Still open: the match keeps simulating while the screen is gone; proposed: pause the match loop between `lost` and `restored` (owner: tester). |
| C7 | **Reload loop without WebGL.** A browser with WebGL off shows "COULD NOT START THE GAME — TAP TO RELOAD"; reloading cannot help. | `flow-edge.mjs only=E1` | `index.html:33`, one generic message. | Fixed in `8976745` (says it is the graphics) |
| C8 | **Knock-out taunt bubble stays over the title** for up to 2.3 s after X. | monkey `mech-2` seed 1 on `000a624` | `src/ui/hud.ts`: `showHud(false)` did not clear `#taunt`. | Fixed in `074dbe2`. The full monkey run still flagged the bubble in 3 sessions because its 150 ms CSS fade runs in real time while the test clock is virtual; with a real half-second wait the same sessions pass. |
| C9 | Unhandled promise rejection when `AudioContext.resume()` rejects. | `flow-edge.mjs only=E8c` | `src/core/audio.ts:53,73` | Fixed in `bdd5acd` |
| C10 | A 0 x 0 window (split-screen drag, hidden frame) keeps drawing into a 0-pixel target: 55 to 101 GL "framebuffer incomplete" warnings, no error, the arena comes back when the window does. | `flow-edge.mjs only=E4` | `src/core/engine.ts` renders whatever the size; the camera divided by `innerHeight`. | Camera aspect can no longer be NaN (`core/viewport.ts`, `074dbe2`). Proposed (owner: tester): skip the render when width or height is 0. |

Looked for and **not found** in any of the 33 offline games (monkey, seed 1, 99
matches) or the online flows: page errors, console errors, NaN or Infinity in a
position or score, a hero outside the world, a match that never ends, a results
screen that never appears, a frozen render loop, an interval or timer that
outlives the match, a sound that never stops, HUD or game buttons left on the
menu (apart from C8). WebGL1-only, DPR 3 (3D resolution capped at 1.25),
reduced motion, 2560 x 320, 320 x 1800, slow 4G and 5 minutes in a background
tab all pass.

### Server

`server-soak.mjs` (before any change, the server code is untouched): 74/74.

- All 21 online games start, run and end by themselves with bots only; the
  shortest took 37 s, none ended instantly, none hit the watchdog.
- 20 parallel rooms, 37 humans, 162 games, 406 s: sim tick mean 0.17 ms, p95
  0.86 ms, max 14.5 ms (budget 33.3 ms); all timers together use 5.7 % of one
  core; event-loop delay p99 9.7 ms, max 24 ms; heap peak 28.5 MB, RSS 118 MB.
- After everyone left: 2 intervals (same as idle), 0 timers, heap 10.6 MB idle
  -> 13.6 MB; server log has no exception, watchdog or guard line.

## Part B — lag

### Frame time per game, before and after

Main-thread CPU per frame under 4x CPU throttling (thread time, so it is what a
phone core 4x slower than this machine would pay), 390 x 780, 10 s mid-match.
The machine was shared (load average 5 to 11 on 4 cores), so each game was
profiled on the old build (`000a624`, served separately) and on the new one
**back to back**; single numbers still move by about +-10 % between runs.
Sorted worst to best on the old build. GC = total ms and number of pauses in
the 10 s; b/a = before / after.

| # | Game | CPU ms/frame before | after | change | frames >50 ms b/a | GC ms (pauses) b/a | alloc KB/frame b/a | layouts/frame b/a | draw calls b/a | triangles | top hot spot before |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | sky-1 CROC RIVER RAFT | 38.6 | 15.7 | -59% | 46/4 | 73 (27) / 66 (31) | 347/79 | 1.01/0.04 | 564/103 | 269k | chaseBehind (core/camera.ts:73) 2.7% |
| 2 | dune-1 RACE KART | 29.8 | 16.4 | -45% | 5/0 | 73 (56) / 55 (43) | 329/84 | 1.04/0.06 | 502/169 | 263k | three.js setProgram 4.1% |
| 3 | wild-1 RIVER RUSH | 29.3 | 14.8 | -49% | 16/3 | 42 (27) / 58 (34) | 245/90 | 1.07/0.07 | 220/79 | 260k | chaseBehind (core/camera.ts:73) 3.3% |
| 4 | frost-4 AVALANCHE RUN | 24.1 | 20.8 | -14% | 2/0 | 48 (30) / 41 (26) | 100/60 | 1.13/0.41 | 60/56 | 251k | edge (game/ambientlife.ts:47) 16.5% |
| 5 | inferno-4 VOLCANO RUSH | 23.8 | 20.8 | -13% | 0/0 | 48 (41) / 44 (27) | 124/90 | 1.12/0.38 | 93/90 | 314k | three.js getParameters 2.5% |
| 6 | wild-3 WATERMELON BOMB | 22.4 | 12.0 | -46% | 9/0 | 84 (33) / 46 (25) | 140/42 | 1.02/0.04 | 206/77 | 258k | edge (game/ambientlife.ts:47) 4.6% |
| 7 | sky-4 ROLLER RUSH DUO | 21.4 | 15.9 | -26% | 3/1 | 53 (24) / 30 (17) | 97/61 | 1.02/0.15 | 140/109 | 275k | chaseBehind (core/camera.ts:73) 3.8% |
| 8 | wild-4 FOOT BRAWL | 21.4 | 13.8 | -36% | 3/1 | 40 (24) / 52 (40) | 86/62 | 1.01/0.06 | 125/123 | 267k | updateUI (game/games/foosball.ts:515) 1.6% |
| 9 | inferno-2 FLOOR IS LAVA | 20.1 | 18.1 | -10% | 1/1 | 66 (53) / 83 (67) | 176/116 | 1/0.02 | 350/342 | 218k | three.js needsUpdate 4.7% |
| 10 | dune-4 NIGHT HEIST | 19.1 | 15.6 | -18% | 2/1 | 57 (38) / 57 (39) | 90/77 | 1.02/0.39 | 86/82 | 373k | three.js getParameters 2.5% |
| 11 | classic-3 PAINT PANIC | 18.9 | 17.0 | -10% | 0/4 | 69 (47) / 38 (30) | 155/70 | 1.01/0.17 | 147/140 | 267k | three.js getParameters 3.2% |
| 12 | dune-3 THE GREAT ESCAPE | 18.9 | 15.2 | -19% | 2/1 | 89 (33) / 70 (39) | 110/85 | 1/0.02 | 161/160 | 153k | three.js setProgram 3% |
| 13 | frost-1 ICE HOCKEY BRAWL | 18.1 | 11.5 | -36% | 0/0 | 65 (61) / 47 (44) | 121/80 | 1.01/0.03 | 96/92 | 258k | edge (game/ambientlife.ts:47) 7% |
| 14 | pirate-4 OLYMPIC SPRINT | 18.0 | 16.9 | -6% | 0/0 | 44 (33) / 50 (30) | 122/88 | 0.95/0.95 | 161/156 | 555k | three.js setProgram 3.2% |
| 15 | inferno-3 BLAST ZONE | 17.0 | 13.0 | -24% | 1/2 | 55 (45) / 45 (39) | 103/66 | 1/0.05 | 60/53 | 259k | three.js getParameters 3.8% |
| 16 | sky-2 DODGE BRAWL | 16.7 | 12.8 | -23% | 2/1 | 61 (33) / 41 (22) | 93/53 | 0.99/0.1 | 75/73 | 243k | updateUI (game/games/dodgeball.ts:534) 1.9% |
| 17 | dune-2 MUSICAL CHAIRS | 15.8 | 14.6 | -7% | 0/0 | 58 (49) / 53 (36) | 97/66 | 0.75/0.05 | 114/115 | 231k | three.js getParameters 3.7% |
| 18 | wild-2 ROLLING LOGS | 15.6 | 12.5 | -20% | 2/2 | 83 (44) / 50 (27) | 107/59 | 1.01/0.02 | 80/70 | 261k | edge (game/ambientlife.ts:47) 5.2% |
| 19 | inferno-1 LAVA HOCKEY | 15.3 | 11.5 | -25% | 0/0 | 92 (58) / 65 (45) | 116/79 | 1/0.04 | 84/80 | 256k | three.js getParameters 5.3% |
| 20 | sky-3 WIND GAUNTLET | 15.2 | 11.3 | -26% | 4/1 | 69 (36) / 33 (23) | 101/65 | 1.01/0.02 | 62/64 | 262k | edge (game/ambientlife.ts:47) 5.3% |
| 21 | pirate-2 SINKING SHIP | 15.0 | 13.7 | -9% | 0/0 | 48 (44) / 45 (41) | 136/84 | 0.47/0.02 | 166/163 | 256k | edge (game/ambientlife.ts:47) 2.6% |
| 22 | frost-3 SNOWBALL SMASH | 15.0 | 11.8 | -21% | 1/1 | 51 (30) / 36 (30) | 105/68 | 1.01/0.04 | 81/77 | 254k | edge (game/ambientlife.ts:47) 6.9% |
| 23 | classic-4 CRATE BRAWL | 14.9 | 11.9 | -20% | 2/1 | 85 (47) / 40 (29) | 136/62 | 1.01/0.04 | 76/68 | 265k | three.js getParameters 4.1% |
| 24 | classic-5 MALLET MASH | 14.7 | 10.6 | -28% | 1/0 | 55 (36) / 45 (31) | 128/59 | 1.02/0.06 | 76/70 | 267k | three.js getParameters 4.2% |
| 25 | mech-1 GEAR BASH | 14.5 | 11.3 | -22% | 0/1 | 67 (55) / 49 (33) | 102/59 | 1/0.03 | 71/67 | 262k | three.js getParameters 3.4% |
| 26 | mech-2 LASER DODGE | 14.2 | 11.0 | -23% | 0/0 | 68 (34) / 43 (41) | 95/57 | 1/0.02 | 66/62 | 257k | three.js getParameters 3.2% |
| 27 | classic-2 GEM GRAB | 14.2 | 11.2 | -21% | 0/1 | 84 (51) / 39 (23) | 127/62 | 1.01/0.06 | 78/70 | 264k | three.js getParameters 4.1% |
| 28 | pirate-3 TREASURE SCRAMBLE | 14.1 | 11.6 | -17% | 1/2 | 50 (47) / 39 (34) | 96/61 | 1.01/0.05 | 73/69 | 261k | edge (game/ambientlife.ts:47) 7.7% |
| 29 | mech-4 CONVEYOR CHAOS | 13.9 | 10.0 | -28% | 1/1 | 64 (42) / 59 (37) | 96/59 | 1/0.02 | 68/64 | 258k | three.js getParameters 3.3% |
| 30 | frost-2 SLIP & SLIDE | 13.9 | 11.5 | -17% | 1/0 | 70 (44) / 42 (24) | 101/69 | 1.01/0.03 | 92/92 | 261k | edge (game/ambientlife.ts:47) 7% |
| 31 | classic-1 RING RUMBLE | 13.8 | 11.3 | -18% | 1/2 | 91 (58) / 59 (38) | 121/65 | 1/0.02 | 74/69 | 267k | three.js getParameters 4.5% |
| 32 | mech-3 ROBOT RUMBLE | 13.6 | 10.2 | -25% | 0/0 | 54 (36) / 41 (30) | 98/58 | 1.01/0.05 | 71/68 | 258k | three.js getParameters 3% |
| 33 | pirate-1 CANNON BLAST | 13.5 | 10.8 | -20% | 1/1 | 58 (39) / 55 (42) | 98/64 | 1/0.03 | 69/63 | 259k | edge (game/ambientlife.ts:47) 5.8% |

Games: 33. Mean CPU ms/frame at 4x: 18.3 -> 13.6. Over the 16.7 ms budget: 15 -> 5.

After, worst to best: frost-4 20.8, inferno-4 20.8, inferno-2 18.1, classic-3 17.0, pirate-4 16.9, dune-1 16.4, sky-4 15.9, sky-1 15.7, dune-4 15.6, dune-3 15.2, wild-1 14.8, dune-2 14.6, wild-4 13.8, pirate-2 13.7, inferno-3 13.0, sky-2 12.8, wild-2 12.5, wild-3 12.0, classic-4 11.9, frost-3 11.8, pirate-3 11.6, frost-2 11.5, frost-1 11.5, inferno-1 11.5, sky-3 11.3, classic-1 11.3, mech-1 11.3, classic-2 11.2, mech-2 11.0, pirate-1 10.8, classic-5 10.6, mech-3 10.2, mech-4 10.0

Averages over the 33 games, before -> after: allocation 130 -> 70 KB per frame;
GC 64 ms in 41 pauses -> 49 ms in 34 pauses per 10 s (longest pause 17.9 ->
13.0 ms); frames over 50 ms 3.2 -> 1.0 per 10 s; layouts per frame 0.99 ->
0.11; draw calls 135 -> 98; frame rate under the throttle 46.8 -> 53.3 fps.
Where the time goes on the new build: three.js 52 %, browser (style, layout,
paint, compositor) 22 %, GL and DOM calls 16 %, game code 9 %.

### What was slow, and each fix

| Hot spot (old build) | Fix | Before -> after |
|---|---|---|
| **One forced layout every frame in every game.** `innerWidth` was read in the frame loop right after the HUD changed (bird flocks `ambientlife.ts:47`, up to 16.5 % of the frame in the climb games; hockey drag; chase camera; YOU marker). | `core/viewport.ts` caches the size on resize (`074dbe2`). | layouts per frame 1.0 -> 0.12 or less in 27 games (0.15 to 0.95 in the other six) |
| **HUD written 60 times a second** for values that change once a second (`setClock` `hud.ts:230`, ability hint class, objective, YOU marker). | Written only on change (`074dbe2`). | `setClock` 0.5 to 1 % of the frame -> not in the profile |
| **Climb mini-map animated `bottom`** (a CSS transition that runs layout on every frame, `hud.ts:140`). | Dots slide with a transform (`074dbe2`). | climb games 24.1 -> 20.8 and 23.8 -> 20.8 ms; layouts 1.1 -> 0.4 per frame |
| **three.js rebuilt material programs every frame.** Transparent double-sided materials (hero ring, glow, beams, pads) are drawn in two passes that flip `needsUpdate`: 8 to 14 `getParameters` calls per frame. | `forceSinglePass` on those 16 materials (`7fdecef`). | `getParameters` garbage 20 to 79 -> about 6 KB per frame |
| **Scenery as hundreds of meshes.** Bank forests (109 and 158 trees x 4 shadow-casting meshes), 138 kerb blocks, 164 sleepers, 26 grass tufts x 4 blades. | `bakeStatic()` in `art/geo.ts` merges props that never move into one mesh per look (`75f51d9`, `5bf7225`). Same geometry and layout. | raft 38.6 -> 15.7 ms (564 -> 103 draw calls); kart 29.8 -> 16.4 (502 -> 169); boat 29.3 -> 14.8 (220 -> 79); Watermelon Bomb 22.4 -> 12.0 (206 -> 77); coaster 21.4 -> 15.9 |
| **One material per floor tile** (about 190 in Floor Is Lava, 117 in Sinking Ship, 81 geometries + 81 materials in Paint Panic): every uniform re-sent between two tiles. | Four shared materials per board, six in Paint Panic (`75f51d9`, `5bf7225`). | Floor Is Lava 20.1 -> 18.1 ms; Sinking Ship 15.0 -> 13.7; Paint Panic 18.9 -> 17.0 |
| **Per-game HUD rebuilt every frame** (`innerHTML` / `textContent` in `foosball.ts:515`, `dodgeball.ts:534`, `maze.ts:596`, `sprint.ts:750`, `hotpotato.ts:305`; mini-map canvas redrawn every frame in the raft and boat races). | `ui/domcache.ts` writes only on change; mini-maps every third frame (`b351a7b`, `5bf7225`). | Foot Brawl 21.4 -> 13.8 ms; Dodge Brawl 16.7 -> 12.8; Night Heist 19.1 -> 15.6 |
| `computeVertexNormals()` on the animated river: about 200 KB of garbage per call. | `refreshNormals()` on the raw arrays (`75f51d9`, `1bcf4f3`). | raft allocation 348 -> 67 KB per frame (with the merge) |
| Chase camera rebuilt its projection matrix every frame (`camera.ts:73`, 2.4 to 3.8 % in the raft, boat and coaster games). | Only when lens or window changes (`074dbe2`). | not in the profile any more |

No rule, tuning value or bot behaviour was changed.

### Still slow (proposals)

1. **Hero models are the triangle budget.** Each hero is about 31,000 triangles
   and is drawn twice (colour + shadow pass): about 250,000 of the 260,000
   triangles per frame in every game. This is GPU cost, which this CPU profile
   does not show. Proposal (asset optimisation, tester): decimate to 8,000 or
   give the shadow pass a low-poly proxy.
2. **Climb games (20.8 ms).** 47 % of the frame is browser work, not script:
   the score chips change text many times a second and each change lays out
   the whole HUD (3.3 ms per frame). Proposal: fixed-width score chip with CSS
   containment (`styles.css`).
3. **Floor Is Lava (18.1 ms, 342 draw calls).** 187 tiles drawn twice. Proposal:
   one `InstancedMesh` for solid tiles, individual meshes only while a tile
   breaks.
4. **Olympic Sprint (16.9 ms).** 555,000 triangles (crowd) and a stopwatch that
   changes text every frame.
5. Everything else is three.js per-draw overhead (`setProgram`, uniform
   upload, `updateMatrixWorld`): fewer objects is the only lever left.

### Online lag

Snapshot size and rate per game (`server-soak.mjs`, 4 players, one snapshot
per 30 Hz tick, as received by a client):

| Game | mechanic | match length (bots only) | snapshots/s | bytes avg (max) | KB/s per player | longest gap |
|---|---|---|---|---|---|---|
| frost-1 | goal | 75.1 s of 75 s | 30 | 185 (210) | 5.4 | 39 ms |
| frost-2 | icepush | 90.1 s of 90 s | 30 | 310 (340) | 9.1 | 43 ms |
| frost-3 | throwfight | 75.1 s of 75 s | 30 | 323 (455) | 9.5 | 42 ms |
| frost-4 | climb | 75.1 s of 75 s | 30 | 416 (499) | 12.2 | 44 ms |
| inferno-1 | goal | 75.1 s of 75 s | 30 | 187 (231) | 5.5 | 40 ms |
| inferno-3 | throwfight | 37.3 s of 90 s | 30 | 372 (437) | 10.9 | 39 ms |
| inferno-4 | climb | 75.1 s of 75 s | 30 | 452 (525) | 13.2 | 40 ms |
| wild-2 | dodge | 75.1 s of 75 s | 30 | 324 (369) | 9.5 | 39 ms |
| sky-3 | dodge | 75.1 s of 75 s | 30 | 301 (315) | 8.8 | 42 ms |
| mech-1 | pushout | 75.1 s of 75 s | 30 | 250 (271) | 7.3 | 40 ms |
| mech-2 | dodge | 55.4 s of 75 s | 30 | 302 (345) | 8.9 | 39 ms |
| mech-3 | mash | 60 s of 60 s | 30 | 364 (466) | 10.7 | 39 ms |
| mech-4 | dodge | 75.1 s of 75 s | 30 | 286 (319) | 8.4 | 39 ms |
| pirate-1 | throwfight | 42.3 s of 90 s | 30 | 325 (446) | 9.5 | 41 ms |
| pirate-2 | breaktiles | 39.4 s of 90 s | 30 | 512 (564) | 15 | 40 ms |
| pirate-3 | collect | 60.1 s of 60 s | 30 | 374 (485) | 11 | 42 ms |
| classic-1 | pushout | 75.1 s of 75 s | 30 | 254 (279) | 7.4 | 40 ms |
| classic-2 | collect | 60.1 s of 60 s | 30 | 363 (433) | 10.6 | 38 ms |
| classic-3 | paint | 60 s of 60 s | 30 | 438 (460) | 12.8 | 43 ms |
| classic-4 | throwfight | 45.8 s of 90 s | 30 | 316 (406) | 9.3 | 41 ms |
| classic-5 | mash | 60.1 s of 60 s | 30 | 367 (472) | 10.7 | 44 ms |

Late and lost snapshots (`net-lag.mjs`, 18 s per line, 3 remote heroes;
"frozen" = a moving remote hero stands perfectly still for 3 or more frames,
"snap" = it jumps more than 4x its normal per-frame step):

| Game | Line | Remote heroes | Your hero |
|---|---|---|---|
| Ring Rumble | clean | 0 freezes, 0 snaps | 0 / 0 |
| Ring Rumble | 100 ms + 2 % loss | 30 freezes, 5.8 s frozen in total, longest 217 ms, 17 snaps (max 1.7 units) | 0 freezes, 7 snaps (max 1.2) |
| Ring Rumble | 200 ms + 5 % loss | 68 freezes, 10.0 s, longest 233 ms, 43 snaps (max 3.2) | 0 freezes, 18 snaps (max 2.4) |
| Gem Grab | clean | 0 / 0 | 0 / 0 |
| Gem Grab | 100 ms + 2 % loss | 31 freezes, 6.4 s, longest 233 ms, 31 snaps (max 2.1) | 0 freezes, 7 snaps (max 1.0) |
| Gem Grab | 200 ms + 5 % loss | 60 freezes, 9.3 s, longest 217 ms, 53 snaps (max 2.2) | 0 freezes, 16 snaps (max 1.6) |
| Treasure Scramble | clean | 0 / 0 | 0 / 0 |
| Treasure Scramble | 100 ms + 2 % loss | 36 freezes, 7.0 s, longest 233 ms, 34 snaps (max 2.3) | 0 freezes, 8 snaps (max 1.1) |
| Treasure Scramble | 200 ms + 5 % loss | 64 freezes, 10.3 s, longest 217 ms, 62 snaps (max 2.0) | 0 freezes, 18 snaps (max 1.7) |

Finding for the online developer (not changed, `src/net` is theirs): on a clean
line the interpolation is perfect, but every lost packet shows. WebSocket is
TCP, so a lost snapshot arrives one retransmission later and the ones behind it
arrive together. `InterpDelay` (`src/net/interp.ts`) caps the buffer at 180 ms
and snapshots are stamped with their arrival time (`onlinematch.ts:129`,
rendered at `now - delay`, line 271): during the stall the remote heroes stand
still (about 220 ms), then the burst is played in one frame (the snap).
Proposed: stamp snapshots with server time (tick number x 33.3 ms plus an
estimated offset) so a burst replays at its real spacing; extrapolate along the
last velocity for up to about 100 ms when the buffer runs dry; size the buffer
from the 95th percentile of gaps instead of the mean. Repro:
`node scripts/qa/net-lag.mjs`.

## Files touched outside `src/game/**` and `src/ui/hud.ts`

| File | Change | Commit |
|---|---|---|
| `src/core/audio.ts` | `ctx()` returns null instead of throwing; `resume()` rejections caught (12 lines) | `bdd5acd` |
| `src/core/engine.ts` | context-lost notice (9 lines) | `2d718a5` |
| `index.html` | boot error names WebGL (2 lines) | `8976745` |
| `src/core/camera.ts` | reads the cached window size; no per-frame projection rebuild | `074dbe2` |
| `src/core/viewport.ts`, `src/ui/domcache.ts` | new files | `074dbe2`, `b351a7b` |
| `src/game/match.ts` | `live` flag, `dispose()` call, cached size for the YOU marker (countdown code untouched) | `298d505`, `074dbe2` |

## Not done / not verified

- No real phone: all lag numbers are desktop Chromium under 4x CPU throttling
  with GL draws skipped, so they measure main-thread cost only. GPU cost (fill
  rate, the 260,000 triangles, shadow maps) was not measured.
- The monkey ran one seed per game on the final build (99 matches), not many.
- Offline play with the service worker and first load on a slow network are
  covered by the existing `flow-sw` and by `flow-edge` E10 only.
- Memory growth of the client over many matches was not measured.
- `scripts/tv-socket-test.mjs` was started but not run to its end (server and
  `src/net` are unchanged on this branch).
- The proposals above (hero triangle count, climb HUD containment, instanced
  lava tiles, interpolation under loss, pausing on context loss) are not
  implemented.
