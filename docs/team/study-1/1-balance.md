# Agent 1 — Balance & Bots report (study round, read-only)

Scope: for each of the 33 mini-games, why it is too easy to win or too easy to lose against bots, and which
numbers to change to make it fair and fun without changing the rules.

Nothing under `/home/user/Game` was edited, built or committed. Working files: `/tmp/claude-0/s/691903547355/scratchpad/agent1/`.

## 1. Headline

Out of 33 games, **1 is well balanced today (Roller Rush Duo)**. The other 32 fall into five groups (Olympic Sprint sits in two):

| Group | Games | What happens today |
|---|---|---|
| A. Bots cannot play the game, so the match ends in 5–16 s | Floor Is Lava, Sinking Ship, Laser Dodge, Night Heist, Great Escape | Measured match lengths: 4.6–7.6 s, 5.8–15.3 s, 9.2–15.7 s, 8.3–10 s, 14.7–20.7 s |
| B. Holding one input wins | Avalanche Run, Volcano Rush, Croc River Raft, Olympic Sprint (keyboard), Race Kart (half-stick) | Hold UP wins the climb in 13 s (16.6 s on EXPERT); hold both paddles wins the raft in 23.8 s; hold Space wins the sprint in 9.3 s |
| C. Bots never lose a life, the human wins every tie | Ring Rumble, Gear Bash, Wind Gauntlet, Conveyor Chaos, Slip & Slide | In 16 runs (23–78 s each) the 48 bots lost 5 lives in total. Zero falls = win by seat order, one fall = last place |
| D. Bots are slow, aimless or slow to react | Gem Grab, Treasure Scramble, Paint Panic, Mallet Mash, Robot Rumble, 4 throw-fights, both hockeys (easy/normal), Musical Chairs, River Rush (est.) | A random walker won Paint Panic on EXPERT. An AFK player finished 1st or 2nd in 6 of 6 HP throw-fights (won 3). A 0.4–0.6 s reactor won Musical Chairs 4 of 4 |
| E. Stacked against the human | Watermelon Bomb, Dodge Brawl, Olympic Sprint (touch), Rolling Logs, Foot Brawl | Watermelon: 0 top-2 finishes in 11 runs with a fast passer. Dodge Brawl: 0 wins in 4 runs on normal/hard when throwing |

Three shared causes explain most of it (section 3): bot walking speed is 57 % of the human's on normal, every
knock-back is clamped to walking speed one frame later, and every tie is given to the human.

## 2. Method — what was run and what was only read

**Read in full:** `src/data/maps.ts`, `src/game/context.ts`, `match.ts`, `freeroam.ts`, `physics.ts`, `hazards.ts`,
`ultimates.ts`, `powerups.ts`, `chaos.ts`, `src/core/tuning.ts`, `src/data/surfaces.ts`, and the game-logic sections of
22 of the 23 modules in `src/game/games/` (scenery builders skipped; `race.ts` is used by none of the 33 games and was
not read). `player.ts`, `world.ts` and `input.ts` were read only where cited.

**Run:** 141 complete offline matches with my own driver
`/tmp/claude-0/s/691903547355/scratchpad/agent1/drive.mjs`, plus 1 control run with the stock `play.mjs`.

- The driver replaces `performance.now`, `requestAnimationFrame`, `setTimeout/setInterval` with a virtual 60 fps clock
  and turns WebGL draw calls into no-ops. Game logic is untouched and runs with dt = 1/60 s, as on a real phone, at
  3–5x real time. A 60 s match takes about 15 s and little CPU.
- Input comes from a small in-page "policy" called once per virtual frame, so tap rates and reaction times are in
  game seconds. Policies: `idle` (AFK), `hold w`, `randwalk` (random cardinal direction every 0.8 s + ability),
  `randjump`, `loop` (runs a square), `mash N` Hz, `holdspace`, `chairs R` (taps SIT R seconds after the cue),
  `potato R` (passes every R seconds), `speedbtn`, `kartpwm D` (SPEED + part-tilted steer), `raftboth`, `raftleft`,
  `coaster`, `sprint N`, `dbthrow`, `foos`.
- Control: stock driver, real clock, Floor Is Lava idle: match over after about 5 s of game clock (harness: 5.8–15.3 s).
  Same conclusion.

**Limits, stated plainly:**

- Policies cannot see game state (the module is not exposed), so they cannot aim, steer a river or chase a pickup.
  A result where a crude policy **wins** is strong evidence of "too easy". A result where it **loses** only bounds
  the game from below. Where I say "est." the number comes from the code, not from a run.
- The hero was always Zap (first in the roster: fastest, +2.5 % speed, weakest shove).
- 1–11 runs per game: enough to see 5-second matches and 0-for-11 streaks, not enough for win rates to ±5 %.
- Online play was not tested. 21 games have a separate server simulation with its own copy of the bot code
  (`server/src/freesim.ts:1052`, `hockeysim.ts:186`, `sim.ts:273`), so every number below must be mirrored there.

Raw logs: `/tmp/claude-0/s/691903547355/scratchpad/agent1/results1.log`, `results2.log`, `results3.log`. Full run table in section 8.

## 3. Cross-cutting findings (fix these first — each one moves many games)

### G1. Bots walk at 57 % of the human's speed on normal — S effort, medium risk
- Evidence (code + numeric check): `freeroam.ts:71-75` multiplies the bot's stick by `diff.cap` (0.5 / 0.66 / 0.82 / 0.95,
  `context.ts:27-32`) and only lets bots sprint when `cap > 0.85`. The human always sprints (`freeroam.ts:47`: stick > 0.9,
  and a keyboard is always 1.0). On the default "metal" surface speed settles at 66.5 % of `topSpeed × input`
  (`physics.ts:39,59-69`). Simulated steady state at 60 fps: human 10.36 u/s; bots 4.50 / 5.94 / 7.38 / 9.84 u/s =
  **43 % / 57 % / 71 % / 95 %**. On ice the clamp hides it: 87 % at easy, normal and hard alike.
- Effect: 22 games move bots through `botMove`; about 14 of them (collect, paint, mash, throw-fight ammo, tiles that
  break under slow feet, chase, maze, climb on lava) are decided by this one multiplier.
- Proposal: `freeroam.ts:71` `ctx.diff.cap * TUNING.botScale` → `(0.45 + ctx.diff.cap * 0.6) * TUNING.botScale`
  (easy 0.75, normal 0.85, hard 0.94, expert 1.0) and `freeroam.ts:75` sprint when `cap > 0.9` (hard and expert).
  New ratios ≈ 65 % / 74 % / 94 % / 100 %. Do it in `freeroam.ts`, not in the `DIFFICULTY` table, because `cap` also
  drives the coaster, sprint, foosball and hockey, which must not move.
- Risk: chase and Slip & Slide get harder, so retune them in the same change (rows dune-3, frost-2).

### G2. Every knock-back is clamped to walking speed the next frame — M effort, medium risk
- Evidence (code): `physics.ts:64-69` clamps total horizontal speed to `topSpeed` (14–16 u/s) every step. Shoves
  (`freeroam.ts:107-113`), ultimates (34–40, `ultimates.ts:50-70`), rollers +30, geysers +26, logs +34, climb rocks +30,
  fireballs +44, gear arms: all become ≤ 16 u/s and on metal die in 0.25 s (≈ 3.6 units of travel).
- Evidence (runs): Ring Rumble ×3 and Gear Bash ×3: 18 bots, 1 life lost in total. Nobody is ever pushed off.
- Proposal: soft clamp. Replace the hard clamp with "bleed the excess": if `sp > cap`, scale by
  `max(cap / sp, 1 - 6 * dt)`. A 34 u/s shove then travels ≈ 8–9 units instead of 3.6. Mirror in `server/src/freesim.ts`.
- Risk: touches all free-roam games; needs a harness pass on every one.

### G3. The human wins every tie — S effort, low risk
- Evidence (code): `freeroam.ts:142-144` `rankBy` is a stable sort and the human is index 0. Same pattern in
  `hockey.ts:154`, `foosball.ts:401` (`>=`), `coaster.ts:307` (`>=`), `dodgeball.ts:251` (`>=`).
- Evidence (runs): Sinking Ship `loop 2.5` and `loop 1.5`: all four players OUT, result screen "🏆 YOU WIN!".
  Hockey easy, idle: AFK human ranked 2nd above two bots that died earlier. Classic-4 hard, idle: human OUT, ranked 2nd.
- Proposal: add elimination order as the second sort key everywhere (Floor Is Lava already does it with `_outAt`),
  then show "DRAW" when still equal. Mario Party treats a timeout tie as a draw, never as a win for player 1.

### G4. Difficulty does nothing, or works backwards, in 11 games — M effort, low risk
- No `ctx.diff` use at all: Race Kart, River Rush, Croc River Raft, Watermelon Bomb, Musical Chairs.
- Speed only (bot timing fixed): Floor Is Lava (`lavafloor.ts:230`), Great Escape (`chase.ts:389`), Night Heist.
- Backwards: Laser Dodge — expert bots died faster (9.2 s) than easy bots (13.2 s) because `dodge.ts:153` packs
  better bots closer to the centre, where the beams linger.
- Cliff: hockey. AFK-human test, bot points left when the human hit 0: easy 2/0/0 (two bots died *before* the AFK
  human), normal 9/2/1, hard 10/10/9, expert 10/10/10.
- Proposal: per-game rows below; each takes one or two constants scaled by `cap` or `lapse`.

### G5. Keyboard and button gaps that change who wins — S effort, low risk (shared with the controls agent)
- `input.ts:75` Space has no `e.repeat` guard. Holding Space = 22 taps/s in Olympic Sprint (run: gold in 9.30 s).
- No key for: SPEED (kart `kart.ts:763`, boat `boat.ts:1126`), raft paddles, sprint PUNCH/DASH, dodgeball
  THROW/CATCH/DODGE, foosball WIDEN, coaster SWITCH/USE. A keyboard player cannot boost in the two races.
- `input.ts:90` sets `ax = kx, ay = ky` unnormalised: a diagonal on keys is 41 % more input, which on metal is
  41 % more speed (0.94 vs 0.665 of top speed).

### G6. Frame-rate-dependent numbers — S effort, low risk
- `kart.ts:499` kerb scrub ×0.92 **per frame**, `boat.ts:764` bank scrub ×0.86 per frame, `raft.ts:459` ×0.9 per frame,
  `dodgeball.ts:424` catch roll per frame, sand drift `physics.ts:53-56` per frame, `boat.ts:878` pad cooldown −0.016
  per frame. A 30 fps phone and a 120 Hz phone play different games. Convert to `Math.pow(k, dt)` / `dt * rate`.

## 4. All 33 games

Verdict key: **too easy** / **fair** / **too hard** / **random**. "Run" = measured with the harness; "code" = read only.
"cur → new" are the exact constants. G1/G2/G3 refer to section 3. Effort is S unless noted.

| # | id | Name | Mechanic | Verdict | Why (evidence, file:line) | Proposed tuning (current → new) |
|---|---|---|---|---|---|---|
| 1 | frost-1 | Ice Hockey Brawl | goal | **too easy** on easy/normal, **too hard** on hard/expert; long | Run: AFK human out at 47 s on normal with bots on 9/2/1 pts; on easy two bots died before the AFK human; hard 10/10/9, expert 10/10/10. Bots re-aim once per `lapse..2×lapse` (`hockey.ts:206`) at the puck's *current* position, not its arrival point (`:219-222`), paddle × `cap` (`:226`). Clock 120 s (`:42`). | `:206` retarget `lapse + rand×lapse` (0.38–0.76 s normal) → `0.14 + lapse×0.55 + rand×lapse×0.45` (0.47–0.74 / 0.35–0.52 / 0.24–0.32 / 0.18–0.22). `:222` add deliberate miss, chance `err×0.9` (27/16/7/3 %), offset ±0.22. `:226` `×cap` → `×(0.6+cap×0.4)`. `:42` 120 → 90 s. G3. Mirror `server/src/hockeysim.ts`. |
| 2 | frost-2 | Slip & Slide | icepush | **too hard** | Run ×3: human out at 27–41 s, 9 bots lost 1 life in total. All bots rush the ⚡ box every 10 s (`icepush.ts:160-162`); the grabber freezes the other three for 3 s (`:119`) and frozen players keep sliding on ice. Bot speed on ice is 87 % of human at every level below expert (G1 note). | `:119` stun 3 → 1.8 s. `:160` box chase 100 % → `0.25 + cap×0.35` per retarget (42/48/54/58 %). `:40` 120 → 90 s. G2, G3. |
| 3 | frost-3 | Snowball Smash | throwfight | **too easy** (code, est.) | Run: bots score 11–25 hits in 100 s (avg ≈ 20); my blind walkers scored 2–7. Code: a holding bot stands still (`throwfight.ts:391`) and throws on a 50 % roll per retarget (`:389`); human throw auto-aims with ±0.08 rad (`:267`) and moves 1.74× faster (G1). Est. human 40+ hits. | `:391` stand still → strafe 8 units sideways. `:389` 0.5 → `0.3 + cap×0.5`. `:191` zap freeze 3 → 2 s. G1. Clock 100 s unchanged (stated rule). |
| 4 | frost-4 | Avalanche Run | climb | **too easy**, too short | Run: `hold w` wins in 13.0 s (normal) and 16.6 s (expert); bots at 77/32/20 m of 117. With the human AFK the best bot climbed 38 m in the full 60 s. Bots turn back for the freeze box on a `cap×0.5` roll (`climb.ts:386`) and only sidestep rocks within 14 units (`:379`). | `:19` CLIMB_PACE 0.7 → 0.45. `:312` rock gap `1.3−0.6p` (min 0.55) → `1.0−0.5p` (min 0.45). `:386` box chance `cap×0.5` → `cap×0.25`, and only if the box is ahead. `:379` look-ahead 14 → 20, width 5 → 6. Target: summit in 30–40 s. |
| 5 | inferno-1 | Lava Hockey | goal | same as #1 | Same module, no hazards (`maps.ts:138` `[]`). The blurb "the ember puck burns" has no mechanic behind it. | Same as #1. |
| 6 | inferno-2 | Floor Is Lava | lavafloor | **too easy**, far too short | Run ×7 (+1 stock-driver run): match 5.8–15.3 s (clock is 75 s). Random jumper won 3 of 3 on normal, lost 1 on hard. Bots need 1.12 s to cross a 6.67-unit tile at 5.94 u/s with 1.3 s allowed, and re-plan every 0.25–0.45 s at every difficulty (`lavafloor.ts:230`). 81 tiles are eaten at ≈ 4 per second. | `:16` N 9 → 11 (121 tiles). `:230` retarget → `0.15 + lapse×0.4 + rand×0.2`. `:236` escape-route weight 1.2 → 2.0. `:245` hop chance `dt×4` → `dt×(2+cap×6)`. G1. BREAK_TIME 1.0 s unchanged (stated rule). Target 30–45 s. |
| 7 | inferno-3 | Blast Zone | throwfight | **random** | Run: AFK human finished 2nd with 38 HP (normal) and 1st with 41 HP (hard). Bots throw only at the nearest rival (`throwfight.ts:381-386`) and fight each other mid-arena; bombs also hurt neighbours (`:290-305`). | `:381` target nearest → 60 % nearest, 40 % highest-HP rival. `:391` holder with nobody in range walks to the target instead of standing. `:389` range gate `half×1.2` (36) → 30 (bomb range). G1. |
| 8 | inferno-4 | Volcano Rush | climb | **too easy**, short | Run: `hold w` wins in 26.1 s (normal), 19.3 s (expert); bots at 36–72 m. On metal bots climb at 57 % of human speed (G1). Rock and fireball knock-back is clamped (G2). | As #4 (`:312` volcano 1.8 → 1.4, min 1.0 → 0.8) + G1. `:162` guardian aims at the leader 50 % → 70 %. `:200` throw gap 2.3–3.9 → 1.8–3.0 s. |
| 9 | dune-1 | Race Kart | kart | **too easy** with a part-tilted stick, **too hard** with digital steering | Run: bots do 3–5 laps in 60 s. Human: AFK 2, SPEED only 3, SPEED + full left 1, + full right 2 (all last); SPEED + half-right duty 0.5 = **10 laps**, duty 0.6 = 5 (won both). Cause: `kart.ts:487` auto-curve lags the tangent by ≈ 37° at boost speed so every kart drifts onto the outer kerb, where `:499` multiplies speed by 0.92 every frame (≈ 31 % of target speed). Bots steer randomly unless an item is within 16 (`:516-530`). No difficulty, no SPEED key. | `:499` `×0.92`/frame → `×Math.pow(0.3, dt)`. `:33` AUTOCURVE 2.0 → 3.2 plus a lane-hold term. `:516` bots hold their lane when no item is near. `:532` bot boost 0.65 → `0.5 + cap×0.35`. `:106` pace 0.92–1.08 → bots 0.96–1.04, human 1.0. Add a SPEED key. M effort. |
| 10 | dune-2 | Musical Chairs | musicalchairs | **too easy**, short | Run ×9 non-AFK: reaction 0.4 s → 1st, 1st; 0.5 → 2nd; 0.6 → 1st, 1st (hard); 0.8 → 2nd; 1.0 → 2nd, 2nd. Never below 2nd. Match 21–27 s. Bots react in a fixed 0.25–1.35 s (`musicalchairs.ts:146`), no difficulty. A seat is reserved the instant you tap (`:424-439`), so position and RUN do not matter. | `:146` `0.25 + rand×1.1` → `0.15 + rand×(1.3 − cap×0.68)` (window 0.96 / 0.85 / 0.74 / 0.65 s). For a 0.55 s reactor the three-round win chance goes from ≈ 66 % to ≈ 37 % on normal (formula, ignores HIT/STUN). `:114` song 4–9 s → 6–12 s (match ≈ 35 s). |
| 11 | dune-3 | The Great Escape | chase | **too hard** as a new escaper, **too easy** as guard; short | Run ×5 as escaper: caught first every time (2.7–4.3 s), all three caught by 14.7–20.7 s (clock 55 s). Run as guard (expert): a blind square loop caught all three in 31 s. `chase.ts:366` strict `<` picks the first of the equidistant runners = the human; reach is 9.2 units (`:28`); grace 1.6 s (`:98`). | `:98` grace 1.6 → 3.0 s. `:366` break ties randomly. `:28` CATCH_R 9.2 → 7.4. `:26` GUARD_SPEED 1.4 → 1.25 (with G1). Bot escapers: speed floor 0.85. Target 35–55 s, escaper survival ≈ 40 %. |
| 12 | dune-4 | Night Heist | maze | **too easy**, far too short | Run ×5 (3 normal, 2 expert), AFK, human was a robber each time: **won all 5 in 8.3–10 s**, 4 s of which is the reveal. Bot robbers aim automatically (`maze.ts:314`) and torch whenever in range (`:444`); each beam adds 1/s (`:341`) so the two bot beams alone reach the limit of 6 in 3 s. The bot cop walks into the light. Text mismatch: blurb says 5 s (`maps.ts:147`), code 6 (`maze.ts:27`). | `:341` gain `dt×beams` → `dt×beams×0.45` (one beam < decay 0.7, so teamwork is required, as the comment at `:323` intends). `:444` bot torch on at battery > 0.6 → on at ≥ 3.0, off at < 0.6. `:314` bot aim jitter ±0.25 rad. `:432` cop speed `×cap` → `×max(cap, 0.9)`; cop retreats when exposure > 3. Target 30–55 s, cop wins 35–45 %. |
| 13 | wild-1 | River Rush | boat | **too easy** if you can steer (code, est.); punishing at the bank | Run: bots finish at 43.6–57.7 s; one bot in each run did not finish inside 60 s. AFK human 40 %, SPEED without steering 29 %. Bank contact ×0.86 per frame (`boat.ts:764`). Human SPEED 17 vs bot average 14.9 (`:737`, 70 % boost). No difficulty, no SPEED key. Est. clean human run 27–32 s. | `:764` → `×Math.pow(0.3, dt)`. `:737` bot boost 0.7 → `0.55 + cap×0.4`. `:125` pace 0.90–1.06 → bots 0.95–1.03, human 1.0. Add a SPEED key. Needs a steering policy to verify. |
| 14 | wild-2 | Rolling Logs | dodge (logs) | **too hard** early | Run ×3: human out at 15–28 s while bots hold 1–3 lives. A touching log re-applies +34 speed and a 0.25 s freeze every frame (`dodge.ts:270-275`), so a slow early log (16 u/s) carries you off the open edge. One jump is clear of the log for 0.44 s; a 16 u/s log needs 0.58 s to pass: the "calm" opening logs need a double jump. | `:270` shove once per log per player (0.8 s immunity). `:257` clearance `y > 2.6` → `y > 1.8`. `:222` speed `16+22p` → `20+18p`. |
| 15 | wild-3 | Watermelon Bomb | hotpotato | **too hard** (rigged by geometry) | Run ×11 with a human who always passes within 0.3–0.8 s: 3rd ×4, 4th ×7, **no top-2 finish** (chance would give ≈ 5.5). `hotpotato.ts:142-146` passes to the "nearest"; in the 4-ring both neighbours tie and the tie resolves to index 0: bot1 → you, bot3 → you, bot2 → bot1 → you (checked numerically). Bots re-pass after exactly 0.35 s once the melon is 2–6.5 s old (`:165`, compares melon age, not hold time). | `:166` target → random living rival. `:165` bot passes after *holding* `0.45 + lapse + rand×0.6` s (0.83–1.43 normal). Fuse 8–15 s unchanged. Target human win 25–35 %. |
| 16 | wild-4 | Foot Brawl | foosball | **too hard** for a weak player; low scoring | Run ×6 (AFK ×2, random slider + smash spam ×4, one on hard): lost 0–1, 0–1, 0–3, 0–1, 0–3, 0–1. Blue never scored. Four of six matches had one goal in 60 s, so "first to 3" is rarely reached. Timeout ties go to the human's team (`foosball.ts:401`). A skilled human was not measurable. | `:70` goal half-width `Z×0.44` → `Z×0.52`. `:19` BALL_SPEED 20 → 23. `:401` tie → draw (G3). Leave bot speed (`:420`) alone until a real play-test. |
| 17 | sky-1 | Croc River Raft | raft | **too easy**, short | Run: holding both paddles with no steering **wins in 23.8 s** (clock 50 s). Rapids drain 30/s (`raft.ts:492`) but held paddles give 8.3 strokes/s × 15. Crocs only scrub 20 % speed. Run `raftleft`: wiped out at 50 s and the screen still says "🏆 YOU WIN!" (`:632` ranks by stroke count; bots get 0.5/s). | `:19` MAX_SPEED 21 → 15. `:18` thrust 3.6 → 2.6. `:20` DRAG 1.15 → 1.6. `:22` hold cadence 0.24 → 0.34 s. `:492` drain 30 → 42/s, `:393` refill +15 → +9. `:25` croc speed 10 → 13, max 2 → 3, spawn 10 → 6 s, bite ×0.8 → ×0.55. `:632` a failed run must not rank you first. Target 38–45 s with a real fail risk. |
| 18 | sky-2 | Dodge Brawl | dodgeball | **too hard** (throwing is punished) | Run: throwing policy on normal → out at 12.5 s with 4 enemy catches, lost 3 of 3; hard lost; easy won. AFK human survived the full 75 s twice. `dodgeball.ts:424` rolls a catch every frame (`0.02 + cap×0.05`, no `dt`); computed, ≈ 78 % of normal-speed throws trigger a bot catch at 60 fps (≈ 53 % at 30 fps), and each catch costs the thrower a life. Bug: `:363` clears `b.thrower` before `:367` credits the hit, so "hits" on the board are catches only. | `:424` → `dt × (0.25 + (cap−0.5)×2.2)` (per-throw catch ≈ 10 / 24 / 35 / 43 %), halved for power throws. `:422` bot power throws `0.35 + cap×0.4` → `0.15 + cap×0.4`. Fix `:363-367` order. |
| 19 | sky-3 | Wind Gauntlet | dodge (wind) | **too easy**, no drama | Run ×3: all nine bots still on 3 lives at the end (two matches ran the full 75 s, one ended at 23 s when my walker died). Wind 10 → 24 u/s² (`dodge.ts:308`) against human acceleration 42 and bot 24: nobody walking to the centre can be blown off. The result is the tie-break (G3). | `:308` `10+14p` → `16+26p`. `:309` gust 0.7±0.3 → 0.6±0.4. `:307` turn rate 0.25 → 0.4 rad/s. `hazards.ts:105` debris freeze 0.5 → 0.8 s. G3. |
| 20 | sky-4 | Roller Rush Duo | coaster | **fair** | Run ×7: 2 Hz mashing alone wins by 2 m on normal (44.7 s) and loses by 2 m on hard; with switches and items wins on expert (38.9 s vs 98 m); 1.5 Hz loses (89 m); AFK loses. Every non-AFK finish within 2–15 m. | None needed. Optional wider spread: `coaster.ts:252` `0.7 − cap×0.2` → `0.74 − cap×0.26`. |
| 21 | mech-1 | Gear Bash | pushout | **too easy** to tie, one slip = last | Run ×3: bots 3/3/2, 3/3/3, 3/3/3 lives; my walkers out at 31–49 s. Gear-arm push is clamped (G2); bots re-centre past 72 % radius (`pushout.ts:111`). | G2, G3. `:154` gear speed `0.6+0.5p` → `0.8+0.9p`. `:111` 0.72 → 0.82. `:99` shrink 55 % → 65 %. `ultimates.ts:88` bot ultimate rate `cap×0.25` → `cap×0.6`. |
| 22 | mech-2 | Laser Dodge | dodge (lasers) | **too easy**, far too short | Run ×5: all three bots dead by 9.2–15.7 s on easy, normal, hard and expert. **AFK human won** on normal and expert. Bots have jump logic for logs only (`dodge.ts:262-268`); in laser mode they never jump and stand near the centre where beams pass slowest. | Give bots the log hop for beams with the same success roll `0.35 + cap×0.5`; keep bots outside radius 8. Target: a bot loses a life every 20–25 s, match 50–75 s. M effort. |
| 23 | mech-3 | Robot Rumble | mash | **too easy** (code, est.) | Run: random walker 30 pts vs 66/50/32 (normal bots average 44–49 here and in #33). Code: the human walks 1.74× faster to targets (G1) and fires the shockwave (radius 16, cooldown 7 s, `mash.ts:103-106`) on demand, while bots fire it on a 12 % roll per re-plan (`:158`). In my runs a blind shockwave hit only 0–2 targets, so the button alone is not the problem; the speed gap is. | G1. `:158` 0.12 → `0.1 + cap×0.25`. Leave radius and cooldown until measured with an aiming player. |
| 24 | mech-4 | Conveyor Chaos | dodge (conveyor) | **too easy** to tie (code), one slip = last | Run ×4: bots 3/3/3, 3/3/3, 3/3/2, 3/2/2 lives. Belt pull 19 → 38 u/s² (`dodge.ts:323`) against human 42. My "push against the belt" policy overshot into the far crusher: policy artefact, not a finding. | `:323` `8+8p` → `10+10p` (peaks above the human's pull, so you must use the reversals). `:318` reversal every 8 s → random 5–8 s. G3. |
| 25 | pirate-1 | Cannon Blast | throwfight | **random** | Run: **AFK human won twice** (40 HP and 42 HP, two bots out each time); random walker 2nd. | As #7 (range gate 36 unchanged for cannon). |
| 26 | pirate-2 | Sinking Ship | breaktiles | **too easy**, far too short | Run ×7: match 4.6–7.6 s (clock 90 s). Bots fall at 0.8 s. A square-loop runner won 4 of 4, twice while OUT himself (G3). Tiles crack 0.8 s after a step (`breaktiles.ts:153`); a normal bot needs 0.92 s to cross a 5.45-unit tile and re-plans every 0.76–1.14 s (`:120`); the respawn tile cracks before the 1 s invulnerability ends (`:242`). | `:153` crack 0.8 → 1.4 s. `:120` retarget `lapse×2 + rand×lapse` → `0.25 + lapse×0.5 + rand×0.3`. `:242` invulnerability 1 → 1.6 s. G1, G3. Target 45–70 s. |
| 27 | pirate-3 | Treasure Scramble | collect | **too easy** (code, est.) | Run: bots 19–27 coins (avg 22 of ≈ 80). Blind walker 6. A human who walks to coins is 1.74× faster than each bot (G1): est. 35–40 coins. | G1. Optional `collect.ts:97` live loot cap 11 → 9. |
| 28 | pirate-4 | Olympic Sprint | sprint | **too hard** on touch, **too easy** on keyboard | Run ×9: 5 Hz → 4th (19.4 s); 6.5 Hz → 4th twice (18.7–19.0 s, floored 2–3 times); 7.2 Hz → 1st (11.7 s); 8 Hz → 1st (10.2 s); hold Space → 1st (9.3 s). A cliff at ≈ 7 taps/s: below it you sit in the pack and bots punch at `0.7 + cap` per second (`sprint.ts:342`); above it you are never touched. Race is 10–19 s. Text: blurb "200 m", result "100 m dash" (`:789`). | `:24` OPT_RATE 7 → 5.5. `:27` RATE_DECAY 2.3 → 1.8. `:342` punch rate `0.7 + cap` → `0.15 + cap×0.5`. `:39` KNOCK_TIME 1.0 → 0.7. `:40` RECOVER_INVULN 0.6 → 1.5. `input.ts:75` ignore key repeat. |
| 29 | classic-1 | Ring Rumble | pushout | **too easy** to tie, one slip = last | Run ×3: all nine bots on 3 lives at the end; walkers out at 33–61 s. Same cause as #21. | G2, G3. `pushout.ts:99` shrink 55 % → 65 %. `:111` 0.72 → 0.82. |
| 30 | classic-2 | Gem Grab | collect | **too easy** (code, est.) | Run: bots 16–31 gems (avg 21). Blind walkers 7–8. Same speed gap as #27. | G1. |
| 31 | classic-3 | Paint Panic | paint | **too easy** at every difficulty | Run: **random walker won** on normal (23 vs 16/9/7) and on expert (20 vs 13/13/11); a square-loop walker scored 40 vs 11/11/5. Bots walk to random points (`paint.ts:110-115`) and bomb on a 20 % roll (`:117`). | `:110` bot target → nearest tile it does not own. `:117` 0.2 → `0.1 + cap×0.4`. G1. |
| 32 | classic-4 | Crate Brawl | throwfight | **random** | Run: AFK human 2nd with 27 HP (normal) and 2nd on hard; random walker 3rd. | As #7 (range gate 36 → 34). |
| 33 | classic-5 | Mallet Mash | mash | **too easy** on normal | Run: random walker 47 pts = 2nd of 4 (51/43/39) on normal; on expert 4 vs 85/64/62. Same causes as #23. | As #23. |

## 5. Ranked top-10 fixes

| Rank | Fix | Games it moves | Effort | Risk |
|---|---|---|---|---|
| 1 | G1 bot speed map in `freeroam.ts:71,75` (57 % → 74 % on normal) | 14 free-roam games | S | Medium: re-test chase, ice |
| 2 | Bots that cannot play: Laser hop (#22), Sinking Ship crack 0.8 → 1.4 s (#26), Floor Is Lava grid 9 → 11 (#6), Night Heist beam gain ×0.45 (#12) | 4 games that end in 5–16 s | S–M | Low |
| 3 | G3 tie-break and false "YOU WIN" (rankBy, raft `:632`, foosball `:401`) + dodgeball hits bug | all 33 result screens | S | Low |
| 4 | Climb pace 0.7 → 0.45 and bot box logic (#4, #8) | 2 games won in 13–26 s by holding UP | S | Low |
| 5 | Watermelon Bomb target and hold time (#15) | 1 game, 0-for-11 today | S | Low |
| 6 | Dodge Brawl catch roll per second instead of per frame (#18) | 1 game | S | Low |
| 7 | G2 soft knock-back clamp in `physics.ts:64-69` | pushout ×2, ice, logs, rocks, ultimates | M | Medium |
| 8 | Sprint cadence 7 → 5.5 taps/s, punch rate, key-repeat guard (#28) | 1 game + keyboard exploit | S | Low |
| 9 | Kart and boat: kerb/bank scrub per second, lane hold, bot boost by difficulty, SPEED key (#9, #13) | 2 races | M | Medium |
| 10 | G4 difficulty wiring: hockey curve (#1, #5), chairs window (#10), potato, chase grace/reach (#11), raft pacing (#17) | 7 games | M | Low |

Every row needs the same number mirrored in `server/src/` for the 21 online games.

## 6. Comparison with Mario Party, Fall Guys / Stumble Guys, Pummel Party

These come from my knowledge of those games, not from measurement in this round.

| Target | Reference games | Bash Arena today |
|---|---|---|
| Match length 45–90 s | Mario Party 4-player games mostly 30–60 s; Stumble Guys rounds 45–90 s; Pummel Party 30–90 s | 10 of 33 measured under 30 s: Sinking Ship 5–8 s, Floor Is Lava 6–15 s, Night Heist 8–10 s, Laser Dodge 9–16 s, Sprint 10–19 s, climbs 13–26 s, Great Escape 15–21 s, Chairs 21–27 s, Raft 24 s. Hockey and Slip & Slide are 120 s caps. |
| New-player win rate 25–40 % in a 4-player game on normal | CPU levels in Mario Party differ in reaction time and mistake rate, not walking speed | Mostly near 0 % or near 100 %. Only Roller Rush Duo sits in the band. |
| An AFK player always finishes last | True in all three references | AFK won Night Heist 5/5, Laser Dodge 2/3, Cannon Blast 2/2, Blast Zone 1/2, and was 2nd in Crate Brawl 2/2. |
| Ties are draws | Mario Party timeout ties are draws | Seat 0 (the human) wins every tie. |
| Knock-back you can see | Pummel Party and Fall Guys shoves throw players several body lengths | Clamped to ≈ 1.2 body widths (G2). |
| Difficulty changes behaviour | Mistake rates and reaction time | Changes walking speed in most games, nothing in 5, backwards in 1. |

Suggested house targets for the tuning rounds: easy 50–60 % human win, normal 30–40 %, hard 15–25 %, expert 5–10 %;
match length 45–75 s (sprint and chairs may stay 25–40 s); at least one elimination or lead change per match.

## 7. Verified by running vs read in code only

- **Run (harness):** every "Run" line in section 4; match lengths; AFK results; hold-one-input wins; kart lap counts;
  sprint tap-rate cliff; chairs reaction ladder; watermelon 0-for-11; dodgeball catches; the two false "YOU WIN" screens;
  hockey difficulty ladder; bots' lives in the five ring/dodge games.
- **Computed from code and checked numerically:** bot/human speed ratios (G1), watermelon pass graph, kerb
  equilibrium speed (31 %), jump clearance windows, coaster speeds.
- **Read only, not run:** the knock-back clamp mechanism (G2; its *effect* is run-backed), human win-rate estimates
  for Snowball Smash, Gem Grab, Treasure Scramble, Robot Rumble, River Rush, Conveyor Chaos, a *skilled* Foot Brawl
  or Great Escape player, all server-side bot code, all proposed new values.
- **Not verified at all:** that the proposed numbers hit the targets. They are first settings to be iterated with
  the same harness; I have not run a single match with changed constants (read-only round).

## 8. Appendix — all harness runs

Hero Zap, virtual 60 fps clock. "match length" is game seconds from HUD shown to HUD hidden.

| game | policy | diff | match length (game s) | YOU rank | final board |
|---|---|---|---|---|---|
| frost-1 | idle | normal | 48.1 | 4 | SLAM 9 pts ; LUNA 2 pts ; ROLO 1 pts ; ZAP (YOU) 0 pts · OUT |
| frost-1 | randwalk | normal | 45.4 | 4 | SLAM 6 pts ; BRUTUS 6 pts ; ROLO 4 pts ; ZAP (YOU) 0 pts · OUT |
| frost-1 | idle | expert | 40.6 | 4 | VEX 10 pts ; PIX 10 pts ; SLAM 10 pts ; ZAP (YOU) 0 pts · OUT |
| frost-1 | idle | easy | 65.4 | 2 | PIX 2 pts ; ZAP (YOU) 0 pts · OUT ; LUNA 0 pts · OUT ; VEX 0 pts · OUT |
| frost-1 | idle | hard | 39.4 | 4 | OLLIE 10 pts ; VEX 10 pts ; PIX 9 pts ; ZAP (YOU) 0 pts · OUT |
| frost-2 | idle | normal | 41 | 4 | VEX 3 lives ; BRUTUS 3 lives ; SLAM 2 lives ; ZAP (YOU) OUT |
| frost-2 | randwalk | normal | 30.9 | 4 | BRUTUS 3 lives ; OLLIE 3 lives ; ROLO 3 lives ; ZAP (YOU) OUT |
| frost-2 | loop 0.5 | normal | 27.6 | 4 | LUNA 3 lives ; BRUTUS 3 lives ; VEX 3 lives ; ZAP (YOU) OUT |
| frost-3 | idle | normal | 102.3 | 4 | BRUTUS 25 hits ; VEX 23 hits ; OLLIE 16 hits ; ZAP (YOU) 0 hits |
| frost-3 | randwalk | normal | 102.6 | 4 | PIX 22 hits ; OLLIE 20 hits ; VEX 11 hits ; ZAP (YOU) 7 hits |
| frost-3 | loop 2 | normal | 102.6 | 4 | SLAM 24 hits ; ROLO 21 hits ; BRUTUS 18 hits ; ZAP (YOU) 2 hits |
| frost-4 | idle | normal | 60 | 4 | ROLO 38m climbed ; BRUTUS 26m climbed ; PIX 8m climbed ; ZAP (YOU) 0m climbed |
| frost-4 | hold w | normal | 13 | 1 | ZAP (YOU) 117m climbed ; LUNA 77m climbed ; ROLO 32m climbed ; OLLIE 20m climbed |
| frost-4 | hold w | expert | 16.6 | 1 | ZAP (YOU) 117m climbed ; ROLO 79m climbed ; OLLIE 77m climbed ; LUNA 10m climbed |
| inferno-2 | idle | normal | 10.2 | 4 | OLLIE 🌋 SURVIVED ; LUNA MELTED ; PIX MELTED ; ZAP (YOU) MELTED |
| inferno-2 | randjump | normal | 13.8 | 1 | ZAP (YOU) 🌋 SURVIVED ; LUNA MELTED ; VEX MELTED ; SLAM MELTED |
| inferno-2 | idle | expert | 15.3 | 4 | SLAM 🌋 SURVIVED ; BRUTUS MELTED ; ROLO MELTED ; ZAP (YOU) MELTED |
| inferno-2 | loopjump 0.9 | normal | 5.8 | 4 | BRUTUS 🌋 SURVIVED ; ROLO MELTED ; OLLIE MELTED ; ZAP (YOU) MELTED |
| inferno-2 | randjump | normal | 9.7 | 1 | ZAP (YOU) 🌋 SURVIVED ; SLAM MELTED ; OLLIE MELTED ; BRUTUS MELTED |
| inferno-2 | randjump | normal | 8.7 | 1 | ZAP (YOU) 🌋 SURVIVED ; BRUTUS MELTED ; LUNA MELTED ; SLAM MELTED |
| inferno-2 | randjump | hard | 13 | 4 | BRUTUS 🌋 SURVIVED ; OLLIE MELTED ; LUNA MELTED ; ZAP (YOU) MELTED |
| inferno-3 | idle | normal | 92.7 | 2 | SLAM 50 HP ; ZAP (YOU) 38 HP ; ROLO OUT ; BRUTUS OUT |
| inferno-3 | randwalk | normal | 38.4 | 4 | PIX 62 HP ; SLAM 25 HP ; LUNA 23 HP ; ZAP (YOU) OUT |
| inferno-3 | idle | hard | 95.1 | 1 | ZAP (YOU) 41 HP ; SLAM 14 HP ; OLLIE OUT ; ROLO OUT |
| inferno-4 | hold w | normal | 26.1 | 1 | ZAP (YOU) 117m climbed ; PIX 65m climbed ; SLAM 37m climbed ; LUNA 36m climbed |
| inferno-4 | hold w | expert | 19.3 | 1 | ZAP (YOU) 117m climbed ; BRUTUS 72m climbed ; ROLO 61m climbed ; SLAM 47m climbed |
| dune-1 | idle | normal | 60 | 4 | VEX 4 laps ; PIX 4 laps ; LUNA 3 laps ; ZAP (YOU) 2 laps |
| dune-1 | speedbtn | normal | 60 | 4 | PIX 5 laps ; SLAM 4 laps ; BRUTUS 4 laps ; ZAP (YOU) 3 laps |
| dune-1 | speedsteer a | normal | 60 | 4 | PIX 4 laps ; LUNA 4 laps ; VEX 3 laps ; ZAP (YOU) 1 laps |
| dune-1 | speedsteer d | normal | 60 | 4 | PIX 4 laps ; ROLO 4 laps ; LUNA 3 laps ; ZAP (YOU) 2 laps |
| dune-1 | kartpwm 0.5 | normal | 60 | 1 | ZAP (YOU) 10 laps ; PIX 4 laps ; SLAM 4 laps ; VEX 4 laps |
| dune-1 | kartpwm 0.6 | normal | 60 | 1 | ZAP (YOU) 5 laps ; BRUTUS 4 laps ; OLLIE 4 laps ; PIX 3 laps |
| dune-2 | idle | normal | 23.2 | 4 | PIX 🪑 SEATED ; ROLO OUT ; VEX OUT ; ZAP (YOU) OUT |
| dune-2 | chairs 0.5 | normal | 21.2 | 2 | BRUTUS 🪑 SEATED ; ZAP (YOU) OUT ; SLAM OUT ; VEX OUT |
| dune-2 | chairs 0.8 | normal | 22.1 | 2 | BRUTUS 🪑 SEATED ; ZAP (YOU) OUT ; LUNA OUT ; SLAM OUT |
| dune-2 | chairs 0.4 | normal | 23.5 | 1 | ZAP (YOU) 🪑 SEATED ; VEX OUT ; BRUTUS OUT ; ROLO OUT |
| dune-2 | chairs 0.4 | normal | 21.6 | 1 | ZAP (YOU) 🪑 SEATED ; VEX OUT ; SLAM OUT ; BRUTUS OUT |
| dune-2 | chairs 0.6 | normal | 27.1 | 1 | ZAP (YOU) 🪑 SEATED ; OLLIE OUT ; ROLO OUT ; SLAM OUT |
| dune-2 | chairs 0.6 | hard | 23.1 | 1 | ZAP (YOU) 🪑 SEATED ; BRUTUS OUT ; VEX OUT ; LUNA OUT |
| dune-2 | chairs 1.0 | normal | 25.8 | 2 | BRUTUS 🪑 SEATED ; ZAP (YOU) OUT ; PIX OUT ; LUNA OUT |
| dune-2 | chairs 1.0 | normal | 25.2 | 2 | ROLO 🪑 SEATED ; ZAP (YOU) OUT ; BRUTUS OUT ; VEX OUT |
| dune-3 | idle | normal | 20.7 | 4 | LUNA 🥢 CAUGHT ALL ; BRUTUS CAUGHT ; SLAM CAUGHT ; ZAP (YOU) CAUGHT |
| dune-3 | randwalk | normal | 15 | 4 | ROLO 🥢 CAUGHT ALL ; BRUTUS CAUGHT ; SLAM CAUGHT ; ZAP (YOU) CAUGHT |
| dune-3 | randwalk | normal | 15.7 | 4 | LUNA 🥢 CAUGHT ALL ; ROLO CAUGHT ; SLAM CAUGHT ; ZAP (YOU) CAUGHT |
| dune-3 | loop 2 | normal | 14.7 | 4 | OLLIE 🥢 CAUGHT ALL ; SLAM CAUGHT ; VEX CAUGHT ; ZAP (YOU) CAUGHT |
| dune-3 | loop 3 | normal | 15.5 | 4 | LUNA 🥢 CAUGHT ALL ; SLAM CAUGHT ; BRUTUS CAUGHT ; ZAP (YOU) CAUGHT |
| dune-3 | loop 2 | expert | 31 | 1 | ZAP (YOU) 🥢 CAUGHT ALL ; LUNA CAUGHT ; PIX CAUGHT ; BRUTUS CAUGHT |
| dune-4 | idle | normal | 10 | 1 | ZAP (YOU) 🔦 BLINDED THE COP ; LUNA 🔦 BLINDED THE COP ; OLLIE 🔦 BLINDED THE COP ; SLAM 😵 BLINDED |
| dune-4 | idle | normal | 10 | 1 | ZAP (YOU) 🔦 BLINDED THE COP ; OLLIE 🔦 BLINDED THE COP ; VEX 🔦 BLINDED THE COP ; LUNA 😵 BLINDED |
| dune-4 | idle | normal | 9.2 | 1 | ZAP (YOU) 🔦 BLINDED THE COP ; LUNA 🔦 BLINDED THE COP ; SLAM 🔦 BLINDED THE COP ; BRUTUS 😵 BLINDED |
| dune-4 | idle | expert | 9.5 | 1 | ZAP (YOU) 🔦 BLINDED THE COP ; ROLO 🔦 BLINDED THE COP ; SLAM 🔦 BLINDED THE COP ; LUNA 😵 BLINDED |
| dune-4 | idle | expert | 8.3 | 1 | ZAP (YOU) 🔦 BLINDED THE COP ; BRUTUS 🔦 BLINDED THE COP ; SLAM 🔦 BLINDED THE COP ; PIX 😵 BLINDED |
| wild-1 | idle | normal | 60 | 4 | OLLIE Finished #1 ; ROLO Finished #2 ; SLAM 70% down ; ZAP (YOU) 40% down |
| wild-1 | speedbtn | normal | 60 | 4 | PIX Finished #1 ; LUNA Finished #2 ; SLAM 70% down ; ZAP (YOU) 29% down |
| wild-2 | idle | normal | 23.3 | 4 | ROLO 3 lives · 19s ; BRUTUS 3 lives · 19s ; SLAM 1 lives · 19s ; ZAP (YOU) OUT |
| wild-2 | randjump | normal | 15 | 4 | BRUTUS 3 lives · 13s ; VEX 2 lives · 13s ; SLAM 1 lives · 13s ; ZAP (YOU) OUT |
| wild-2 | loopjump 0.6 | normal | 28 | 4 | PIX 2 lives · 24s ; BRUTUS 2 lives · 24s ; VEX 2 lives · 24s ; ZAP (YOU) OUT |
| wild-3 | idle | normal | 44.8 | 4 | LUNA 🍉 DRY — WINNER ; ROLO 💦 SPLATTED ; OLLIE 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED |
| wild-3 | potato 0.5 | normal | 35.6 | 3 | OLLIE 🍉 DRY — WINNER ; ROLO 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED ; PIX 💦 SPLATTED |
| wild-3 | potato 0.5 | normal | 33.2 | 4 | LUNA 🍉 DRY — WINNER ; BRUTUS 💦 SPLATTED ; OLLIE 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED |
| wild-3 | potato 0.8 | normal | 39.3 | 3 | BRUTUS 🍉 DRY — WINNER ; PIX 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED ; VEX 💦 SPLATTED |
| wild-3 | potato 0.5 | normal | 35.8 | 3 | LUNA 🍉 DRY — WINNER ; VEX 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED ; OLLIE 💦 SPLATTED |
| wild-3 | potato 0.5 | normal | 32.8 | 4 | LUNA 🍉 DRY — WINNER ; OLLIE 💦 SPLATTED ; VEX 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED |
| wild-3 | potato 0.5 | normal | 36.4 | 4 | BRUTUS 🍉 DRY — WINNER ; VEX 💦 SPLATTED ; LUNA 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED |
| wild-3 | potato 0.5 | normal | 34.3 | 3 | VEX 🍉 DRY — WINNER ; OLLIE 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED ; LUNA 💦 SPLATTED |
| wild-3 | potato 0.3 | normal | 37.1 | 4 | OLLIE 🍉 DRY — WINNER ; ROLO 💦 SPLATTED ; VEX 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED |
| wild-3 | potato 0.3 | normal | 31.4 | 4 | OLLIE 🍉 DRY — WINNER ; LUNA 💦 SPLATTED ; PIX 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED |
| wild-3 | potato 0.3 | normal | 39 | 4 | VEX 🍉 DRY — WINNER ; ROLO 💦 SPLATTED ; BRUTUS 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED |
| wild-3 | potato 0.5 | hard | 32.8 | 4 | OLLIE 🍉 DRY — WINNER ; ROLO 💦 SPLATTED ; VEX 💦 SPLATTED ; ZAP (YOU) 💦 SPLATTED |
| wild-4 | idle | normal | 60 | 3 | ROLO 🏆 1–0 ; LUNA 🏆 1–0 ; ZAP (YOU) 0 goals ; OLLIE 0 goals |
| wild-4 | foos | normal | 60 | 3 | OLLIE 🏆 1–0 ; SLAM 🏆 1–0 ; ZAP (YOU) 0 goals ; LUNA 0 goals |
| wild-4 | idle | normal | 46 | 3 | VEX 🏆 3–0 ; OLLIE 🏆 3–0 ; ZAP (YOU) 0 goals ; LUNA 0 goals |
| wild-4 | foos | normal | 60 | 3 | VEX 🏆 1–0 ; BRUTUS 🏆 1–0 ; ZAP (YOU) 0 goals ; PIX 0 goals |
| wild-4 | foos | normal | 45.3 | 3 | BRUTUS 🏆 3–0 ; OLLIE 🏆 3–0 ; ZAP (YOU) 0 goals ; LUNA 0 goals |
| wild-4 | foos | hard | 60 | 3 | LUNA 🏆 1–0 ; PIX 🏆 1–0 ; ZAP (YOU) 0 goals ; ROLO 0 goals |
| sky-1 | idle | normal | 50 | 4 | SLAM Wiped out ; VEX Wiped out ; PIX Wiped out ; ZAP (YOU) Wiped out |
| sky-1 | raftboth | normal | 23.8 | 1 | ZAP (YOU) 🏁 Made it ; VEX 🏁 Made it ; ROLO 🏁 Made it ; SLAM 🏁 Made it |
| sky-1 | raftleft | normal | 50 | 1 | ZAP (YOU) Wiped out ; PIX Wiped out ; VEX Wiped out ; SLAM Wiped out |
| sky-2 | idle | normal | 76.9 | 3 | OLLIE 🏆 0 hits ; LUNA 🏆 0 hits ; ZAP (YOU) 0 hits ; SLAM OUT |
| sky-2 | dbthrow | normal | 12.5 | 4 | ROLO 🏆 5 hits ; OLLIE 🏆 0 hits ; BRUTUS OUT ; ZAP (YOU) OUT |
| sky-2 | dbthrow | easy | 16.3 | 1 | ZAP (YOU) 🏆 0 hits ; PIX 🏆 4 hits ; VEX OUT ; ROLO OUT |
| sky-2 | idle | normal | 77.4 | 3 | ROLO 🏆 0 hits ; PIX 🏆 1 hits ; ZAP (YOU) 0 hits ; BRUTUS OUT |
| sky-2 | dbthrow | normal | 68.7 | 4 | BRUTUS 🏆 3 hits ; SLAM 🏆 0 hits ; LUNA OUT ; ZAP (YOU) OUT |
| sky-2 | dbthrow | normal | 34.4 | 3 | VEX 🏆 4 hits ; LUNA 🏆 0 hits ; ZAP (YOU) OUT ; ROLO OUT |
| sky-2 | dbthrow | hard | 76.6 | 3 | BRUTUS 🏆 3 hits ; SLAM 🏆 0 hits ; ZAP (YOU) 0 hits ; ROLO OUT |
| sky-3 | idle | normal | 78.2 | 4 | ROLO 3 lives · 75s ; PIX 3 lives · 75s ; BRUTUS 3 lives · 75s ; ZAP (YOU) 1 lives · 75s |
| sky-3 | randwalk | normal | 23.1 | 4 | LUNA 3 lives · 22s ; VEX 3 lives · 22s ; OLLIE 3 lives · 22s ; ZAP (YOU) OUT |
| sky-3 | loop 0.6 | normal | 76.2 | 4 | LUNA 3 lives · 75s ; OLLIE 3 lives · 75s ; PIX 3 lives · 75s ; ZAP (YOU) 1 lives · 75s |
| sky-4 | idle | normal | 43.2 | 4 | VEX 100m · 75 pumps ; OLLIE 100m · 75 pumps ; ROLO 44m · 59 pumps ; ZAP (YOU) 44m · 0 pumps |
| sky-4 | coaster 0 | normal | 44.7 | 1 | ZAP (YOU) 100m · 88 pumps ; VEX 100m · 62 pumps ; SLAM 98m · 77 pumps ; PIX 98m · 77 pumps |
| sky-4 | coaster 1 | normal | 39.5 | 1 | ZAP (YOU) 100m · 76 pumps ; OLLIE 100m · 54 pumps ; ROLO 85m · 68 pumps ; VEX 85m · 68 pumps |
| sky-4 | coaster 0 | hard | 43.5 | 3 | LUNA 100m · 80 pumps ; VEX 100m · 80 pumps ; ZAP (YOU) 98m · 86 pumps ; OLLIE 98m · 60 pumps |
| sky-4 | coaster 1 | expert | 38.9 | 1 | ZAP (YOU) 100m · 77 pumps ; SLAM 100m · 54 pumps ; PIX 98m · 76 pumps ; LUNA 98m · 76 pumps |
| sky-4 | mash 1.5 | normal | 44.3 | 3 | SLAM 100m · 77 pumps ; PIX 100m · 77 pumps ; ZAP (YOU) 89m · 65 pumps ; VEX 89m · 61 pumps |
| mech-1 | idle | normal | 48.9 | 4 | LUNA 3 lives ; BRUTUS 3 lives ; PIX 2 lives ; ZAP (YOU) OUT |
| mech-1 | randjump | normal | 30.6 | 4 | BRUTUS 3 lives ; OLLIE 3 lives ; SLAM 3 lives ; ZAP (YOU) OUT |
| mech-1 | loopjump 0.5 | normal | 36.2 | 4 | OLLIE 3 lives ; ROLO 3 lives ; SLAM 3 lives ; ZAP (YOU) OUT |
| mech-2 | idle | normal | 15.1 | 1 | ZAP (YOU) 1 lives · 11s ; LUNA OUT ; ROLO OUT ; OLLIE OUT |
| mech-2 | randjump | normal | 15.7 | 1 | ZAP (YOU) 2 lives · 12s ; LUNA OUT ; SLAM OUT ; VEX OUT |
| mech-2 | idle | easy | 13.2 | 2 | LUNA 2 lives · 10s ; ZAP (YOU) OUT ; OLLIE OUT ; SLAM OUT |
| mech-2 | idle | expert | 9.2 | 1 | ZAP (YOU) 2 lives · 6s ; LUNA OUT ; BRUTUS OUT ; SLAM OUT |
| mech-2 | randjump | hard | 10.7 | 1 | ZAP (YOU) 2 lives · 7s ; BRUTUS OUT ; ROLO OUT ; LUNA OUT |
| mech-3 | randwalk | normal | 60.5 | 4 | PIX 66 pts ; BRUTUS 50 pts ; ROLO 32 pts ; ZAP (YOU) 30 pts |
| mech-4 | idle | normal | 38.9 | 4 | ROLO 3 lives · 37s ; OLLIE 3 lives · 37s ; VEX 3 lives · 37s ; ZAP (YOU) OUT |
| mech-4 | randwalk | normal | 31.4 | 4 | LUNA 3 lives · 28s ; PIX 3 lives · 28s ; OLLIE 3 lives · 28s ; ZAP (YOU) OUT |
| mech-4 | belt | normal | 28.4 | 4 | BRUTUS 3 lives · 24s ; LUNA 3 lives · 24s ; ROLO 2 lives · 24s ; ZAP (YOU) OUT |
| mech-4 | belt | easy | 28 | 4 | LUNA 3 lives · 24s ; OLLIE 2 lives · 24s ; SLAM 2 lives · 24s ; ZAP (YOU) OUT |
| pirate-1 | idle | normal | 92.9 | 1 | ZAP (YOU) 40 HP ; SLAM 39 HP ; BRUTUS OUT ; PIX OUT |
| pirate-1 | randwalk | normal | 41.4 | 2 | LUNA 60 HP ; ZAP (YOU) OUT ; ROLO OUT ; PIX OUT |
| pirate-1 | idle | normal | 95.1 | 1 | ZAP (YOU) 42 HP ; VEX 21 HP ; PIX OUT ; LUNA OUT |
| pirate-2 | idle | normal | 4.9 | 4 | LUNA 1 lives ; ROLO 1 lives ; BRUTUS 1 lives ; ZAP (YOU) OUT |
| pirate-2 | randwalk | normal | 6.1 | 2 | LUNA 1 lives ; ZAP (YOU) OUT ; OLLIE OUT ; SLAM OUT |
| pirate-2 | idle | expert | 4.6 | 4 | BRUTUS 3 lives ; ROLO 2 lives ; VEX 1 lives ; ZAP (YOU) OUT |
| pirate-2 | loop 1.5 | normal | 7.4 | 1 | ZAP (YOU) 1 lives ; BRUTUS OUT ; PIX OUT ; LUNA OUT |
| pirate-2 | loop 2.5 | normal | 5.7 | 1 | ZAP (YOU) OUT ; BRUTUS OUT ; OLLIE OUT ; VEX OUT |
| pirate-2 | loop 1.5 | normal | 7.6 | 1 | ZAP (YOU) OUT ; BRUTUS OUT ; LUNA OUT ; SLAM OUT |
| pirate-2 | loop 1.5 | hard | 6.6 | 1 | ZAP (YOU) 1 lives ; PIX OUT ; SLAM OUT ; LUNA OUT |
| pirate-3 | randwalk | normal | 62.5 | 4 | OLLIE 27 coins ; LUNA 20 coins ; VEX 19 coins ; ZAP (YOU) 6 coins |
| pirate-4 | sprint 5 | normal | 24 | 4 | OLLIE 🥇 1st · 15.37s ; PIX 🥈 2nd · 15.67s ; ROLO 🥉 3rd · 17.68s ; ZAP (YOU) 4th · 19.40s |
| pirate-4 | sprint 6.5 | normal | 23.6 | 4 | ROLO 🥇 1st · 14.82s ; LUNA 🥈 2nd · 15.73s ; OLLIE 🥉 3rd · 17.83s ; ZAP (YOU) 4th · 18.95s |
| pirate-4 | sprint 8 | normal | 14.8 | 1 | ZAP (YOU) 🥇 1st · 10.18s ; BRUTUS 🥈 2nd · 180m ; OLLIE 🥉 3rd · 160m ; ROLO 4th · 128m |
| pirate-4 | holdspace | normal | 13.9 | 1 | ZAP (YOU) 🥇 1st · 9.30s ; OLLIE 🥈 2nd · 160m ; SLAM 🥉 3rd · 128m ; LUNA 4th · 118m |
| pirate-4 | sprint 6.5 | normal | 23.3 | 4 | ROLO 🥇 1st · 13.20s ; OLLIE 🥈 2nd · 15.62s ; BRUTUS 🥉 3rd · 17.07s ; ZAP (YOU) 4th · 18.72s |
| pirate-4 | sprint 7.2 | normal | 16.3 | 1 | ZAP (YOU) 🥇 1st · 11.72s ; BRUTUS 🥈 2nd · 13.05s ; PIX 🥉 3rd · 167m ; LUNA 4th · 144m |
| pirate-4 | sprint 6 | easy | 17.6 | 1 | ZAP (YOU) 🥇 1st · 13.03s ; LUNA 🥈 2nd · 185m ; OLLIE 🥉 3rd · 170m ; PIX 4th · 159m |
| pirate-4 | sprint 8 | hard | 14.7 | 1 | ZAP (YOU) 🥇 1st · 10.10s ; ROLO 🥈 2nd · 189m ; PIX 🥉 3rd · 179m ; BRUTUS 4th · 127m |
| pirate-4 | sprint 7.2 | hard | 16.3 | 1 | ZAP (YOU) 🥇 1st · 11.72s ; BRUTUS 🥈 2nd · 12.20s ; PIX 🥉 3rd · 12.92s ; OLLIE 4th · 183m |
| classic-1 | idle | normal | 60.9 | 4 | SLAM 3 lives ; BRUTUS 3 lives ; VEX 3 lives ; ZAP (YOU) OUT |
| classic-1 | randwalk | normal | 32.9 | 4 | SLAM 3 lives ; PIX 3 lives ; VEX 3 lives ; ZAP (YOU) OUT |
| classic-1 | loop 0.5 | normal | 36.6 | 4 | PIX 3 lives ; OLLIE 3 lives ; SLAM 3 lives ; ZAP (YOU) OUT |
| classic-2 | randwalk | normal | 60.6 | 4 | ROLO 21 gems ; LUNA 21 gems ; OLLIE 16 gems ; ZAP (YOU) 7 gems |
| classic-2 | loop 2 | normal | 60.3 | 4 | PIX 31 gems ; BRUTUS 21 gems ; LUNA 16 gems ; ZAP (YOU) 8 gems |
| classic-3 | randwalk | normal | 62.6 | 1 | ZAP (YOU) 23 tiles ; PIX 16 tiles ; ROLO 9 tiles ; LUNA 7 tiles |
| classic-3 | randwalk | expert | 62.6 | 1 | ZAP (YOU) 20 tiles ; PIX 13 tiles ; SLAM 13 tiles ; OLLIE 11 tiles |
| classic-3 | loop 3 | normal | 62.6 | 1 | ZAP (YOU) 40 tiles ; OLLIE 11 tiles ; PIX 11 tiles ; BRUTUS 5 tiles |
| classic-4 | randwalk | normal | 20.2 | 3 | VEX 100 HP ; PIX 82 HP ; ZAP (YOU) OUT ; OLLIE OUT |
| classic-4 | idle | normal | 92.7 | 2 | VEX 82 HP ; ZAP (YOU) 27 HP ; PIX OUT ; SLAM OUT |
| classic-4 | idle | hard | 33.2 | 2 | OLLIE 28 HP ; ZAP (YOU) OUT ; BRUTUS OUT ; ROLO OUT |
| classic-5 | randwalk | normal | 60.4 | 2 | BRUTUS 51 pts ; ZAP (YOU) 47 pts ; PIX 43 pts ; LUNA 39 pts |
| classic-5 | loop 2 | normal | 60.4 | 4 | SLAM 77 pts ; OLLIE 68 pts ; ROLO 38 pts ; ZAP (YOU) 11 pts |
| classic-5 | randwalk | expert | 60.4 | 4 | VEX 85 pts ; PIX 64 pts ; SLAM 62 pts ; ZAP (YOU) 4 pts |

Total harness runs: 141

## 9. Summary

Top 8 proposals, in order:

1. **Bot walking speed** (`freeroam.ts:71,75`): 57 % → 74 % of the human's on normal. One line, moves about 14 games.
2. **Give bots the missing skills** in the four games that end in 5–16 s: Laser Dodge hop, Sinking Ship crack 0.8 → 1.4 s,
   Floor Is Lava grid 9 → 11, Night Heist beam gain ×0.45.
3. **Stop giving the human every tie** and stop the false "YOU WIN" screens (rankBy, raft, foosball); fix the dodgeball
   hits counter.
4. **Climb pace** 0.7 → 0.45 so holding UP no longer wins in 13 s, even on expert.
5. **Watermelon Bomb**: bots pass to a random rival after a human-like hold, instead of straight back to you in 0.35 s.
6. **Dodge Brawl**: bot catch roll per second, not per frame (about 78 % → 24 % on normal).
7. **Soft knock-back clamp** (`physics.ts:64-69`) so shoves, logs, rocks and gear arms can actually eliminate someone.
8. **Sprint and the two races**: cadence 7 → 5.5 taps/s, fewer bot punches, key-repeat guard; kart/boat kerb scrub per
   second, lane hold, a SPEED key.

What my agent should own in the upgrade rounds:

- All bot and tuning constants in `src/game/games/*.ts`, `freeroam.ts`, `physics.ts`, `context.ts`, and their mirrors
  in `server/src/freesim.ts`, `hockeysim.ts`, `sim.ts`.
- The balance harness (`agent1/drive.mjs`) as the regression test: after every change, re-run the 33-game AFK and
  simple-policy sweep and check match length 45–75 s, AFK always last, normal win rate 30–40 %.
- A shared difficulty model (reaction, mistake rate, speed) replacing the per-game ad-hoc use of `cap`.

Not verified: none of the proposed values has been run. They are first settings to iterate with the harness.

