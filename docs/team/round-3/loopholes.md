# Round 3 — Loopholes

Branch `team3/loophole`, based on `000a624`. A loophole here is any way to get a
result you did not earn, or to spoil the game for others.

**How they were found.** Three tools, all run on this branch only (my server on port 3031):

| Tool | What it does | Where |
|---|---|---|
| Offline exploit sweep | The real game modules run headless (jsdom + virtual clock, ~0.3 s a match). 33 games x 15 "lazy" policies = 495 cells of 6 matches, then 20–40 matches for every suspect. Policies: stand still, walk into a wall/corner, stand in the centre, mash a button every frame, jump every frame. | scratch only (not in the repo; it is the gamer's round-2 harness plus my policies) |
| `scripts/loophole-online.mjs` | Socket.io clients acting as cheaters against a running server. | repo |
| `scripts/loophole-sim.mjs` | Steps the server's own simulation directly. | repo |
| `scripts/qa/flow-loopholes.mjs` | A real browser plays each trick. Run on the base build and on this build. | repo |

**Reading the numbers.** Bot matches are random. With 30 matches a win rate moves
about ±9 points by luck alone (an untouched game gave 8/30, 17/30, 12/40 and 15/40 on
the same policy). Only large differences are claimed below. Everything is at
**normal** difficulty; hard and expert were not swept.

Severity: **A** game-breaking (wins or account lost with no skill) · **B** unfair · **C** minor.
"Ran" = proven by running it. "Read" = seen in the code, not run.

## 1. Fixed

| # | Sev | Loophole | Where | Repro (before the fix) | Proof | Fix |
|---|---|---|---|---|---|---|
| 1 | A | **A link with `?server=` steals and destroys the account.** The client sent the saved account token to whatever server the link named, then overwrote it with that server's answer. A player name made of markup from that server ran script on the game's page. Junk (`javascript:…`, `not a url`) was remembered for good. | `src/net/client.ts:63-71, 145-152` (base 26-30, 104-111); `src/ui/online.ts:314, 540, 591` | Open `https://<game>/?server=https://<other server>` and tap PLAY ONLINE. | Ran. `flow-loopholes.mjs door` with a throw-away hostile server: before, 8 of 13 checks failed (token received by the other server, real token replaced, 2 script runs, account gone when back home). After: 13/13. | `3bf396d` one token per server, only http(s), no rename at home, a warning with one tap back (`src/main.ts:163`). `9ca743c` names are text. |
| 2 | A | **Floor Is Lava: jump on every landing and never touch the floor.** "Grounded" was also true over a hole and time over a hole reset in the air. | `src/game/games/lavafloor.ts:160-172, 355-362` | Stand still, press jump every frame. | Ran. Headless: 5–6 wins of 6, in the air 89–95 % of the match, never melted. After: 0 wins in 80; the normal script 21/40 before, 20/40 after. Browser check fails on base, passes now. | `0a4d7d6` one hop off a hole, then you need real stone. |
| 3 | A | **Musical Chairs: drumming RUN sits you in 0 seconds.** RUN and SIT are the same key and the same spot on the screen. | `src/game/games/musicalchairs.ts:56-63` (was `ability()` at 541) | Mash Space for the whole match. | Ran. 5–6 wins of 6. After: 21/60, the same as an honest 0.8 s reaction (12/30). A 0.5 s reaction still wins 22/30. | `7c71c61` a runner still dashing when the music stops skids up to 1 s, player and bots alike. **This is the fix closest to a rule change** — please look at it. The how-to tip says it. |
| 4 | A | **Dodge Brawl: drumming CATCH catches every throw.** A tap with no ball coming cost nothing. | `src/game/games/dodgeball.ts:39-45` | Never move, tap CATCH every frame. | Ran. 18 team wins of 20, no life lost in 20 of 20. After: 8/20 (an idle player gets 5/20 from the partner bot), a life lost in 19 of 20. | `7c71c61` a tap on the dark button is a 0.7 s fumble. A tap when it lights up is unchanged. |
| 5 | A | **Laser Dodge: the corners and the hub are never hit — offline and online.** The beam was 0.95 x half long on a square floor; `r > half` and `r < 1` were skipped. | `src/game/games/dodge.ts:38-42, 350-362`; `server/src/freesim.ts:1066-1069`; `src/net/onlinefreeroam.ts:794` | Walk into any corner and wait. Or stand on the hub. | Ran. Offline: corner 6/6 wins, hub 5/6; after 0 of 80. Online (server sim): corner 12/12 survive, hub 12/12; after 0/12 and 0/12. | `96d8167` offline, `0f5dace` online (beam drawn to the wall too). |
| 6 | A | **Leaderboard: one account in two seats is paid twice.** | `server/src/rooms.ts:531-548` | Two tabs with the same token in one party, same 2v2 team. | Ran. One game gave `games=2 wins=2 xp=100`. After: `games=1 wins=0 xp=15`. | `f7693f1` one result per account per game; an account in more than one seat never gets the win. |
| 7 | A | **Leaderboard: a lost game is erased by leaving.** Leaving or closing the tab mid-game recorded nothing. | `server/src/rooms.ts:625-628` | Tap LEAVE (or close the tab) when you are about to lose. | Ran. `games=0` both ways. After: `games=1 wins=0`. Leaving in the countdown is still free (checked). | `52f47da` |
| 8 | B | **Ring Rumble: stand in the middle, nobody comes.** Bots only charged the rival nearest the rim. | `src/game/games/pushout.ts:25-39, 158-161` | Walk to the centre and stand. | Ran. 17 wins of 26, no life lost in 20 of 20. After: 15 of 60. | `d6ef12b` a hero who sits in the middle 3 s draws the bots. |
| 9 | B | **Gear Bash: the hub was skipped by the bars.** | `src/game/games/pushout.ts:29, 196-209` | Stand on the hub. | Ran (browser check: r = 0.24 allowed before, pushed to 2.6 now). | `d6ef12b` the hub is a solid post. See open item 14 for what is left. |
| 10 | B | **Hold Space = auto-masher.** Key auto-repeat queued an action on every repeat. | `src/core/input.ts:134-136` | Hold Space in Olympic Sprint. | Ran. 41 actions from one held key; now 1. | `61c3d2b` |
| 11 | B | **Invisible, zalgo and look-alike names; Arabic rename ignored.** | `server/src/accounts.ts:121-134, 145` | Sign in as `ㅤㅤㅤㅤ` (Hangul fillers), 15 stacked marks, or full-width `Ａｄｍｉｎ`. | Ran. All three kept before. After: `Basher1234`, 3 marks, `Admin`. Arabic and Arabic with harakat still pass; rename to an Arabic name now works. | `8fd81ff` |
| 12 | C | **Daily streak typed into storage.** | `src/data/daily.ts:15, 27-34` | `localStorage['ba-daily'] = '{"lastDone":"<today>","streak":1e999}'` | Ran. The title card showed 9999, -5, 7.5 and Infinity. After: capped at 3660, whole, never negative. | `7c265a5` Only a clamp: see open item 19. |

## 2. Open — proven, not fixed

| # | Sev | Loophole | Where | Repro | Proof | Proposed fix · owner |
|---|---|---|---|---|---|---|
| 13 | A | **Leaderboard wins can be farmed.** A win against your own idle tabs, or against bots only, counts the same as a win against people. | `server/src/rooms.ts:549` (`recordResult`), `server/src/accounts.ts:171` | (a) One phone + three idle tabs in a party. (b) Quick Play alone. | Ran. (a) game won in 6 s, `wins=1`, on the top-10 board. (b) a solo game with 3 bots is recorded (`games=1`). | Count a ranked win only when at least two different accounts sent real input in that game; keep "vs bots" as a separate number; ignore games shorter than ~15 s. · ONLINE developer |
| 14 | B | **Gear Bash: holding the centre still wins.** | `src/game/games/pushout.ts:196-250` | Walk to the centre, walk back each time a bar moves you. | Ran. 20 of 26 before; 34 of 60 after the hub and camper fixes; with jump spam 22 of 30. The bars only push sideways near the hub and the how-to card itself says "Stay near the middle". | Teach bots to hop the bars (they never do; an idle bot is out in ~24 s). I tried it: the normal script fell from 6/30 to 2/30, so it rebalances the game and I did not ship it. · gameplay developer |
| 15 | B | **A stranger's TV can start your lobby.** Any socket that says `tv:true` can attach to a room by its code, force-start it and watch. | `server/src/rooms.ts:303` | `hello{tv:true}` → `tv:join CODE` → `room:start` | Ran. Attached and started the host's lobby. A room opened by the TV still starts from the TV (checked). | TV start only in a room the TV opened, or the host approves a screen. It is a design decision ("a TV watching the room may start"), so not changed. · ONLINE developer |
| 16 | B | **Room codes can be guessed.** 331,776 codes; the limit is per socket and sockets are free. | `server/src/index.ts:63` | 250 sockets from one machine. | Ran. 3000 guesses in 14 s (about 210 a second). With 12 open rooms a stranger lands in one about every 130 s. | A per-IP bucket for `room:join` / `tv:join` and a cap on sockets per IP; or 5–6 letter codes. · ONLINE developer |
| 17 | B | **Night Heist as the cop: hold up-left and win.** The cop walks from its spawn into the inner pillar and the robber bots walk into the net. | `src/game/games/maze.ts:27` | Hold up-left for the whole match when you are the cop. | Ran, small sample: 9 wins of 10 as cop (idle cop 2 of 7, other directions 2 of 6 to 2 of 10). As robber 0 wins every way. | Robber bots should stay out of reach of a cop that does not move. Not fixed: the role balance needs more than 10 matches to judge. · gameplay developer |
| 18 | B | **A turbo button still wins the tap games.** | `src/game/games/sprint.ts:25` | Tap every frame (script or turbo controller). | Ran. Olympic Sprint 4–5 wins of 6, Roller Rush Duo 4 of 6. The keyboard route is closed (#10); a script is not. | Tap games reward tap rate by design; anything more is a rule change. Report only. |
| 19 | C | **The daily streak is only on the device.** Changing the clock, playing on easy, or `?debug=1` all count. | `src/data/daily.ts`, `src/game/match.ts:376` | Set the clock forward one day, win again. | Read. | Skip the daily result when `?debug=1`; a real fix needs the server. · anyone |
| 20 | C | **Two accounts can show the same name.** | `server/src/accounts.ts` | Two players sign in as `TopPlayer`. | Ran. | Show the short account id next to the name on the leaderboard. · ONLINE developer |
| 21 | C | **Dodge Brawl: a player who never moves is never knocked out.** | `src/game/games/dodgeball.ts` | Stand still. | Ran. Survived 20 of 20 (lost 1–2 lives); the team still won 5–7 of 20. | Bots should aim at a target that stands still. · gameplay developer |

## 3. Seen in the code, not run

| # | Sev | What | Where | Proposed fix · owner |
|---|---|---|---|---|
| 22 | B | **Low frame rate is slow motion.** The frame step is capped at 0.05 s, so under 20 fps the offline game runs slower than real time and a human gets more time to react than the design gives. Throttling the tab's CPU does it on purpose. Offline only. | `src/core/engine.ts:208` | Run two or three sim steps per frame when the frame was long. · TESTER |
| 23 | C | **`__baProbe` is on for every player** (positions, scores, lives of all heroes), and `?debug=1` gives `__ba` with the engine, input and match. Offline only: the server never trusts the client for these. My own browser checks drive the game through `__ba`, which shows how much it opens. | `src/game/match.ts:81`, `src/main.ts` | Expose the probe only with `?debug=1`. · CONTROLS developer (match.ts) |
| 24 | C | **Two cooldowns use the wall clock**, not game time: the laser zap (0.8 s) and the falling-rock hit. In slow motion or a low frame rate they protect for longer in game time. | `src/game/games/dodge.ts:379`, `src/game/games/climb.ts:248` | Count them down with `dt`. · mine, not done |
| 25 | C | **Reactions are free text** up to 12 characters, shown on every screen and the TV. | `server/src/rooms.ts:579` | Allow only the emoji the client offers. · ONLINE developer |
| 26 | C | **No limit on sockets per address.** Each socket can start its own solo Quick Play, and each is a 30 Hz simulation. | `server/src/index.ts` | Cap connections per IP. Not measured: the machine is shared by six agents. · ONLINE developer |

## 4. Tried and found closed

All ran. Round 1's guard holds: garbage payloads on every event (socket and server stay up);
a fifth player; a guest starting the room or changing mode or game; joining a started
room; a second `hello` to swap accounts; 2000 inputs a second (the hero moved 7.5 u/s,
under the walking limit); a TV viewer queueing or opening a player room; markup and
5000-character names.

Offline: in all 33 games an idle player finished without errors, NaN or an unfinished
match, and came last almost everywhere. Walking into walls, standing in the centre and
jump spam gave no edge in the other 24 games.

Read only: taps during the countdown are thrown away (`match.ts`, `sprint.ts:140`);
the service worker is same-origin and network-first, so `?server=` cannot poison its
cache; `?room=` is checked against `[A-Z0-9]{3,8}` and shown as text; `?tv=` and
`?autoq=` change no trusted state. Volcano Rush "hold UP" wins 9 of 20 — already known
from round 2 and left alone.

## 5. Not tested

- No real phone. Everything ran in headless Chromium or in Node.
- The 21 online games were **not** swept with the lazy policies. Online, only Laser
  Dodge (sim) and Sinking Ship (sockets) were played. The offline holes in #2, #3, #4
  and #8 may have online twins in `freesim.ts` / `sim.ts` that I did not look for.
- 2v2 offline, hard and expert difficulty.
- Resize or rotate mid-match, backgrounding the tab, double scoring, and who is
  credited on the results screen.
- Server load from many sockets (#26) and a server restart in the middle of a series.
- #17 rests on 10 matches a cell.
- The `?server=` fix keeps the home token under the old key. A player who already
  used a second server through `?server=` starts a fresh account there once.

## 6. Run the checks

```
npm run build && (cd server && npm run build)
FORCE_GAME=pirate-2 PORT=3031 DATA_DIR=/tmp/throwaway node server/dist/index.js &
node scripts/loophole-online.mjs http://localhost:3031     # PASS / FAIL / OPEN
node scripts/loophole-sim.mjs                              # server sim, no server needed
QA_BASE=http://localhost:3031/ node scripts/qa/flow-loopholes.mjs   # browser, ~3 min
```

`OPEN` lines are the unfixed holes of section 2; they do not fail the run. A `FAIL`
means a fixed hole is open again. `flow-loopholes.mjs` is not in `scripts/qa/all.sh`
(the TESTER's file): add `flow-loopholes` to its step list to make it part of the suite.

## 7. Results on the final build

| Check | Result |
|---|---|
| `npm run build`, `cd server && npm run build` | clean |
| `scripts/qa/all.sh quick` (QA_BASE = my server on 3031) | all passed: flow-back 31/31, flow-storage 18/18, flow-input 37/37, flow-online 29/29, flow-misc 29/29, flow-sw 11/11 |
| `scripts/tv-socket-test.mjs` | 68 passed, 0 failed |
| `scripts/qa/flow-loopholes.mjs` | 40/40 in 186 s. On the base build the same sections failed: lava 1, chairs 2, catch 2, laser 2 (the hub check did not finish there), ring 3, keys 1, daily 4, door 8 |
| `scripts/loophole-online.mjs` | 22 passed, 0 failed, 5 open (#13 twice, #15, #16, #20) |
| `scripts/loophole-sim.mjs` | 3/3 (2 failed before the fix) |

Files changed outside my own area, each in its own small commit:
`src/net/client.ts`, `src/ui/online.ts`, `src/net/onlinefreeroam.ts`, `server/src/rooms.ts`
(two commits), `server/src/accounts.ts`, `server/src/freesim.ts` (ONLINE developer) and
`src/core/input.ts` (CONTROLS developer). The `client.ts` change is about 30 lines,
more than "a few": it is the account-theft fix (#1).
