# Agent 4 — Online, netcode and performance

Scope: what makes online play laggy, fragile or unfair; what makes the game slow to load or low-FPS on phones; what to fix first.
This round was read-only. Nothing under `/home/user/Game` was edited, built or committed.

## How to read this report

Every finding is tagged:

- **RAN** — I measured it by running. Server tests used my own instance on port 3002 (now stopped; the shared :3001 server was never touched) with headless socket.io clients. Browser tests used one headless Chromium emulating a 390x780 phone.
- **READ** — found by reading the code only; not reproduced.

Effort: S = under half a day, M = 1–3 days, L = a week or more.

Limits of the measurements: headless Chromium renders with software GL at 3–4 FPS, so I report draw calls, triangles, render-target sizes and GPU object counts, not real frame times. Network tests ran on localhost, so no real latency was present; the lag findings in section B are from code reading plus arithmetic, except where marked RAN.

All scripts and screenshots are in `/tmp/claude-0/s/691903547355/scratchpad/agent4/`.

---

## The ten things to fix first

| # | Problem | Evidence | Effort |
|---|---|---|---|
| 1 | One malformed packet kills the whole server and every room on it | RAN, two different packets | S |
| 2 | Every match leaks GPU memory (a 2048² shadow map, the background image, hundreds of buffers); a phone will run out within one or two series | RAN, object counts over 8 matches | M |
| 3 | Three of the 21 online games are broken: Sinking Ship ends in 4 s, Laser Dodge in 8–13 s, Slip & Slide runs 52 s after it is decided. After you die you watch bots for up to a minute | RAN, 42 full matches | S–M |
| 4 | No way back into a match after a drop or refresh; the client is left on a dead screen and Quick Play hangs forever | RAN | M |
| 5 | The local hero rubber-bands: the server's `ack` is never used, collisions are not predicted, and KO slow-motion slows your own prediction while the server runs at full speed | READ | M |
| 6 | Quality tiers do not lower the 3D resolution (always rendered at 2x), there is no automatic downgrade, and the four heroes are 98% of all triangles | RAN | S–M |
| 7 | Ability and jump presses get lost; a hero keeps running after its player stops sending; a bad packet or keyboard diagonal gives an unfair edge; ties always go to the lowest seat | RAN | S |
| 8 | 5.2 MB of hero models download before the title screen is touched; the Node server sends 1.09 MB of JS uncompressed with no caching; voices are 13 MB of WAV | RAN | S |
| 9 | No ping display, no region choice, and the server takes up to 45 s to notice a dead connection | READ | S–M |
| 10 | Leaderboard and series results are easy to farm and mislabelled | RAN/READ | S |

---

## A. Correctness bugs (online gameplay)

### A1. Three online games do not play as designed — RAN

I ran every one of the 21 online games to its end twice (an idle human and a human running in circles, each with three bots). Script: `exp3_full.mjs`.

| Game | Planned | Actual | What happens |
|---|---|---|---|
| Sinking Ship (`pirate-2`) | 90 s | 3.3–4.2 s (4 runs) | All four players fall at 0.79 s, when the spawn tile breaks. Bots reach only ~4–5 u/s in that time and never leave the tile (`exp2b.mjs` trace). They lose all three lives by 3–4 s |
| Laser Dodge (`mech-2`) | 75 s | 8.4–12.8 s (3 runs) | Bots idle near the centre and never jump. A human standing still won both runs in which it stood still; the circling human came second |
| Slip & Slide (`frost-2`) | 120 s | 120 s | Third player out at 68.1 s; the match ran another 52 s with one bot alone. `icepush` is missing from the elimination list at `server/src/freesim.ts:291`. Offline ends at one survivor (`src/game/games/icepush.ts:215`) |

Related, same runs:

- **Dead humans spectate bots.** In Ring Rumble my human was out at 33 s and the match ran to 90.6 s. Offline ends the match when you die (`pushout.ts:200`).
- **Bots never eliminate each other in push-out or wind.** Ring Rumble and Gear Bash ended with all three bots on 3 lives in 4 of 4 runs; Wind Gauntlet in 2 of 2. Combined with the tie rule in A4, a human who never falls always wins and a human who falls once always loses.

Fixes (numbers and bot behaviour only, no rule changes):

1. `freesim.ts:291` — add `this.mech === 'icepush'` to `elimination`.
2. All three sims — when no living human remains, finish 3 s later with the current standings.
3. Sinking Ship — skip step-cracking for the first 2 s; bots steer at full stick (1.0 instead of 0.66 at `freesim.ts:1167–1168`) in `breaktiles`, and retarget at once when their tile is cracking.
4. Laser Dodge — bots jump when a beam is within about 0.35 rad and closing.
5. Hand the push-out and wind bot passivity to the balance agent.

Effort S for 1–2, M for 3–5. Risk: low; bot changes need a few test matches each.

### A2. Ability and jump presses are dropped — RAN

The server keeps only the latest input per tick and overwrites the one-shot flags (`sim.ts:98–104`, `hockeysim.ts:85–91`, `freesim.ts:182–188`). When two input packets land in the same 33 ms tick, which is normal on a jittery mobile link, a press carried by the first is erased.

Test (`exp4_inputs.mjs`): an `ult:true` input followed immediately by a plain input fired 0 of 6 times. A single `ult:true` input fired 1 of 1.

Fix: OR the flags until the tick consumes them — `jump: p.input.jump || !!msg.jump`, `ult: p.input.ult || !!msg.ult`. Effort S, risk none.

### A3. A hero keeps running after its player goes silent — RAN

There is no input timeout. I sent one "run right" input and then nothing, with the socket still open: the hero ran off the ring at 2.2 s, again at 6.1 s, and was out at 8.9 s. This is what happens when a phone player takes a call or switches app. Socket.IO's defaults (ping 25 s + timeout 20 s, confirmed from the handshake) mean the server can take up to 45 s to notice a dead link.

Fix:
- Server: zero the axes if no input for 300 ms; hand the seat to the bot after 3 s and give it back on the next input.
- Client: send a zero input on `visibilitychange` and `pagehide`.
- `index.ts:34`: `pingInterval: 5000, pingTimeout: 8000`.

Effort S, risk low.

### A4. Ties always go to the lowest seat — RAN + READ

Every ranking is a stable sort with no tie-break (`sim.ts:342–343`, `hockeysim.ts:308–309`, `freesim.ts:1240–1241`), and humans are seated first (`rooms.ts:287`). So the host, or the first player in the queue, wins every tie, and any human beats any bot. Ties appeared in my 42 runs (Robot Rumble 46–46, Paint Panic 8–8, and every 3-3-3 push-out).

The same bias exists one level up:
- The FFA series winner is the first of a stable sort by wins on the client (`online.ts:502`), so a 2-2-1-0 series is "won" by the lower seat.
- In 2v2, Blue wins every tie through `>=` (`sim.ts:337`, `freesim.ts:1225`, `rooms.ts:397`).

Fix: break game ties by who lost a life or scored most recently, then randomly; use a strict comparison plus coin flip in 2v2; show tied series leaders as co-winners or play one sudden-death game. Effort S, risk low.

### A5. Your own jump is often invisible online — READ

In `onlinematch.ts:179–198` and `onlinefreeroam.ts:632–650` the input send clears `jumpQueued` before `predictLocal` reads it (`onlinematch.ts:246`, `onlinefreeroam.ts:726`). The jump is predicted only on frames that do not send. At around 30 FPS or below nearly every frame sends, so the local hero rarely or never visibly jumps, though the server does jump it. The local `y` is never taken from snapshots either.

Fix: latch a separate `predictJump` flag, and blend local `y` toward the server value. Effort S.

### A6. A client can be in two series at once — RAN

`joinQueue`, `createRoom` and `joinRoom` check `s.match` but not `s.series` (`rooms.ts:97, 140, 158`), and `match` is null during the intermission. Sending `queue:join` then gave my client two `match:start` messages and two interleaved state streams (58 snapshots/s, ticks 226, 76, 227, 77…). The normal UI does not offer this path, so it is a state-integrity bug rather than something players hit.

Fix: detach from the current series first, or refuse. Effort S.

### A7. Stats and labels disagree — READ

- The leaderboard says "Top players by online series wins" (`online.ts:121`), but `recordResult` runs once per game (`rooms.ts:381`). The series winner gets nothing extra.
- A player who disconnects records no loss for the remaining games and keeps their streak (`rooms.ts:375–377`).
- Wins against bots count the same as wins against humans.
- Stale comments: "20Hz" in all three sims (the rate is 30), "20 pts" in hockey (it is 10), and `ONLINE_GAMES_*` in `server/src/protocol.ts:12–13` is unused and lists River Rush as a push-out map.
- The server's `race` mechanic has no game in the catalog (dead code).

---

## B. Lag and feel

### B1. Movement prediction is undone within about 150 ms — READ

The client predicts the local hero, but on every snapshot it pulls 20% toward the server position (`onlinematch.ts:143–152`, `onlinefreeroam.ts:514–521`). That server position is one round trip old. The server sends `ack` (`sim.ts:316`), and no client file reads it (`grep "\.ack" src` returns nothing).

Consequences:
- Running in a straight line, the hero settles onto the delayed server position, so prediction only helps for the first few frames.
- On a turn, the hero is dragged toward the old path.
- Above roughly 550 ms of latency the 5-unit threshold trips and the hero teleports (8.8 u/s measured run speed × 0.57 s; about 400 ms on a keyboard diagonal).
- Bumps are not predicted at all. In a push-out game you first pass through a rival and are then dragged back.
- The soft pull corrects position but not velocity.

Fix: standard reconciliation. Keep a buffer of sent inputs by `seq`; on each snapshot reset the local hero to the server's position and velocity, replay the inputs after `ack` at a fixed 1/30 s, and smooth the visible error over ~100 ms. Include the interpolated remote heroes as colliders in the replay. Effort M. Risk medium: must be tuned per mechanic (ice, climb), and should be tested with 150–300 ms of injected delay.

### B2. KO slow-motion desynchronises online play — READ

A `fall` event calls `engine.slowmo(0.4–0.5, 0.4–0.6 s)` in online matches (`onlinematch.ts:171`, `onlinefreeroam.ts:580`). `engine.ts:99–102` scales the `dt` that the online controllers use for prediction and for the input timer. During the effect your hero moves at 40–50% speed locally while the server runs at full speed. At the measured run speed of 8.8 u/s that is about 3 units of error, which the soft pull then drags out over the next few hundred milliseconds. The input rate also drops to 12–15 per second. It happens whenever any player falls.

Fix: remove `slowmo` from the online controllers, or drive prediction and input from unscaled time. Effort S, risk none.

### B3. Snapshots are timed by arrival and sent reliably — READ

- Interpolation uses client arrival time (`onlinematch.ts:117, 250–262`). Over TCP, delayed packets arrive in a burst with the same timestamp, so remote heroes jump.
- Snapshots are sent with a plain `emit`. After a stall, every queued snapshot is delivered and processed, each pulling the hero and replaying its sounds and particles.
- `InterpDelay` is capped at 180 ms (`interp.ts:5`).

Fix: timestamp snapshots by server `tick` and map to local time with a smoothed offset; send state with `socket.volatile.emit` and move events (`fall`, `out`, `ult`, `goal`) to a small reliable message; process only the newest snapshot when several arrive in one frame. Effort M, risk medium.

### B4. Hockey shows the puck in the past — READ

The puck is drawn `interp.delay` behind (50–180 ms) plus half a round trip; your paddle is drawn now; the server judges the save with a paddle position that is itself late. At 30 u/s the puck is 3–7 units ahead of where it is drawn, against a paddle reach of 4.4. Players on worse links miss pucks that look saved.

Fix: add puck velocity to `hockey.balls` and extrapolate the pucks forward on the client (they move ballistically between bounces). Effort M.

### B5. Nothing tells the player the connection is bad — READ

There is an FPS meter (`src/ui/fps.ts`) but no ping, no "unstable connection" icon and no region choice. The server is in Frankfurt on Render's free plan (`render.yaml:15`); the project's own `docs/GULF-SERVER.md` puts that at 90–110 ms from Kuwait against 20–40 ms for a Gulf VM.

Fix: a 1 Hz `ping`/`pong` with a callback; show the value beside the FPS meter, coloured green under 80 ms, yellow under 160 ms, red above; show a banner after 500 ms without a snapshot. Later, a small server list with a measured ping for each. Effort S for the display, M for regions.

### B6. Snapshot size — RAN

Measured with 20 concurrent matches (`exp1_snap.mjs`): 29.8 snapshots/s, arrival jitter 1.0–1.6 ms SD, worst gap 52 ms.

| Game type | Bytes per snapshot | Downstream |
|---|---|---|
| Hockey | 176 | 42 kbps |
| Push-out | 260 | 62 kbps |
| Collect / mash / throw | 350–420 | 84–101 kbps |
| Paint Panic | 439 (163 are the tile grid) | 105 kbps |
| Sinking Ship | 518 (243 are the tile grid) | 124 kbps |

That is 19–56 MB per hour of mobile data. The full tile grid goes out on every tick whether or not it changed (`freesim.ts:1195`).

Fix: send tiles only on change (and once a second as a safety net), skip static entities, round positions to 0.1. That roughly halves the heavy games. A binary format can wait. Effort S–M.

### B7. Server timing and capacity — RAN

- Timing is good: 29.8 Hz under load, and 7.90 s of simulated time per 7.95 s of wall time.
- Cost: 20 concurrent matches used 14.8% of one core on this shared machine, about 0.75% per match, with 70 MB of memory.
- So one core holds roughly 100 matches. Render's free plan gives a small fraction of a core, so I would expect it to saturate at around ten matches, though I did not test on Render.
- The process is single-threaded with all state in memory, so it cannot be scaled out without a room router.

---

## C. Robustness and security

### C1. One packet crashes the server — RAN

No handler validates its payload, nothing is wrapped in try/catch, and there is no `uncaughtException` handler. Both of these killed the process (`exp5_abuse.mjs`, traces in `srv.log`):

- `socket.emit('input', null)` during a match — `TypeError … reading 'seq'` at `sim.js:63`.
- `socket.emit('room:join', 12345)` from the lobby — `toUpperCase is not a function` at `rooms.js:118`. This one needs no match at all.

Every room dies with it. Any exception inside a sim's `setInterval` step would do the same.

Fix:
1. Wrap every `socket.on` in a try/catch helper in `index.ts`.
2. Type-check payloads (`typeof code === 'string'`; `msg && typeof msg === 'object'`).
3. Wrap each sim `step` so an exception ends that one match.
4. Log, rather than die, on `uncaughtException` and `unhandledRejection`.

Effort S, risk none.

### C2. One packet wipes a match, and the host wins it — RAN

`Math.max(-1, Math.min(1, msg.ax || 0))` lets a string through as `NaN`. The NaN position spreads to every player through the collision code, and each of them loses a life per second. With two humans in a Ring Rumble, a single `{ax:'abc'}` ended the match in 2.51 s with all four players out. Under the tie rule (A4), seat 0 is ranked first and credited with the win, so a host can win every push-out game this way.

Fix: accept only finite numbers for axes; guard the collision code against non-finite distances. Effort S.

### C3. Keyboard diagonals are 41% faster — RAN

Axes are clamped separately, not as a vector. Measured peak speed (`exp7_diag.mjs`): 8.84 u/s for (1,0) and for a stick diagonal, 12.50 u/s for (1,1). The keyboard sends (1,1) (`input.ts:86–91`); the touch stick is capped at length 1 (`input.ts:199–214`). Keyboard players, and anyone with a modified client, outrun phone players.

Fix: normalise the vector to length ≤ 1 on the server, in the client's keyboard path, and in offline movement. This changes how keyboard diagonals feel offline, so check it with the balance agent. Effort S.

### C4. A dropped player cannot return — RAN

- **Reconnect with the same token mid-match** (`exp6_flow.mjs`): no events arrive; the seat stays a bot for the rest of the series. The bot playing as "bob" won that game and nobody was credited.
- **Page refresh mid-match** (`b3_online.mjs`): back to the title screen with no offer to rejoin (`b3-6-after-reload.png`).
- **Server killed mid-match**: within 1.5 s the client shows the online home with a small red "Disconnected from server." (`b3-3-killed.png`). The match controller is never stopped; the HUD and clock were still live underneath (`online.ts:305–308` does not call `hooks.stopMatch`).
- **Tapping Quick Play while disconnected**: "Waiting for players…" with no error. It was still stuck 24 s after the server came back (`b3-5-after-restart.png`). I did not confirm the cause. Either the client had used up its 8 reconnect attempts, or the buffered `queue:join` was flushed before the new `hello` and ignored by the auth guard.

Fix:
1. Server: on disconnect, keep the seat reserved for 45 s with the bot driving. On `hello` with the same token, rebind the seat and resend `series:next` or `match:start`.
2. Client: on disconnect, stop the match and show a "Reconnecting…" overlay with a countdown; resume or return to the lobby when it resolves.
3. Refuse queue and party actions while not connected; re-send `hello` before anything else after a reconnect.
4. Remember the active series in `sessionStorage` so a refresh offers "Rejoin your match".

Effort M. Risk medium: this touches the series state machine, and needs a scripted test for a drop in each phase.

### C5. The `?server=` link parameter can take a player's account — READ

`resolveServerUrl` accepts any `?server=` value, saves it, and prefers it over the built-in server (`client.ts:25–29`). The client then sends the stored token to that server in `hello` (`client.ts:94`), and the token is the only credential. A link such as `…/Game/?room=ABCD&server=https://evil.example` hands the account to whoever runs that server.

Player names from the server are also written with `innerHTML` (`online.ts:274, 470, 522`). The official server strips names to `[\w\- ]`, but a hostile server need not.

Fix: accept `?server=` only in dev builds or from an allowlist; keep tokens per server origin; build those three rows with `textContent`. Effort S.

### C6. No rate limits, and accounts grow without bound — READ + RAN

- Each `hello` without a token creates a permanent account. `hello` can be repeated on one socket. My tests alone left about 110 accounts (16 KB) in the data file.
- The whole account file is rewritten synchronously after every result (`accounts.ts:44–55`), blocking the game loop for every running match. Results from the last 2 s are lost on a crash.
- No limits on `input`, `reaction` or `room:join`. Room codes have 331,776 combinations and can be guessed.
- Render's free disk is wiped on redeploy, which resets accounts and the leaderboard (`render.yaml:6–7`).

Fix: one `hello` per socket; a simple per-socket rate limit (60 inputs/s, 2 reactions/s, 5 joins per 10 s); create accounts lazily on the first finished game; write asynchronously to a temp file then rename; prune accounts with no games after 30 days; use a persistent volume for the real launch. Effort S–M.

### C7. Hockey paddle — READ

The server limits the absolute paddle target to three times the paddle speed (`hockeysim.ts:162–164`). That is about 4.5 times faster than a bot and three times faster than a keyboard player. A script could track the puck perfectly, but that cannot be prevented in a game of this type. Lowering the multiplier to 2 would narrow the touch-versus-keyboard gap. Low priority.

### C8. Rematch can hang — READ

A rematch needs every remaining human to vote and has no timeout (`rooms.ts:416–432`). One player idling on the results screen blocks it for everyone else. Fix: a 20 s countdown, then start with those who voted. Effort S.

---

## D. Load time

Measured on the emulated phone against my local server (`b1_load.mjs`).

### What loads, and when — RAN

| Stage | Requests | Size | Largest items |
|---|---|---|---|
| Before the title is usable | 31 | about 6.5 MB over the network | JS 1,062 KB; eight hero GLBs 5,154 KB; classic.webp 185 KB; fonts 52 KB |
| Hero select | 1 | 45 KB | — |
| World select | 7 | 1.3 MB | seven family card images |
| First match | 15 | 1.3 MB | background 455 KB; spawn voice WAV 257 KB+; portraits |

The title screen itself appeared in 395 ms locally; the JS is the only blocking item. The capture tool reported 8.8 MB for the first stage because it also counted decoded model textures as `blob:` responses; 6.5 MB is my estimate with those removed.

### D1. All eight hero models download at boot — RAN

`buildScreens` calls `initCharSelect3d` at start-up (`screens.ts:200`), which loads every GLB (`charselect3d.ts:77`). That is 5.2 MB before the player has tapped anything, competing with the assets the first match actually needs. It also creates a second WebGL context (see E5).

Fix: show the static portraits in the grid and load a 3D model only for the selected hero, when the hero screen opens. Load the four match heroes during the versus screen. Effort S–M, risk low.

### D2. The Node server sends everything uncompressed and uncached — RAN

`curl` with `Accept-Encoding: gzip, br` returned `Content-Length: 1087422` with no `Content-Encoding`, and `Cache-Control: public, max-age=0` on every file, including the hashed JS and the 790 KB GLBs. The bundle is 299,336 bytes gzipped, so this is 3.6 times more data than needed on the main script. GitHub Pages compresses on its own; the Docker + Caddy setup recommended in `GULF-SERVER.md` does not, because `caddy reverse-proxy` does no encoding.

Fix: add the `compression` middleware; serve `/assets`, `/models`, `/maps`, `/chars`, `/audio` and `/fonts` with `maxAge: '1y', immutable: true`; keep `index.html` and `sw.js` at `no-cache`. Effort S.

### D3. Voices are 13.3 MB of WAV — RAN

48 files, 16-bit stereo at 24 kHz, 138 s in total. Single lines are 250–960 KB and are fetched during play. As 64 kbps mono MP3 or AAC the set would be about 1.1 MB.

Fix: convert, and change the six `.wav` paths in `voice-barks.ts:76–104`. Effort S.

### D4. The service worker is network-first for everything — READ

`public/sw.js` re-fetches every asset on every visit and uses the cache only when offline. Fix: cache-first for hashed `/assets/*` and static media, network-first for `index.html` only. Effort S. Risk: bump the cache name when art changes.

### D5. One bundle, no code splitting — RAN

A single chunk of 1,087,422 bytes (299,336 gzipped). By source size: three.js core 52%, the 33 mini-games 19%, three.js add-ons 10%, other game code 10%, socket.io 5%, net code 4%.

Fix: dynamic `import()` for the online stack (loaded on "Play Online") and per mini-game module. This saves perhaps 60–80 KB gzipped up front. Worth doing, but after D1–D3. Effort M.

### D6. Smaller items

- `chars/anim/*.png`: 7.3 MB of sprite sheets that are only a fallback now that every hero has a GLB. Convert to WebP or stop shipping them.
- A 3.9 MB source map is deployed. Players do not download it; it only matters if the source should stay private.
- Each hero's base image is fetched twice at match start.

---

## E. FPS and memory

### E1. Every match leaks GPU memory — RAN

`Engine.clearScene` only detaches children (`engine.ts:110–112`). There are three `dispose()` calls in the whole client. Live WebGL objects after each of eight offline matches, quitting in between:

| After match | Textures | Buffers | Vertex arrays | Framebuffers |
|---|---|---|---|---|
| 1 (Gem Grab) | 49 | 343 | 135 | 14 |
| 4 (Gem Grab) | 76 | 1,202 | 426 | 17 |
| 6 (Snowball) | 94 | 1,860 | 642 | 19 |
| 8 (Sinking Ship) | 108 | 4,164 | 1,245 | 21 |

Nothing was freed after quitting the last match. Per match the leak includes:

- one 2048×2048 shadow map (`world.ts:148`); allocations counted 1, 2, 3 over three matches (`b2_rt.mjs`);
- the background image, re-uploaded each time at 1200×1607;
- the procedural floor and sky canvases, regenerated each time with no cache (`textures.ts`, `world.ts:20–49`);
- every geometry and material in the arena, plus a new box geometry and material for every particle (`match.ts:73–76`, `onlinematch.ts:279–282`, and the same in the other two online controllers).

My estimate is 40–50 MB of GPU memory per match, from those sizes (shadow map about 28–32 MB, background about 10 MB, plus the rest). That figure is calculated, not measured. A five-game online series would then leak over 200 MB, which is the range where mobile browsers reload or kill a tab. The JS heap is fine (17–24 MB); the leak is entirely GPU-side.

Fix:
1. In `clearScene`, traverse and dispose geometries, materials and their textures, skipping anything tagged as a shared cache (hero models and hero textures).
2. Dispose `light.shadow.map`, or better, keep one sun light for the life of the engine.
3. Cache the procedural textures by key.
4. Use one shared geometry and a small material pool for particles.

Effort M. Risk medium: disposing a shared hero texture would turn heroes black, so the cache tagging must be right. Verify with the same object-count script.

### E2. The quality setting does not reduce 3D resolution — RAN

`PostFX` fixes the composer's pixel ratio at `min(devicePixelRatio, 2)` in its constructor (`postfx.ts:90`) and never updates it. Measured on a DPR-3 phone profile:

| Quality | Canvas | Scene render targets |
|---|---|---|
| High (default) | 546×1092 (1.4x) | 780×1560 (2x) |
| Low | 390×780 (1x) | 780×1560 (2x) |

On Low the scene is drawn with four times the pixels of the canvas and then scaled down. The mobile cap in `engine.ts:21–24` has the same problem.

Fix: one line in `PostFX.setSize()` — `this.composer.setPixelRatio(this.renderer.getPixelRatio())`. Effort S, risk none. On a DPR-3 phone that halves the shaded pixels at High and quarters them at Low.

### E3. No automatic quality, and Low is not cheap — READ + RAN

- Quality defaults to High for every device and is not saved (`screens.ts:72–75`).
- Low still runs the full post-processing chain: half-float targets, a five-level bloom, a grade pass and an output pass (`postfx.ts:137–145`). `setQuality` can never select `'off'`.
- The disabled GTAO pass still allocates its render targets (`postfx.ts:99–102`); three 390×780 targets showed up in the capture.
- The canvas has `antialias: true` (`engine.ts:20`), which is wasted when the final image is a full-screen quad.

Fix:
- Tiers: Low = no composer, shadow map 1024, pixel ratio 1.0. Medium = bloom at half resolution, pixel ratio 1.25. High = as now.
- Start phones on Medium and save the choice.
- Add a governor to the existing FPS meter: below 40 FPS for 3 s, step down one tier; never step up within a match.
- Remove the GTAO pass; set `antialias: false` when the composer is on.

Effort M, risk low. Low will look flatter without bloom.

### E4. The heroes are 98% of the triangles — RAN

Each hero GLB is about 31,000 triangles with 24 joints. Four heroes drawn twice (shadow pass and colour pass) is about 248,000; I measured 251,000–255,000 triangles per frame in every game. The arena is the remaining few thousand. Each vertex is also skinned twice per frame.

Fix: decimate the heroes to 6–8k triangles (they are about 100 px tall on a phone). The files would drop from ~650 KB to ~250 KB each, which also helps D1. On Low, replace hero shadows with a blob decal. Effort M (asset pipeline). Risk: silhouette quality needs a visual check by the graphics agent.

### E5. The hero-select screen keeps a second WebGL context alive — RAN

`charselect3d.ts:44–51` creates its own renderer at 2x with antialiasing (a 780×1560 canvas) holding all eight models and their 1024² textures. It is hidden during matches but never released. Fix: after D1 it only needs one model; call `renderer.dispose()` and `forceContextLoss()` on leaving the screen, or draw the preview with the main renderer. Effort S–M.

### E6. Draw calls in tile games — RAN

Gem Grab and Snowball Smash use 88–106 draw calls per frame. Sinking Ship uses 267–279 and adds about 1,100 buffers per match, because each of its 121 tiles has its own geometry and material (`breaktiles.ts:60–73`, and the same in `onlinefreeroam.ts:242–250`). Fix: one shared geometry with an `InstancedMesh` and per-instance colour. Effort S–M.

### E7. Smaller per-frame costs — READ

- `OnlineFreeRoam.interpolate` builds a new `Map`, `Set` and several arrays every frame (`onlinefreeroam.ts:780–802`).
- `HUD.setClock` rewrites the clock text on every snapshot, 30 times a second (`hud.ts:95–100`).
- The climb mini-map writes four styles every frame (`hud.ts:58–66`).
- After a disconnect the match loop keeps rendering behind the menu (C4).

All S.

---

## F. Which offline-only games are cheapest to bring online

21 of 33 games are online. The other 12 need server simulations (`server/src/catalog.ts:19–24`). The whole Dune family has none, so that world is missing from the online map picker.

Two things would help all of them: a tap counter in `InputMsg` (the current booleans merge at 30 Hz, which loses mashing), and the A2 fix.

| Rank | Game | Lines offline | Why | Effort |
|---|---|---|---|---|
| 1 | Floor Is Lava (`inferno-2`) | 336 | Almost the `breaktiles` server code already: a 9×9 grid, 1 s break timer, falls. Needs a double jump and speed pickups (both have counterparts in `FreeSim`). The client tile renderer exists | S–M |
| 2 | Watermelon Bomb (`wild-3`) | 308 | Free-roam movement plus one "holder" and a random fuse; fits `FreeSim` with `aux` as the holder | S–M |
| 3 | Dodge Brawl (`sky-2`) | 547 | The `throwfight` items, missiles and lives with a centre line and a catch. Already 2v2 | M |
| 4 | Foot Brawl (`wild-4`) | 535 | Rail-locked sliders and one ball, which is the shape of `HockeySim`. Already 2v2 | M |
| 5 | Musical Chairs (`dune-2`) | 604 | On-rails movement around a ring and two buttons; mostly a phase state machine. Would give Dune its first online game | M |
| 6 | Olympic Sprint (`pirate-4`) | 791 | A one-dimensional race with steering and a punch; needs the tap counter | M |
| 7 | Roller Rush Duo (`sky-4`) | 439 | One-dimensional progress per cart; online could seat two humans in one cart | M |
| 8 | The Great Escape, Night Heist, Race Kart, Croc River Raft, River Rush | 586–1,187 | Mazes with wall collision and role asymmetry, kart physics with items, or a long third-person course | L each |

Before porting any of them, write a headless bot-only soak test that runs each catalog game to completion. That test would have caught every problem in A1.

---

## G. How comparable games handle bad connections

From my own memory of these games; I did not look anything up, so treat the first three columns as approximate.

| Feature | Brawl Stars | Stumble Guys | skribbl-style web games | Bash Arena now |
|---|---|---|---|---|
| Connection indicator | Signal icon in the match; warning when unstable | Not sure | Usually none (turn-based) | FPS only |
| Region | Automatic, nearest data centre | Server region selectable in settings | Room per language or link | One server, Frankfurt |
| Drop mid-match | "Reconnecting…", AI plays your character until you return | Round goes on without you (not sure a rejoin exists) | Rejoin the room by link | Seat lost for good; dead screen (C4) |
| Idle players | Removed for inactivity; AI takes over | Simply fail to qualify | Turn skipped, vote-kick | Hero runs off the edge (A3) |
| Empty seats | Bots at low ranks | Bots | Not needed | Bots after 5 s — good |
| After elimination | Short rounds, or respawn | Leave at once and keep rewards, or spectate | — | Watch bots for up to a minute (A1) |
| Transport | UDP with prediction | UDP | WebSocket | WebSocket, with prediction that is undone (B1) |
| Idle server | Always on | Always on | Always on | Free tier sleeps; the client warns of a wait up to 75 s |

What Bash Arena already does well: 10.8 s measured from tapping Quick Play to playing (5 s bot fill + 5 s intro), four-letter party codes with a share link, bots taking over a dropped seat, and an authoritative server with a steady tick. The gaps are the reconnect path, feedback about the connection, the time spent dead, and hardening.

---

## Suggested order of work

**Days 1–2, server hardening and broken games (all S).** C1, C2, C3; A2, A3, A4, A6; the Slip & Slide end condition; ending when no human is alive; shorter ping timeouts. Add the bot-only soak test.

**Days 2–4, phone performance.** E2 (one line), E1 (dispose and cache), E3 (tiers, auto-detect, governor), then D1, D2 and D3.

**Week 2, feel and resilience.** B2 (remove slow-motion online), B1 (real reconciliation), C4 (reconnect to seat and client states), B5 (ping display), B6 (snapshot diet).

**After that.** E4 hero decimation, B3 and B4, the Sinking Ship and Laser Dodge bots with the balance agent, then the first two ports from section F.

---

## Summary

Top 8 proposals:

1. **Harden the server.** One malformed packet (`input: null`, or a numeric room code) kills the process and every room; one `{ax:'abc'}` ends a match in 2.5 s and credits the host. Validate payloads and wrap handlers and sim ticks. (S)
2. **Stop the per-match GPU leak.** Nothing is disposed; each match leaks a 2048² shadow map, the background and hundreds of buffers (343 → 4,164 over 8 matches). (M)
3. **Fix the broken online games.** Sinking Ship ends in 4 s, Laser Dodge in 8–13 s, Slip & Slide runs 52 s past its result; end a match when no human is alive. (S–M)
4. **Make quality tiers real.** The scene always renders at 2x, even on Low; a one-line fix. Add a cheap Low tier and an automatic FPS-based downgrade. (S–M)
5. **Reconnect to your seat.** A drop or refresh loses the seat for good and Quick Play hangs. Hold the seat 45 s and add a "Reconnecting…" state. (M)
6. **Fix input fairness.** Stop dropping ability presses (0 of 6 fired), add an idle timeout, normalise diagonals (41% faster), and break ties fairly. (S)
7. **Real prediction.** Use the `ack` the server already sends, predict collisions, remove slow-motion online, and show ping. (M)
8. **Cut the first load.** Stop preloading 5.2 MB of hero models, compress and cache on the Node server, convert 13 MB of WAV voices. (S)

What Agent 4 should own in the upgrade rounds: everything in `server/src/`, `src/net/`, the connection states in `src/ui/online.ts`, and the render lifecycle in `src/core/engine.ts` and `src/core/postfx.ts` (dispose, quality tiers, FPS governor), plus the build and asset-loading path. I would also own a headless test harness: the bot-only soak test for every online game and the GPU-object leak check, run before each merge.
