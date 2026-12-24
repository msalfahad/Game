# Round 2 — GAMER results (balance, bots, pacing)

Branch `team2/gamer`. No rule of any mini-game was changed: only numbers, bot
decisions and bug fixes. Three changes are close enough to a rule that they are
listed separately under "Things to look at" below.

## How this was measured

Round 1 measured in a browser, a few minutes per match. This round uses a
headless runner: the real game modules (`src/game/games/*.ts`, `freeroam.ts`,
`physics.ts`, `match` loop mirrored from `match.ts`) are bundled with esbuild
and run under jsdom with a virtual clock, 0.1-0.9 s of real time per match.
The 2.4 s 3-2-1-GO countdown, chaos events, hit-stop and slow-motion are
mimicked. Audio and rendering are stubbed. "Length" is game seconds from GO.

Each game was run with three players on normal, hero Zap, 10 matches each:

- **idle** — no input at all.
- **simple** — one obvious input (hold UP, random walk, tap, follow the puck).
- **decent** — a script that does what the how-to card says, with a human-like
  reaction delay where it matters (0.25-0.8 s).

"Before" is commit `567de6e` run through the same harness with the same
scripts. 10 matches per cell: a difference of 2 wins in 10 is noise. The decent
scripts are steadier than a real new player (they never panic or misread the
screen), so a decent-script win rate of 40-60 % is roughly the 25-40 % target
for a person. Nothing here was played by a human hand or seen in a browser by
me; the only browser run is the QA harness (see the end).

## All 33 games, before → after (normal)

| Game | Scripts (simple / decent) | Length s, decent (before → after) | Idle last (before → after) | Simple wins (before → after) | Decent wins (before → after) | Decent wins easy / hard (after) |
|---|---|---|---|---|---|---|
| Ice Hockey Brawl `frost-1` | hockeyfollow 0.3 / hockey 0.3 | 80 → 75 | 2/10 → 10/10 | 10/10 → 0/10 | 10/10 → 6/10 | 8/8 / 1/8 |
| Slip & Slide `frost-2` | randwalk / brawl | 77 → 36 | 10/10 → 10/10 | 0/10 → 0/10 | 4/10 → 4/10 | 5/8 / 0/8 |
| Snowball Smash `frost-3` | randwalk / thrower | 100 → 75 | 10/10 → 10/10 | 0/10 → 0/10 | 9/10 → 7/10 | 6/8 / 3/8 |
| Avalanche Run `frost-4` | hold / climbdodge 0.45 | 24 → 47 | 10/10 → 10/10 | 2/10 → 1/10 | 4/10 → 2/10 | 7/8 / 1/8 |
| Lava Hockey `inferno-1` | hockeyfollow 0.3 / hockey 0.3 | 86 → 75 | 3/10 → 10/10 | 10/10 → 1/10 | 10/10 → 5/10 | 8/8 / 0/8 |
| Floor Is Lava `inferno-2` | randjump / lava | 23 → 37 | 10/10 → 10/10 | 0/10 → 0/10 | 6/10 → 6/10 | 6/8 / 2/8 |
| Blast Zone `inferno-3` | randwalk / thrower | 42 → 45 | 0/10 → 5/10 | 1/10 → 3/10 | 5/10 → 4/10 | 1/8 / 4/8 |
| Volcano Rush `inferno-4` | hold / climbdodge 0.45 | 31 → 64 | 10/10 → 10/10 | 6/10 → 0/10 | 4/10 → 3/10 | 7/8 / 2/8 |
| Race Kart `dune-1` | kart blind / kart | 60 → 60 | 10/10 → 10/10 | 0/10 → 0/10 | 10/10 → 6/10 | 7/8 / 5/8 |
| Musical Chairs `dune-2` | chairs 1.0 / chairs 0.8 | 22 → 48 | 10/10 → 10/10 | 4/10 → 2/10 | 0/10 → 5/10 | 4/8 / 1/8 |
| The Great Escape `dune-3` | randwalk / chase | 16 → 37 | 8/10 → 6/10 | 1/10 → 0/10 | 3/10 → 1/10 | 3/8 / 2/8 |
| Night Heist `dune-4` | mazeblind / maze | 41 → 47 | 8/10 → 7/10 | 1/10 → 0/10 | 4/10 → 0/10 | 2/8 / 1/8 |
| River Rush `wild-1` | boat blind / boat | 56 → 57 | 9/10 → 8/10 | 0/10 → 0/10 | 2/10 → 1/10 | 1/8 / 2/8 |
| Rolling Logs `wild-2` | randjump / logs 0.1 | 60 → 75 | 8/10 → 9/10 | 0/10 → 0/10 | 5/10 → 7/10 | 2/8 / 2/8 |
| Watermelon Bomb `wild-3` | potato 1.5 / potato 0.5 | 35 → 33 | 10/10 → 10/10 | 0/10 → 4/10 | 5/10 → 5/10 | 5/8 / 5/8 |
| Foot Brawl `wild-4` | foos blind / foos | 60 → 60 | 0/10 → 7/10 | 3/10 → 1/10 | 10/10 → 6/10 | 3/8 / 3/8 |
| Croc River Raft `sky-1` | raft both / raft 4 | 19 → 33 | 10/10 → 10/10 | 10/10 → 10/10 | 10/10 → 10/10 | 8/8 / 8/8 |
| Dodge Brawl `sky-2` | dodgeball blind / dodgeball 0.3 | 9 → 17 | 0/10 → 7/10 | 4/10 → 0/10 | 9/10 → 4/10 | 5/8 / 3/8 |
| Wind Gauntlet `sky-3` | randwalk / center | 75 → 75 | 10/10 → 10/10 | 0/10 → 0/10 | 10/10 → 3/10 | 4/8 / 3/8 |
| Roller Rush Duo `sky-4` | coaster 1.5 / coaster 2,1 | 42 → 42 | 10/10 → 10/10 | 0/10 → 0/10 | 10/10 → 10/10 | 8/8 / 7/8 |
| Gear Bash `mech-1` | randwalk / brawl | 59 → 48 | 10/10 → 10/10 | 0/10 → 0/10 | 0/10 → 3/10 | 3/8 / 0/8 |
| Laser Dodge `mech-2` | randjump / laser 0.15 | 43 → 60 | 10/10 → 10/10 | 0/10 → 0/10 | 5/10 → 4/10 | 3/8 / 0/8 |
| Robot Rumble `mech-3` | randwalk / mashplay | 60 → 60 | 10/10 → 10/10 | 0/10 → 0/10 | 8/10 → 2/10 | 5/8 / 0/8 |
| Conveyor Chaos `mech-4` | randwalk / belt | 75 → 75 | 10/10 → 10/10 | 0/10 → 0/10 | 10/10 → 8/10 | 7/8 / 3/8 |
| Cannon Blast `pirate-1` | randwalk / thrower | 27 → 40 | 1/10 → 8/10 | 1/10 → 0/10 | 6/10 → 6/10 | 3/8 / 1/8 |
| Sinking Ship `pirate-2` | loop 1.5 / tiles | 34 → 36 | 10/10 → 10/10 | 1/10 → 0/10 | 7/10 → 5/10 | 2/8 / 8/8 |
| Treasure Scramble `pirate-3` | randwalk / coins 0.25 | 60 → 60 | 10/10 → 10/10 | 0/10 → 0/10 | 10/10 → 7/10 | 6/8 / 3/8 |
| Olympic Sprint `pirate-4` | sprint 6 / sprint 6,1 | 19 → 30 | 10/10 → 10/10 | 0/10 → 0/10 | 6/10 → 4/10 | 6/8 / 4/8 |
| Ring Rumble `classic-1` | randwalk / brawl | 90 → 73 | 10/10 → 9/10 | 0/10 → 0/10 | 2/10 → 4/10 | 1/8 / 1/8 |
| Gem Grab `classic-2` | randwalk / coins 0.25 | 60 → 60 | 10/10 → 10/10 | 0/10 → 0/10 | 10/10 → 5/10 | 5/8 / 2/8 |
| Paint Panic `classic-3` | randwalk / paint | 60 → 60 | 10/10 → 10/10 | 10/10 → 1/10 | 10/10 → 2/10 | 4/8 / 1/8 |
| Crate Brawl `classic-4` | randwalk / thrower | 28 → 46 | 0/10 → 4/10 | 6/10 → 2/10 | 7/10 → 8/10 | 3/8 / 1/8 |
| Mallet Mash `classic-5` | randwalk / mashplay | 60 → 60 | 10/10 → 10/10 | 0/10 → 0/10 | 10/10 → 7/10 | 6/8 / 0/8 |

"Idle last" in the 2v2 games (Foot Brawl, Dodge Brawl) can never be 10/10:
when the idle player's team wins, they are ranked 2nd.

## What changed, by cause

1. **Knock-back that lasts (`physics.ts`).** The speed limit was a hard clamp:
   a 34 u/s shove was cut to walking pace one frame later, so nobody could be
   knocked anywhere. Now only a player's own input is held to the limit; speed
   above it bleeds off at 3 per second, ceiling 40 u/s. Walking is unchanged.
   Three places added an impulse on every frame of contact and relied on the
   clamp to throw it away (rolling logs, gear bars); they now carry at a
   bounded speed.
2. **Bots were 26-35 % slower than a player in every foot race.** A bot walks
   at 75 / 85 / 94 % stick and gets no sprint bonus; a player holding the stick
   over gets +15 %. In Gem Grab, Treasure Scramble, Paint Panic, Mallet Mash,
   Robot Rumble, the throw fights and The Great Escape, bot pace is now set against
   the player's directly (about 83 / 90 / 96 / 100 % by difficulty).
3. **Bots chose targets badly.** Random rival from any side (ring games),
   nearest rival from out of range while standing still (throw fights), a
   random spot on the floor (Paint Panic), the puck's current position
   (hockey), loot only after it had been falling for 0.66 s (collecting), a
   dodge direction re-rolled every frame (Dodge Brawl), random steering onto
   the kerb (kart). Each is replaced by the obvious sensible choice, scaled by
   difficulty.
4. **Seat order decided ties, and the player sits in seat 0.** `rankBy`, the
   hockey ranking and the loot pick-up loop all favoured the first player.
   Ties are now split by knock-out time, then a coin; the nearest hero takes a
   piece of loot.
5. **Clocks and pacing numbers.** Climb 60 → 75 s with a slower pace; ring
   games 90 → 75; Slip & Slide 120 → 90; hockey 120 → 75; Snowball 100 → 75;
   Floor Is Lava 121 → 196 tiles (the stated 1 s tile rule untouched); Musical
   Chairs songs 4-9 → 12-19 s and stop-the-music boxes rarer; raft top speed
   21 → 12 with a 70 s clock; sprint top speed 22 → 12; cannon 20 → 15 and
   crate 18 → 14 damage.
6. **Frame-rate bugs.** Kart kerb scrub and boat bank scrub were per-frame
   multipliers (a different penalty at every frame rate); both are per-second.

## Games that still miss a target, and why

Plainly, worst first.

- **Night Heist** — still bimodal: 60 s when a bot is the cop (robber bots
  almost never blind a bot cop), 13-20 s when an idle player is the cop. Decent
  script 0/10. Exposure now builds up over the night instead of resetting, but
  the real problem is that robber bots do not hunt the cop. Needs bot work I
  did not get to.
- **The Great Escape** — 16-24 → 37 s, still short and bimodal (11-55 s). A player
  guard still catches all three bots every time (in 17-25 s, was 6-9 s); as a
  runner the decent script is caught first in most matches. Runner bots corner
  themselves.
- **Dodge Brawl** — 9 → 17 s with an active player. Six lives per team go
  quickly even with slower balls and 2.4 s of invulnerability. Idle is last
  7/10 (was ranked 3rd 9/10); the other 3 are team wins.
- **Blast Zone / Crate Brawl / Cannon Blast** — idle is last 5/10, 4/10, 8/10
  (was 0-1/10) and 2nd in most of the rest: three bots fight each other around
  the pick-ups and the survivor finds the idle player last. A random walker is
  2nd in 5-7 of 10 for the same reason. Decent script wins 8/10 in Crate Brawl.
- **Croc River Raft, Roller Rush Duo** — decent script wins 10/10. Raft is co-op (you
  either reach the flag or not) and only its pacing was changed (19 → 33-39 s);
  Roller Rush Duo was not touched at all this round.
- **Too easy for the decent script (60-80 %)**: Snowball Smash 7/10, Rolling
  Logs 7/10, Conveyor Chaos 8/10, Treasure Scramble 7/10, Mallet Mash 7/10 (2/10
  on its twin Robot Rumble — 10 matches is noisy), Race Kart 6/10.
- **Too hard**: River Rush decent script 1/10 (unchanged from round 1; only the
  frame-rate fix was made).
- **Under 45 s**: Slip & Slide 36, Floor Is Lava 37 (was 23), Watermelon Bomb
  33 (not touched), Sinking Ship 36 (not touched), Raft 33-39, Sprint 30 (a
  200 m dash; it was 17), Cannon Blast 40, Roller Rush Duo 42.
- **Easy / normal / hard still do not differ** in: Watermelon Bomb, Race Kart,
  River Rush, Wind Gauntlet, Raft, Roller Rush Duo, Sprint, Dodge Brawl. Sinking
  Ship is inverted (decent script 2/8 on easy, 8/8 on hard): better bots crowd
  the last planks and fall first. Not investigated.
- **Foot Brawl** — the decent script's team still wins every match (it is
  always 1st or 2nd).
- **Paint Panic** — fixed as asked (random walk 10/10 → 1/10, decent 10/10 →
  2/10) but difficulty barely shows (4/8, 2/10, 1/8).
- **Online difficulty** — server bots still have one skill level (the offline
  "normal"). Threading a difficulty through needs `rooms.ts` / `index.ts`,
  which are not my files. Not done.

## Things to look at (close to a rule)

- **Dodge Brawl ranking inside a team**: was lives then hits, now hits then
  lives — it follows the "N hits" shown on the result card. Before, a teammate
  who stood at the back and never threw finished above the one who won.
- **Tie-breaks**: dead-even results are split by a coin tossed at the start of
  the match instead of by seat. An honest tie can now go against the player.
- **Climbing pace**: a clean climb now takes about 29 s on the ice and 16 s on
  the volcano before knocks, against 17 / 15 s. The mountain is the same length.

## Server (the 21 online games)

Mirrored in `server/src/freesim.ts`, `sim.ts`, `hockeysim.ts`: the soft speed
limit, climb pace / knocks / cadence, log carry, wind ramp, projectile damage,
and the bot behaviour of offline normal. Clocks changed in
`server/src/catalog.ts`. Checked by stepping the built sims directly (seat 0
idle or a crude script, seats 1-3 server bots, 6 matches each): all 21 games
run to a result, idle is last in 6/6 for 16 games and 4-5/6 for Blast Zone,
Cannon Blast, Crate Brawl and Rolling Logs; lengths 40-90 s. Online was not
played by a person.

## How each game is won, and what a good player does

For the tips shown before a match.

**Frostbite**
- *Ice Hockey Brawl* — keep the puck out of your own goal; 10 points, lose one
  each time you concede. Move to where the puck is GOING, not where it is.
- *Slip & Slide* — bump rivals through the ice wall, 3 lives. Ice does not
  stop you: turn back for the middle early, and hit people who are already
  near the wall from the inside. Grab the lightning box.
- *Snowball Smash* — most hits in 75 s. Pick up, get close (throws auto-aim at
  the nearest rival), throw, keep moving sideways.
- *Avalanche Run* — first to the top. A boulder throws you back down and stuns
  you; step sideways early, it is quick now. Holding UP alone loses.

**Inferno**
- *Lava Hockey* — as Ice Hockey.
- *Floor Is Lava* — last one standing. Every tile falls 1 s after a touch:
  keep walking onto fresh tiles and keep an escape route; jump gaps.
- *Blast Zone* — last one standing, bombs splash. Throw from mid range and do
  not stand next to your own target.
- *Volcano Rush* — first to the top. Boulders bounce off the walls and the
  guardian lobs fireballs at the leader: watch the shadows, sidestep.

**Dune**
- *Race Kart* — most laps in 60 s. Stay off the kerbs (they scrub speed),
  hold SPEED, use items when someone is ahead.
- *Musical Chairs* — sit when the music stops; one chair too few. Stay close
  to a chair and react within about a second.
- *The Great Escape* — runners: stay away from the guard until dawn, grab shoes.
  Guard: cut runners off at the gaps rather than following them.
- *Night Heist* — robbers: shine torches on the cop together to blind him.
  Cop: stay out of the light, tag robbers to stun them, survive until dawn.

**Wildwood**
- *River Rush* — first to the finish. Stay mid-river: touching a bank all but
  stops the boat. Hold SPEED on the straights.
- *Rolling Logs* — 3 lives, do not get rolled off. Jump each log just before
  it reaches you; a slow log needs a second hop.
- *Watermelon Bomb* — do not hold the melon when it goes BOOM; last one left
  wins. Pass within half a second.
- *Foot Brawl* — 2v2, first to 3 goals. Get behind the ball and smash it
  toward their goal.

**Sky**
- *Croc River Raft* — paddle to the flag before the clock. Alternate sides to go
  straight; paddle hard through the rapids or the raft flips.
- *Dodge Brawl* — 2v2, hit rivals with balls, 3 lives. Catch a ball to cost the
  thrower a life; sidestep the ones you cannot catch.
- *Wind Gauntlet* — 3 lives, do not get blown off. The wind turns slowly and
  gets stronger than you can walk: stand upwind of the middle before each gust.
- *Roller Rush Duo* — 2 v 2 cart race, first to 100 m. Tap SPEED UP steadily
  (about twice a second) rather than mashing.

**Mech**
- *Gear Bash* — shove rivals off, 3 lives. Jump the spinning bars or they
  carry you to the edge.
- *Laser Dodge* — 3 lives. Jump each beam as it reaches you; stand in the
  outer half where a beam passes quickly.
- *Robot Rumble* / *Mallet Mash* — most hits in 60 s. Run to the nearest
  target (gold is worth more); use the shockwave when two or more are close.
- *Conveyor Chaos* — 3 lives. Run against the belt and expect it to reverse
  every 8 s.

**Pirate**
- *Cannon Blast* / *Crate Brawl* — last one standing. Pick up, close in, throw,
  move. Standing still gets you picked off.
- *Sinking Ship* — last one on deck. A plank cracks 2 s after you step on it:
  leave before it goes, toward planks with other planks around them.
- *Treasure Scramble* / *Gem Grab* — most pieces in 60 s. Go for the nearest
  piece, start moving while it is still falling, leave one a rival will
  clearly reach first.
- *Olympic Sprint* — first over 200 m. Tap in rhythm (about 7 a second), press
  DASH every time it is ready, punch a runner alongside you.

**Classic**
- *Ring Rumble* — shove rivals off a shrinking ring, 3 lives. Hit people who
  are near the rim, from the inside; go back to the middle when you are out
  past three quarters.
- *Paint Panic* — most tiles in 60 s. Walk in straight lines over tiles that
  are not yours (the leader's first); drop the bomb where few tiles are yours.

## Verified by running / not verified

- `npm run build` and `cd server && npm run build`: clean.
- `QA_BASE=http://localhost:3023/ scripts/qa/all.sh quick` on the final build:
  all scripts passed (155 checks).
- Headless sweep: 33 games x 3 scripts x 10 matches on normal (table above),
  plus 8 matches each of the decent script on easy and hard.
- Server sims: 21 games x 2 policies x 6 matches, stepped directly.
- **Not verified**: no match was played by a person or watched in a browser;
  the feel of the new knock-back, the slower climb and the slower sprint needs
  human eyes. FPS was not measured (Floor Is Lava draws 196 tiles instead of
  121). Online client prediction with the new speed limit was only exercised
  by the QA online flow, not checked for rubber-banding.
