# Round 1 — Balance & bots: measured results

Agent 1, branch `team/agent1`. Every number below comes from a match that was actually run.
Nothing here is estimated from code.

## 1. How it was measured

- **Offline harness** (`drive2.mjs`, headless Chromium, 390x780, virtual 60 fps clock, one browser at a
  time). The human is driven by a script; the other three players are the game's own bots.
  A build flag (`VITE_BALANCE_HOOK=1`) exposes the running game to the script so it can play with
  knowledge of the board. The flag is off in a normal build (checked: no `__baGame` in `dist/assets/*.js`).
- **Online runner** (`simrun.mjs`): steps the compiled server sim (`FreeSim`) directly at 30 Hz with one
  scripted human slot and three server bots. No sockets, no browser.
- "Before" = commit `b4e5f5a` (same harness, same scripts). "After" = head of `team/agent1`.
- Scripts used:
  - `idle` — never touches the controls.
  - `tiles` / `lava` — stand on a plank or tile until it is about to go, then step to a fresh neighbour.
  - `laser 0.15` — hops each beam, misjudges 15 % of them.
  - `hold w` — holds UP and nothing else. `climbdodge` — holds UP and sidesteps boulders.
  - `potato R` — passes the melon R seconds after getting it. `dbthrow` — picks up and throws.
  - `mazeplay` — as robber, walks to the cop and shines the torch; as cop, runs from the light.
  - `coins` — walks to the nearest gem or coin (no reaction delay, so stronger than most people).
  - `randwalk`, `loop N` — blind walkers used for the regression sweep.
- Rank = the human's place on the result screen (1–4). Length = game seconds on the virtual clock.
- Targets set for the round: idle player last, decent script wins about 30–40 % on normal, match 45–75 s.

## 2. Bot walking speed (goal 1)

Gem Grab, 21 s, 90th-percentile ground speed in units/s. The human (full stick) does 10.6.

| Difficulty | Before | After | After, as share of the human |
|---|---|---|---|
| Easy | 4.5–5.1 | 6.5–7.0 | 64 % |
| Normal | 5.8–6.2 | 7.3–7.7 | 71 % |
| Hard | 7.1–7.4 | 9.7–10.4 | 95 % |
| Expert | not run | 10.2–10.5 | 98 % |

Normal bots went from 56 % to 71 % of the human's speed. The step from normal to hard is large
because bots only sprint on hard and expert.

**Speed alone did not make the collecting games competitive.** The `coins` script on Gem Grab, normal:

| Build | Script's gems | Best bot | Script rank |
|---|---|---|---|
| Before | 39, 46, 41 | 17, 14, 18 | 1, 1, 1 |
| Speed fix only | 39, 36, 44, 34 | 14, 16, 12, 16 | 1, 1, 1, 1 |
| Speed fix + smarter loot bots (final) | 38, 33, 28, 33 | 15, 22, 20, 16 | 1, 1, 1, 1 |
| Final, hard | 24, 29 | 20, 19 | 1, 1 |
| Final, easy | 38, 31 | 18, 17 | 1, 1 |

Treasure Scramble, normal: before 42, 43 against 12, 18; final 31, 27 against 16, 23.
The gap narrowed from about 2.5 : 1 to about 1.7 : 1 on normal and 1.3 : 1 on hard, but the script
still wins every match. Idle human on Gem Grab after: 4 gems, last (bots 29 / 22 / 21).

## 3. Games changed — offline, before and after

Normal difficulty unless stated. "Wins" = matches where the human ranked 1st.

| Game | Script | Before: length, rank | After: length, rank | After: wins |
|---|---|---|---|---|
| Sinking Ship (pirate-2) | idle | 4.9 s, rank 4 | 7.9 s ×3, rank 4,4,4 | 0/3 |
| | `tiles` | 5.8–7.8 s, rank 1,1,1,1 (all bots out) | 35.2–60 s, rank 3,3,1,1,2,2,2,1 | 3/8 |
| | `tiles` easy | not run | 34.9–47.7 s, rank 2,1,4 | 1/3 |
| | `tiles` hard | not run | 33–43 s, rank 2,3,1 | 1/3 |
| Floor Is Lava (inferno-2) | idle | 10.2 s, rank 4 | 15.9–40.7 s, rank 4,4,4 | 0/3 |
| | `lava` | 7.7–18.7 s, rank 1,1,1,1 | 23.6–34.4 s, rank 1,2,1,2,2,4,2,2 | 2/8 |
| | `lava` easy | not run | 15.3–40.8 s, rank 2,1,1 | 2/3 |
| | `lava` hard | not run | 25.7–42.1 s, rank 2,1,1 | 2/3 |
| Laser Dodge (mech-2) | idle | 15.1 s, **rank 1** | 12.7–15 s, rank 4,4,4 | 0/3 |
| | `laser 0.15` | 10.8–14.6 s, rank 1,1,1,1 | 41.9–80.7 s, rank 3,1,4,1,2,1,1 | 4/7 |
| | `laser 0.15` easy | not run | 35.3–81 s, rank 2,3,1 | 1/3 |
| | `laser 0.15` hard | not run | 40.9–80.2 s, rank 1,2,4 | 1/3 |
| Night Heist (dune-4) | idle | 8.3–10 s, **rank 1** ×5 (as robber) | 60 s ×3, rank 4,4,4 (cop survives) | 0/3 |
| | `mazeplay` | 10–11.8 s, rank 1,1,1,1 | 9.5–60 s; rank 1 in 3 of 10 | 3/10 |
| Avalanche Run (frost-4) | idle | 60 s, rank 4 (best bot 38 m of 117) | 20.4–26.6 s, rank 4 ×4 (a bot summits) | 0/4 |
| | `hold w` | 13 s, **rank 1** | 16.1–28.7 s, rank 3,4,4,1,2,2,3,2 | 1/8 |
| | `hold w` easy / hard | 16.6 s rank 1 (expert) | easy rank 1,1; hard rank 4,3 | — |
| | `climbdodge` | 24.6 s, rank 1 | 17.4–24.3 s, rank 3,2,2 | 0/3 |
| Volcano Rush (inferno-4) | idle | not run | 23–48.5 s, rank 4,4,4 | 0/3 |
| | `hold w` | 26.1 s, **rank 1** | 22.5–39.7 s, rank 3,4,2,1,1,1,1,4 | 4/8 |
| | `climbdodge` | 29.4–37.9 s, rank 1,1,1 | 37.4–41.5 s, rank 3,2,2 | 0/3 |
| Watermelon Bomb (wild-3) | idle | 44.8 s, rank 4 | rank 4,4 | 0/2 |
| | `potato 0.5` | 33.2–35.8 s, rank 3,4,3 (11 study runs: never top 2) | 33.6–38.8 s, rank 2,4,1,3,2,4 | 1/6 |
| | `potato 0.9` | 39.3 s, rank 3 (`potato 0.8`) | 30–40 s, rank 1,2,1,1,4 | 3/5 |
| Dodge Brawl (sky-2) | idle | 76.9–77.4 s, rank 3,3 | 76.6 s, rank 3,3 | 0/2 |
| | `dbthrow` | 12.5–68.7 s, rank 4,4,3; own hits shown as 0 | 11–79 s, rank 4,3,1,3,1; hits shown (5, 2, 4) | 2/5 |
| Croc River Raft (sky-1) | `raftleft` (wipes out) | 50 s, **rank 1 "YOU WIN"** | 50 s, rank 4 "Wiped out" | 0/1 |
| The Great Escape (dune-3) | `loop 2` | 14.7–15.5 s, rank 4,4 (`loop 2`, `loop 3`) | 7.5–26.7 s, rank 4,4,4,4,4,1 | 1/6 |
| | idle | 20.7 s, rank 4 | 19.2–25.8 s, rank 4,4 | 0/2 |

Notes on the table:

- Sinking Ship tie-break was seen working: a bot that fell later than the human is listed above the human
  when both are out. Before, the human was ranked first while out (rows `loop 1.5` in the study appendix).
- Night Heist ends either inside 15 s or at the full 60 s; there is little in between. With the scripted
  robber the bot cop survived 5 of 8 matches. Robbers won at 12.3 s, 15.1 s and 33.9 s. In the 12.3 s match
  the human had not lit the cop and was ranked 3rd behind the two bots who had.
- Night Heist beam gain was tried at 0.5 (cop survived 5 of 7, idle robber lost 4 of 4), 0.75 (idle robber
  won again at 9–12 s) and 0.6 (kept).
- The Great Escape was not a target. The guard bot would have become faster with the speed fix, so its pace
  was pinned to the old value. Results are in the same range as before.

## 4. Online (server sim), before and after

Server bots have one skill level (normal).

| Game | Script | Before: length, rank | After: length, rank | After: wins |
|---|---|---|---|---|
| Sinking Ship | idle | 3.3–3.5 s, rank 2 ×4 | 39.2–43 s, rank 4 ×4 | 0/4 |
| | `tiles` | 3.5–4.5 s, rank 1 ×4 | 36.5–49.8 s, rank 3,1,1,3,2,2,1,3 | 3/8 |
| Laser Dodge | idle | 6.8–10.1 s, rank 2,1,1,2 | 28.4–47 s, rank 4 ×4 | 0/4 |
| | `laser` | 6.8–12.6 s, rank 2,1,1,1 | 41.5–74.1 s, rank 2,4,1,1,4,4,4,1 | 3/8 |
| Avalanche Run | hold UP | 28.8–38.7 s, rank 1 ×3 | 22.9–38.2 s, 1 win in 12 | 1/12 |
| | idle | not run | 23–29.1 s, rank 4,4 | 0/2 |
| Volcano Rush | hold UP | 23.9–47.4 s, rank 1 ×3 | 21.1–38.9 s, 10 wins in 20 | 10/20 |
| | idle | not run | 23.9–27.6 s, rank 4,4 | 0/2 |

An idle-player sweep of 15 other online games (frost-2, frost-3, inferno-3, wild-2, sky-3, mech-1, mech-3,
mech-4, pirate-1, pirate-3, classic-1 to classic-5) ran before and after with no crash. On Slip & Slide the
idle player went from rank 2,1,2,3 to rank 4,4,4,4. That sweep was run before the last two climb-only
server edits. Only the simulation was stepped: no real client was connected to the changed server.

## 5. Regression sweep, offline (bots walk faster everywhere)

One or two matches each, normal, after the change. None crashed or hung.

| Game | Script | After: length, rank | Before (study appendix) |
|---|---|---|---|
| Slip & Slide (frost-2) | idle / randwalk | 20.7 s rank 4 / 16.1–33 s rank 4,4 | 41 s rank 4 / 30.9 s rank 4 |
| Ring Rumble (classic-1) | idle / randwalk | 45.6 s rank 4 / 23.9–31.7 s rank 4,4 | walkers out at 33–61 s |
| Gear Bash (mech-1) | randwalk | 13.4–20.1 s, rank 4,4 | walkers out at 31–49 s |
| Treasure Scramble (pirate-3) | randwalk | 5 coins, rank 4 (bots 22/22/17; run before the loot-bot change) | 6 coins (bots 27/20/19) |
| Gem Grab (classic-2) | loop 2 | 9 gems, rank 4 (bots 24/20/18; run before the loot-bot change) | 8 gems (bots 31/21/16) |
| Paint Panic (classic-3) | randwalk / loop 3 | rank 1,1 / rank 1 (31, 30, 44 tiles) | random walker won before too |
| Mallet Mash (classic-5) | randwalk | 21 and 13 pts, rank 4,4 (bots 48–81) | 47 pts, rank 2 (bots 39–51) |
| Robot Rumble (mech-3) | randwalk | 37 pts, rank 3 | 30 pts, rank 4 |
| Snowball Smash (frost-3) | randwalk | 11 hits, rank 4 | 7 hits, rank 4 |
| Blast Zone (inferno-3) | idle | 58.2 s, rank 2 | 92.7 s, rank 2 |
| Wind Gauntlet (sky-3) | idle | 76 s, rank 4 | 78.2 s, rank 4 |
| Conveyor Chaos (mech-4) | idle | 38.5 s, rank 4 | not run idle |
| Rolling Logs (wild-2) | idle | 18.7 s, rank 4 | 23.3 s, rank 4 |

The blind walker is knocked out sooner in Slip & Slide, Ring Rumble and Gear Bash (13–33 s against
28–61 s before). Faster bots reach the walker more often. These three games were already rated too hard
for a weak player and are now a little harder.

## 6. Targets missed, and things not done

- **Match length 45–75 s**: roughly reached by Sinking Ship (35–60 s) and Laser Dodge (42–81 s).
  Not reached by Floor Is Lava (24–41 s; tiles break 1 s after a step and never come back, so the
  board runs out) or by the two climbs (16–42 s; the first summit ends the match).
- **Idle player last**: true in Sinking Ship, Floor Is Lava, Laser Dodge, both climbs, Watermelon Bomb,
  Night Heist (when the cop survives) and Gem Grab. Not true in Dodge Brawl (idle human still survives the
  clock, rank 3 of 4 in a 2 v 2) or Blast Zone (rank 2).
- **Holding UP on Volcano Rush** still wins about half the time (4 of 8 offline, 10 of 20 online; it was
  every time before). Bots take as many knocks as a player who never dodges.
- **Laser Dodge** `laser 0.15` won 4 of 7 on normal — above the 30–40 % target, small sample.
- **Paint Panic**: a random walker still wins. Not touched.
- **Collecting games**: the `coins` script still wins every match (section 2).
- **Raft pacing**: holding both paddles still wins in 20.7 s. Only the false "YOU WIN" was fixed.
- **Knock-back clamp** (`physics.ts`, study item G2): not changed. A soft clamp would change every
  free-roam game and needs its own tuning pass.
- **Dodge Brawl catch chance**: the new per-second roll was run (table above), but the catch rate itself
  was not counted separately.
- Hockey, kart, boat, sprint, musical chairs, foosball: not touched, not re-run.
- Nothing was tested on a real phone or over a real network connection.
