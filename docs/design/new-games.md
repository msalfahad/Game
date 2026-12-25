# Six proposed mini-games (not built — for decision)

Game types that are popular in party games and that Bash Arena does not have
yet. All six are original designs: one thumb on a phone, readable on a TV,
no words needed to play, 4 players (bots fill empty seats), 45–75 seconds.
Scoring follows the party rule that already exists: 10 / 6 / 3 / 1 points by
finishing place.

Concept pictures: Higgsfield gallery, generated 2026-12-25, in this order.

## 1. Lightning Tap (reaction duel)

- **Idea:** everyone stands still and waits. When the lamp turns green, the
  first to tap fires a boxing glove and scores.
- **Controls:** one big button.
- **Rules:** 7 rounds. The lamp turns green after a random 1.5–5 s. First tap
  after green = 3 points, second = 1. A tap before green is a false start:
  you sit out that round. From round 4 there are fake signals (the lamp
  flashes yellow, a horn sounds) to bait false starts.
- **Win:** most points after 7 rounds; a tie is settled by one sudden-death round.
- **Length:** about 45 s.
- **Online note:** each phone measures its own reaction time from the moment
  it shows green, and the server compares those times — so a player on a slow
  connection is not at a disadvantage.

## 2. Bumper Tanks (arena shooter)

- **Idea:** toy tanks in a small maze of brick walls and crates. Shots bounce
  off walls once.
- **Controls:** stick to drive; the cannon points where you drive; FIRE button
  (one shot every 0.8 s). The round ⚡ button stays the hero's ability.
- **Rules:** 3 lives each. A hit costs a life and gives 1.5 s of shield. Crates
  break and sometimes drop a pick-up (triple shot, speed, shield). After 40 s
  the walls start closing in.
- **Win:** last tank rolling; placing by order of knock-out.
- **Length:** 60–75 s.

## 3. Neon Trails (cut the others off)

- **Idea:** every rider leaves a wall of light behind. Touch any wall — yours
  or someone else's — and you are out.
- **Controls:** tap the left or right half of the screen to turn 90°.
- **Rules:** riders never stop. Speed rises slowly. Each rider has one BOOST
  (the ⚡ button). When a rider is out, their walls fade after 2 s so the arena
  opens up again.
- **Win:** last rider moving. Best of 3 short rounds; placing by total.
- **Length:** 3 rounds of about 20 s.

## 4. Boom Volley (2 v 2)

- **Idea:** volleyball with a bomb. The fuse burns only while the bomb is on
  your side of the net.
- **Controls:** stick to move, one button to hit (hold longer = higher).
- **Rules:** each side has its own fuse of 8 s. Sending the bomb over the net
  pauses your fuse and starts theirs. The bomb explodes on the side whose fuse
  runs out, or if it touches the sand: the other team scores. First team to 5.
- **Win:** the team; inside a party both winners get 1st-place points, both
  losers 3rd-place points (as the existing 2 v 2 games do).
- **Length:** about 70 s.

## 5. Polar Curl (aim and slide)

- **Idea:** slide your stone down the ice to stop on the target — and knock
  the others off it.
- **Controls:** drag back and release, like a slingshot (direction + power).
  While the stone slides, rub the screen to sweep: the stone goes a little
  further and straighter.
- **Rules:** everyone slides at the same time, 4 stones each, one every 10 s —
  no waiting for turns. Stones collide and push each other.
- **Win:** after the last stone, the stone nearest the centre scores 5, then
  3, 2, 1; a player's best two stones count.
- **Length:** about 55 s.

## 6. Doodle Guess (pictures only — works in every language)

- **Idea:** one player draws on the phone, the drawing appears live on the TV
  and on the other phones, and the others pick what it is from four PICTURE
  cards. No words anywhere, so it plays the same in any country.
- **Controls:** the drawer draws with a finger (one colour, an undo button);
  guessers tap one of four picture cards.
- **Rules:** 4 rounds, each player draws once, 12 s per drawing. The drawer
  is shown one random picture out of a set of about 300 everyday things
  (pizza, bicycle, cat, umbrella, rocket…). The three wrong cards are chosen
  from the same category so the guess is not trivial. A correct guess scores
  by speed (3 / 2 / 1); the drawer scores 1 for each correct guesser. One
  guess per round.
- **Win:** most points after 4 rounds.
- **Length:** about 70 s.
- **Note:** the only game that needs a screen everyone can see less than the
  others do — it also works phone-only.

## What each needs to build (rough)

| Game | New work | Size |
|---|---|---|
| Lightning Tap | reaction timing, lamp prop, online fairness | small |
| Neon Trails | grid movement, trail walls | small |
| Polar Curl | slingshot control, stone physics (reuses the ice rink) | medium |
| Bumper Tanks | tank model, bouncing shots, maze | medium |
| Boom Volley | ball arc physics, net, 2 v 2 bots | medium–large |
| Doodle Guess | drawing sync online, 300 picture cards | large |
