# Round 4 — the PLAY party

Branch `team4/party`. Picture: `party.png` (390x780 phone; top row English, bottom row Arabic:
finding players, card "GAME 2 OF 5", result of a game, podium, "are you still there?", no server).

## The flow as built

**Title screen**, top to bottom: `▶ PLAY` (`#playBtn`), `🎮 PICK A GAME` (`data-go="scrChar"`, the
old hero → world → game path, unchanged), `👥 PLAY WITH FRIENDS` (`#onlineBtn`), the daily card,
`LEADERBOARD`, (with `?debug=1`: `TUNING`,) `SETTINGS`, language. `QUICK PLAY` (`#quickBtn`),
`PLAY ONLINE` and the TV chip on the title are gone; WATCH ON TV is now a tile on the PLAY WITH
FRIENDS screen (`#btnTv`).

**PLAY** — one tap:

1. "FINDING PLAYERS…" (`#scrQueue`): four seats, the player's own hero in the first one, a
   `CHANGE HERO` strip (the search waits while it is open) and `CANCEL`. The hero is the last one
   chosen anywhere in the game (saved as `ba-hero`).
2. The client tries the game server for `ONLINE_TRY_MS` (2.2 s). Answered: matchmaking — up to 4
   real players, the server fills empty seats with bots after its usual 5 s wait. Not answered, not
   set up, or the connection drops while waiting: the three other seats fill with bots and the
   **same party starts offline. No message.** For the next 60 s PLAY skips the wait.
3. Five times: **HOW TO PLAY card** (`#scrSeries`: "GAME n OF 5", standings so far best-first, the
   existing move / goal / win / tip card, countdown; offline also `START NOW`) → the **game**
   (rules untouched) → **result** (`#scrResult`, over the victory parade: four rows in finishing
   order with `+10 / +6 / +3 / +1`).
4. **Podium** (`#scrOnlineOver`): top 3 on gold / silver / bronze steps with the existing podium
   art, the 4th in a row below, the player's own place in the title, then `PLAY AGAIN` and `HOME`.
   Online, PLAY AGAIN starts a new party with the same players once all of them tapped it; if only
   some did, they start without the others after 15 s (bots fill). Offline it searches again.

Online and offline use the **same screens** (`src/ui/online.ts`): the server's messages
(`series:next`, `party:result`, `series:end`) and the offline runner (`src/game/party.ts`) both
feed `showPartyCard / showPartyResult / showPartyPodium`.

**Friends and TV.** A party room plays the same 5-game party (`🎉 PARTY · 5 GAMES` is the default
in the host's list); the host may still pick one game, which is then a 1-game party: same card,
result and podium, XP for the game, not counted as a party on the leaderboard. Rooms return to
their lobby after the podium as before. The TV shows the card with the how-to lines and
standings, the result with the points, and a three-step podium with the 4th below.

**No server.** PLAY WITH FRIENDS, LEADERBOARD and `?tv=1` each show "ONLINE PLAY IS NOT SWITCHED
ON YET" (or "THE GAME SERVER IS NOT ANSWERING" when one is set up but silent — friends after
12 s with `CANCEL` on the way, TV after 6 s while it keeps trying, leaderboard after 6 s), a line
"You can still play: tap PLAY for a party of 5 games against bots", `PLAY` and `BACK`. No blank
QR square, no empty room code, no endless spinner.

**AFK.**

- In a game: no input at all for 20 s of live play → out. 8 s before that a prompt "ARE YOU STILL
  THERE? — TAP TO STAY" with a countdown; a tap on it or any stick / key / button input answers.
  The clock runs only while the hero is alive and the game accepts input: not in countdowns,
  cards, results, after a knock-out, or during the first-match coach. In games where standing
  still is legal for a while (`breaktiles`, `chase`, `maze`, `hotpotato`, `musicalchairs`) the
  limit is 40 s.
- A whole game (3 s or longer of live play) without a single input → the next card asks the same
  question; not answered before the card's countdown ends → out.
- Online (server, `afkSweep` in `server/src/rooms.ts`): the seat goes to a bot marked 🤖 with
  "playing for <name>", the points stay with the seat, the others see a short line, the removed
  player is put on the title with "You were away, so a bot took your seat. Tap PLAY to jump back
  in!" and is out of the room. A removed player gets no party on the record. A **disconnected**
  player is not idle: the existing reconnect window (seat hold) applies first, and coming back
  counts as a sign of life.
- Offline: the same rule ends the party with a "YOU WERE AWAY" screen (`PLAY` / `HOME`).
- PICK A GAME (practice) has no idle rule.

## Constants

Rules — one block, identical in `server/src/protocol.ts` and `src/net/protocol.ts` (KEEP IN SYNC):

| Name | Value | Meaning |
|---|---|---|
| `PARTY_GAMES` | 5 | games in a party |
| `PARTY_POINTS` | 10, 6, 3, 1 | points for 1st … 4th (2v2: winning team 10 each, the other 6) |
| `PARTY_MAX_PER_WORLD` | 2 | games from one world in a party |
| `PARTY_XP` | 60, 40, 25, 15 | XP bonus by final place, added to the party points |
| `AFK_IDLE_SEC` / `AFK_IDLE_SLOW_SEC` | 20 / 40 | idle limit / in the "waiting is legal" mechanics |
| `AFK_WARN_SEC` | 8 | the prompt comes this long before the limit |
| `AFK_MIN_ACTIVE_SEC` | 3 | a game shorter than this is never held against a player |

Tie-break (`rankParty`): points, then more 1st places, then the better finish in the last game.
A leaderboard / streak "win" is first place of a 5-game party only.

Client timings (`src/data/party.ts`): `CARD_SEC` 8, `RESULT_SEC` 6 (the parade), `ONLINE_TRY_MS`
2200. Server knobs (env): `BA_CARD_SEC` 8, `BA_GAME_RESULT_SEC` 5, `BA_AFK_SEC` 20 (0 = off, for
tests whose players never touch the controls), `BA_REMATCH_WAIT_SEC` 15.

Game pool: offline all 33 games (a first-time player opens with an easy starter game on Easy);
online the server's catalog (21). Both use `pickPartyGames`.

## Verified by running

All in headless Chromium / Node on one machine, final build, own servers.

- `node scripts/party-socket-test.mjs` — **94 / 94** (full, about 9 min), and `fast` **44 / 44** on
  the last commit. Pure rules (picking, points, ties); full parties with 1, 2 and 4 simulated
  humans on real games (5 cards / games / results, no repeats, at most 2 per world, 10 / 6 / 3 / 1
  per game, totals 100, podium order, XP by place, leaderboard win for first place only); AFK in a
  game (prompt, answer, removal, bot keeps the points, "playing for"), the question on the card,
  drop + reconnect against the idle rule, PLAY AGAIN (all tap / only one taps), host-picked single
  game, 2v2.
- `node scripts/tv-socket-test.mjs` — **119 / 119** (one expectation changed: a resume during the
  now 8 s card may report up to 7 s left; its servers run with `BA_AFK_SEC=0`).
- `node scripts/qa/flow-party.mjs` (new, part of `all.sh`) — **179 / 179**. Title order; PLAY with
  a silent server → party against bots (seats full after about 3.5 s, first card after about 4 s,
  0 dialogs or messages); PLAY with no server set up (about 1.8 s); PLAY WITH FRIENDS /
  LEADERBOARD / TV with no server in English and Arabic, 0 page errors, 0 failed requests; a full
  offline party of 5 games to the podium (points add up to 100, order by the rules), PLAY AGAIN,
  HOME; a short Arabic run with right-to-left and "no Latin words left" checks on every new
  screen; the offline idle rule; PLAY against a real server, result, card 2, AFK prompt and
  removal banner, a friends room party, a host-picked game to its podium, PLAY AGAIN.
- `QA_BASE=http://localhost:3042/ scripts/qa/all.sh quick` — flow-back 38/38, flow-storage 18/18,
  flow-input 122/122, flow-online 30/30, flow-party 179/179, flow-misc 29/29, flow-sw 11/11,
  flow-phone 30/30, **layout 28/33**. The layout failures are "head x clock" overlaps of a few
  pixels in the in-match HUD (frost-4, inferno-4, sky-4 and two more that change from run to
  run). The same check fails the same way on an untouched build of 49a1e22 (4 of the 5 games
  tried), so it does not come from this branch; the HUD is not part of this work.
- `scripts/lag-browser-test.mjs` 10/10, `scripts/reconnect-browser-test.mjs` 26/26 (a drop while
  finding players → party against bots 1.1 s later), `scripts/tv-browser-test.mjs` short 23/23 and
  full 35/36 (TV card "GAME 1 OF 5", podium, PLAY AGAIN vote, room back in its lobby; the one
  miss is "same game after a TV reload", which had no shared ticks left because the forced game
  ended during the 15 s reload — it passes in short mode with a long game). Servers for these
  three need `BA_AFK_SEC=0`: nobody touches the phones in them.
- Existing tests changed for the new buttons: `flow-back`, `flow-input`, `flow-online`, the three
  browser tests above. `flow-phone` and the reconnect test now tap the ask-first ✕ twice (that
  step failed before this round too).

## Not done / not verified

- In the browser, the "whole game without input → question on the next card" case of the
  **offline** party is checked by setting the runner's flag by hand (the in-game rule removes an
  idle player first in any game longer than 20 s); the server side of it is covered by the
  socket test.
- Offline team / co-op games pay 10 / 6 / 3 / 1 by the order the game's own ranking gives; the
  server pays 2v2 as 10 / 6 per team. Offline parties give no XP and no leaderboard entry
  (accounts live on the server).
- The how-to card (`.htCard`, older CSS) is 6 px wider than a 390 px phone inside the padded
  card screen; left alone because the title / card layout CSS belongs to MOBILE FIT this round.
- With the test-only `FORCE_GAME` switch the card still names the drawn game while the forced
  game is played (as before this round).
- Real phones, real networks and a real TV were not used. The Arabic TV party screens (card,
  result, podium) were not looked at; only the Arabic TV no-server screen was.
- Not measured: FPS on a phone. The idle watch is one clock read per frame and a few passive
  listeners; the party screens are DOM only.
- `scripts/qa/all.sh merged` / `full` (sweep, games, gpu-leak, size) were not run.

## Files outside the assignment

`src/net/client.ts` (new callbacks and `afkHere()`, additive), `server/src/sim.ts`,
`server/src/hockeysim.ts`, `server/src/freesim.ts` (`isOut(slot)` read-only accessor),
`server/src/index.ts` (feature flag + one handler, in the middle), `src/ui/styles.css` (two
blocks marked `PARTY (round 4)`), `scripts/qa/lib.mjs` (`proxy` option of `newPage`),
`scripts/qa/flow-phone.mjs` (one line: the second ✕ tap), and the test scripts named above.
