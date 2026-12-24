# Round 2 — online & TV: what was done and what was measured

Branch `team2/online`. Everything below was run on this branch's build
(`npm run build` + `cd server && npm run build`, both clean) against my own
server on port 3024. Browser runs are headless Chromium with software
rendering on a machine shared by six agents (load average 3–14 during the
runs, 2–5 FPS per page), so absolute times are pessimistic; every check was
written so that it does not depend on the frame rate.

## 1. "TV and phone agree on bot positions: FAIL, max diff 10.3" — not a real difference

The round-1 check read the positions of the TV page and then of a phone page
with two `evaluate` calls and required them to be within 8 units.

Measured on the merged round-1 build (before any change), TV + 2 phones, one
Ring Rumble game:

| what | result |
| --- | --- |
| server ticks received by both the TV and a phone | 375 |
| of those, ticks whose position arrays differ | **0** |
| `ack` in the TV's states | always 0 (the viewer copy), positions identical to the players' copies |
| what each page draws | a true server state (within 0.2 units of a tick it received), but 0–50 ticks behind its newest one |
| tick on screen, TV vs phone, at the moment of reading | up to ±34 ticks (about 1.1 s) apart |
| resulting position difference over 12 readings | 0.2 – 7.0 units |
| page frame rate / time per `evaluate` | 2.7 FPS / 250–500 ms |

So the TV shows the same game. The failure is capture timing: at 2–3 FPS the
two pages are read up to a second apart and each is itself a few hundred ms
behind. The viewer copy of every state carries the same positions as the
players' copies (the stale-input, tie and validation code of the merge does
not touch it).

Two things were still worth fixing:

* Remote heroes were interpolated by **arrival time**, so a bunch of late
  packets moved them unevenly and two devices never drew exactly the same
  thing. They are now drawn on the **server tick timeline**
  (`SnapBuffer` in `src/net/interp.ts`).
* The check itself. `scripts/tv-browser-test.mjs` now compares
  1. the state frames each device received, taken off its websocket, tick by
     tick (must be identical), and
  2. what each device draws against its own snapshots at the tick it reports
     drawing (must be the exact interpolation).

  Result on this branch: **515 shared ticks, 0 differ; worst deviation 0.000
  units over 30 reads**, while the pages were up to 17–34 ticks apart when
  read. Same result on hockey (550 ticks, 0 differ).

## 2. Reconnect to your seat

How it works: the server keeps the account token of every seat. A dropped
socket leaves the seat to a bot but keeps it reserved; a new connection that
says `hello{resume}` (the client does that while it is in a series, also after
a reload) gets the same seat in the same series back and is sent wherever the
series is right now (`match:start{resume}`, the countdown with the time left,
or the results). A series with nobody connected is kept 45 s. Leaving on
purpose gives the seat up. The phone keeps its screen during a drop, shows
"connection lost — your seat is being held", re-connects by itself (at once
when the page becomes visible again) and gives up after 25 s of awake time.

`scripts/reconnect-browser-test.mjs` (phone through a TCP proxy that can cut
or stall the link) — **27 / 27 passed**. Recovery times of the last run:

| scenario | time |
| --- | --- |
| 3 s drop mid-match: link back → playing again in the same seat | 0.8 s |
| 15 s "lock" (stalled link; the server had already given the seat to a bot): unlock → playing again | 0.5 s |
| refresh mid-match: reload started → match on screen, same seat, no tap | 1.1 s |
| drop while "Waiting for players…": link back → series on screen | 5.4 s (5 s of that is the normal bot-fill wait) |
| party: 2.5 s drop → friend playing again in their own seat | 1.3 s |
| party: friend refreshes → match on screen, same seat | 5.1 s |
| link dead for good → clean give-up with a message, PLAY ONLINE works after | 25.2 s |

The table is the run at load average 3. The same test under load 8–9 (the
last of them on the final build, again 27 / 27) gave 2.1 / 1.9 / 1.9 / 5.9 /
1.9 / 7.3 s and 0.8 / 1.1 / 3.0 / 5.4 / 2.7 / 8.4 s for the first six rows.

Quick Play can no longer hang: a drop in the queue re-queues after the
re-connect, and a watchdog repeats the request after 9 s without a start
(three times, then an error on the online home instead of waiting).

TV: a reloaded TV page re-attaches to the running series. Measured: page
script running 3.0 s after the navigation started, signed in at 3.03–3.34 s,
`match:start` received **13–313 ms** after sign-in; at socket level the TV
receives states again 32 ms after `tv:join`. (The 14–22 s until the picture is
back in the browser test is the software renderer building the 3D scene.)

## 3. Lag and feel

* `src/net/predict.ts`: your hero runs the server's movement step at the
  server's 30 Hz, one input per step; every state rewinds to the server
  position + velocity at `ack` and replays the unconfirmed inputs; the
  correction is eased out visually. Used by the pushout and free-roam
  controllers. The hockey paddle is compared with the position that was sent
  as input `ack` (before, it was pulled 15 % toward a value one round trip old).
* Your hero and the input stream run on real time, locked to the server tick
  clock, so the cosmetic KO slow-motion and slow frames no longer slow them.
* A small chip under the quit button shows the ping (green < 90 ms, yellow
  < 180 ms, red above / "weak signal" / "reconnecting…").

`scripts/lag-browser-test.mjs`, phone through a proxy adding 100 ms each way
(200 ms round trip) — **11 / 11 passed** on Ring Rumble and on Gem Grab
(free-roam controller):

| check | Ring Rumble | Gem Grab |
| --- | --- | --- |
| drawn hero moves after the key press / server echo arrives | 144 ms / 593 ms | 113 ms / 593 ms |
| lead of the drawn hero over the server's last word while running | 2.2 units at 6.3 u/s | 3.1 units at 4.0 u/s |
| reconciliation correction while running, median (max) | 0.004 (0.27) units | 0.008 (0.22) units |
| standing still: drawn hero vs server position | 0.019 units | 0.001 units |
| inputs per second during 0.4x slow-motion | 27.3 | 32.2 |
| lead during slow-motion vs normal | 3.2 vs 2.2 units | 3.6 vs 3.1 units |
| chip | "📶 217 ms" | "📶 163 ms" (still averaging in) |

(The 144 ms before the drawn hero moves is one frame of this 5 FPS browser.)
Hockey paddle with the same lag, checked by hand with a sampler: the drawn
paddle moves at once, the server follows about a round trip later, they end
equal, 0 direction reversals in 5 s.

## 4. TV phase 2

`scripts/tv-browser-test.mjs … full` (TV 1280x720 + 2 phones + a late third
phone, `FORCE_GAME=classic-1 BA_RESULTS_SEC=12`) — **35 / 35 passed**; the
short mode with the 4K check — **23 / 23** (run on hockey).

* The room code lasts: the room stays open during its series, returns to the
  lobby 30 s after the results (or at once with BACK TO PARTY ROOM; or straight
  into a rematch when everyone votes), and keeps its code for 90 s even when
  everybody dropped. Measured: TV back in its lobby with the same code 10.6 s
  after the vote (results time set to 12 s), all three players still listed,
  second series started from the same room.
* Late join: "Kid" joined by the code while game 1 was running, got "a game is
  being played — you jump in at the next one", the TV showed "KID JOINED", and
  from game 2 the TV's cards read `SARA, DAD, KID, ROLO 🤖`.
* Player names in TV banners and taunts: "SARA FELL!", "DAD IS OUT!", taunt
  bubble from the surviving rival.
* Phones mute their music while a TV is attached (the player's own setting
  comes back when it leaves) and show "📺 TV connected"; the match chip carries
  a 📺.
* Canvas cap: at a 3840x2160 viewport the 3D canvas buffer is 1920x1080 in TV
  mode (3840x2160 without it) and still fills the screen.

## Checks run

The final build is commit `ab3cd32` (it adds one field, `gameNum`, to
`match:start` on top of `c5daf4c`). Marked (f) = run on the final build,
(c) = run on `c5daf4c`.

| check | result |
| --- | --- |
| `node scripts/tv-socket-test.mjs` (f) | **119 passed, 0 failed** (68 from round 1 + 51 new: seat reclaim I/J/N, late join and TV re-attach K, room back to lobby L, ping M) |
| `node scripts/tv-browser-test.mjs <base> full` (c) | 35 / 35 |
| `node scripts/tv-browser-test.mjs <base> short` on hockey (f) | 23 / 23 |
| `node scripts/reconnect-browser-test.mjs <base>` (c) and (f) | 27 / 27 both times |
| `node scripts/lag-browser-test.mjs <base> 100` | 11 / 11 pushout (c); free-roam (f): 10 / 10 + 1 skipped, then 11 / 11 |
| `QA_BASE=http://localhost:3024/ scripts/qa/all.sh quick` | see below |

QA quick suite, two full runs:

* on commit `c5daf4c` (everything except the `gameNum` field added
  afterwards): **all 7 scripts passed, 155 / 155 flow checks**
  (back 31, storage 18, input 37, online 29, misc 29, service worker 11).
* on the final build: 6 of 7 scripts passed (118 / 118); `flow-input` aborted
  on a 30 s click timeout on `#startBtn` in the offline menus. Run alone
  three more times on the same build it gave 36 / 37 (an offline Gem Grab hero
  "stays put" check: it had moved 1.9 units, a bot shove), then **37 / 37
  twice**. Both failures are in offline menu / offline match code this branch
  does not touch, with the machine at load 5–11; I count them as flaky, but
  they did happen.

Screenshots of the runs: `/tmp/claude-0/s/691903547355/scratchpad/online/out/`
(`tv3/` full TV run, `rc2/` and `rc3/` reconnect, `tv-hockey/`, `lag1/`, `lag-free/`).

## Files outside my assignment that I touched

* `server/src/sim.ts`, `hockeysim.ts`, `freesim.ts` — structural only: a
  `takeSeat(slot, socketId)` method, and `sendState` also emits one copy with
  `ack: 0` for screens (so a TV keeps its picture when every player dropped).
  No tuning constant, no bot logic.
* `src/core/engine.ts` — three lines in `tierSpec()`: the 1920x1080 cap in TV mode.

## Not done / not verified

* **Floor Is Lava and Watermelon Bomb online: not started.** They need a
  server simulation each; I kept the time for verifying 1–4.
* Nothing was tried on a real phone, a real TV or a real mobile network —
  only headless Chromium with a proxy. The "lock" case is a stalled link plus
  a `visibilitychange` event, not a real locked phone.
* Recovery when the **server process** restarts is not covered (series live in
  memory): the phone re-connects, is told the series is gone and lands on the
  online home.
* Other players are not told when a seat is taken over by a bot or its owner
  returns (the score card keeps what it showed at the start of that game).
* A late joiner who arrives during a game waits in the party room without a
  view of the game.
* Prediction covers your own movement only. A shove from another hero is still
  seen one round trip late, then corrected smoothly (max correction seen: 0.29
  units). Jump stays a local arc as before.
* The 2v2 mode and the remaining free-roam mechanics (climb, throwfight,
  dodge, paint, mash, breaktiles) ran only through the socket test and the QA
  suite, not through the new browser tests.
* Old-server compatibility of the new client (no `resume` / `rooms2`
  features) was kept in the code paths but not run against a round-1 server.
