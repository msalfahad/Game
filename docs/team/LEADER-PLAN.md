# Leader plan (round 5) — ON HOLD until the owner says go

How the team works: the leader (the main session) studies, combines the
findings and hands out tasks. Each worker agent gets its own isolated copy of
the game (git worktree), one area of files, a written brief and a test it must
pass. Workers never push. The leader merges one branch at a time, runs the
whole test suite, and asks the owner before any push.

Status on 2026-12-25: build `64ea2d3` is live. The owner asked to pause work on
the games after it. Nothing below has been started.

## What four research agents found (combined)

Act on these first — they are cheap and they block other things:

1. **The name "Bash Arena" is already used** by another browser game on game
   portals (found by web search; not opened). Settle the name before any
   trademark filing or marketing.
2. **"Olympic Sprint" must be renamed**: "Olympic" is a specially protected
   word. Suggested: "Deck Dash" or "Harbour Sprint".
3. **Friends on phones can play only 21 of the 33 games** (`server/src/catalog.ts`
   leaves out every 2 v 2, 1 v 3 and co-op game, plus Musical Chairs, Watermelon
   Bomb, Race Kart, the Sprint and Floor Is Lava).
4. **A party can deal three or four games of the same kind** (`pickPartyGames`
   in `src/net/protocol.ts` limits games per world, not per mechanic).
5. **Prizes cannot be trusted yet**: the daily streak lives only in the phone's
   browser, accounts have no email, and the free server plan forgets scores.
6. **Hero art is AI-made**, which is weak copyright protection in some
   countries; a human artist's pass and a registered trademark matter more.
7. Never tested by four real people in one room on real phones and a real TV.

## Decisions the owner still has to make

| # | Decision | Leader's recommendation |
|---|---|---|
| 1 | Game name, given the clash | Pick a new, unused name before launch |
| 2 | Rename "Olympic Sprint" | Yes |
| 3 | World Tour (places + local announcer) | Yes, pilot on Ice Hockey first |
| 4 | Which new games to build | Lightning Tap, then Greedy Chests, Crown Keeper, Polar Curl |
| 5 | Weak games | Retire from parties: Cannon Blast, Crate Brawl, Croc River Raft |
| 6 | Prizes | Cosmetic only; streak counts days played; one free freeze a week |
| 7 | Money | Host Pass first ($4.99 at launch), store after players return on their own |

## Tasks for six worker agents (when un-paused)

| Agent | Task | Files it owns | Done when |
|---|---|---|---|
| 1 Accuracy A | Play games 1-17 against their own rules card; report every mismatch with a capture; fix clear bugs without changing rules | `src/game/games/*` of those games | each game: card and play agree, sweep passes |
| 2 Accuracy B | Same for games 18-33 | the other games' files | same |
| 3 Balance | Bots: Night Heist robbers hunt the cop together, Great Escape runners split up; Dodge Brawl lasts 45 s+; bots target the healthiest player in throw fights; one game per mechanic in a party | bot code, `protocol.ts` picker | script win-rates inside the targets of `docs/team/round-2/gamer-results.md` |
| 4 Fun | Podium awards for all four, grudge banner, crowd reactions on the TV, a bot gloats when it beats a human, podium picture to share | `src/ui/online.ts`, `src/ui/tv.ts`, new award code | flow-party + tv tests pass |
| 5 World Tour pilot | "Fuji Frost Rink": six announcer lines with a speech bubble and a small translation, played on the TV / host screen only, never over a hero's own line | new `src/core/announcer.ts`, hockey hooks | works with sound off (bubble only) |
| 6 Online | Server versions of Watermelon Bomb and Musical Chairs; join a running party from the TV's code | `server/src/*sim.ts`, `catalog.ts` | party-socket + loophole tests pass |

Later rounds: prize ladder and cosmetics (needs decision 6), region servers,
Host Mode (teams, bracket, trophy), new games (needs decision 4).

## World Tour: places for the 33 games (proposal)

Rules: one specific real place per map, named by landscape, no flags, borders,
religious phrases, soldiers or leaders; jokes are about animals, food, weather
and crowds, never about people. A native speaker checks every recorded line.

| Game | Place | Game | Place |
|---|---|---|---|
| Ice Hockey Brawl | Japan, lake under Mount Fuji (built) | Croc River Raft | Kenya, Mara River |
| Slip & Slide | Russia, Lake Baikal ice | Dodge Brawl | USA, school gym |
| Snowball Smash | China, Harbin ice festival | Wind Gauntlet | Turkey, Cappadocia balloons |
| Avalanche Run | Nepal, Himalaya | Roller Rush Duo | USA, boardwalk fun park |
| Lava Hockey | Iceland, volcano fissure | Gear Bash | Switzerland, inside a watch |
| Floor Is Lava | Indonesia, Java volcano | Laser Dodge | South Korea, concert stage |
| Blast Zone | Spain, fireworks festival | Robot Rumble | China, tech market |
| Volcano Rush | Philippines, Mayon volcano | Conveyor Chaos | Japan, conveyor sushi bar |
| Race Kart | Gulf desert circuit | Cannon Blast | Caribbean port |
| Musical Chairs | Egypt, Cairo café | Sinking Ship | Norway, fjord |
| The Great Escape | Australia, sheep station | Treasure Scramble | Italy, Rome fountain |
| Night Heist | England, hedge maze | the Sprint | Greece, ancient stadium |
| River Rush | Germany, Rhine castles | Ring Rumble | Mexico, wrestling ring |
| Rolling Logs | Canada, lumber river | Gem Grab | South Africa, penguin beach |
| Watermelon Bomb | Thailand, floating market | Paint Panic | India, colour festival street |
| Foot Brawl | Brazil, Rio beach | Crate Brawl | France, market square |
| | | Mallet Mash | England, seaside pier |

Announcer lines, six per language (start, score, knocked out, 10 seconds,
winner, taunt). Japanese samples are generated in Higgsfield (2026-12-25):

| Moment | Japanese | Reading | Meaning |
|---|---|---|---|
| Start | 試合開始！ | Shiai kaishi | Match start! |
| Score | 決まった！ | Kimatta | It's in! |
| Knocked out | 脱落！ | Datsuraku | Eliminated! |
| 10 seconds | 残り10秒！ | Nokori jū-byō | 10 seconds left! |
| Winner | 優勝！ | Yūshō | Champion! |
| Taunt | 覚悟しろ！行くぞ！ | Kakugo shiro! Iku zo! | Brace yourself! Here I come! |

## New games, ranked (none built)

Rules of the first six are in `docs/design/new-games.md`. The research adds:

1. **Lightning Tap** — build first; 5 rounds, ignore reaction times under 100 ms.
2. **Greedy Chests** — four chests worth 1-4 gems, everyone secretly taps one;
   alone on a chest you take it, shared chest gives nothing. No reflexes needed.
3. **Crown Keeper** — one crown, a bump knocks it loose, most seconds wearing it wins.
4. **Polar Curl** — without the sweeping; rank by each player's closest stone.
5. **Memory Floor** — nine picture tiles flip over; stand on the one the TV shows.
6. **Flock Fakers** (1 v 3) — three hide among sheep, one seeker has four pokes.
7. **Boulder Ball** (2 v 2), **Egg Heist** (2 v 2), **Freeze!** (1 v 3), **Count the Flock**.

Change before building: Neon Trails (unfair with network delay; use stick
steering), Boom Volley (make it flat and top-down). Park: Doodle Guess (bots
cannot draw; only when four humans play). Bumper Tanks only as a replacement
for a throwing fight.

Best 12 for the PLAY rotation today: Ring Rumble, Paint Panic, Ice Hockey
Brawl, Snowball Smash, Laser Dodge, Volcano Rush, Treasure Scramble, Slip &
Slide, Blast Zone, Robot Rumble, Sinking Ship, Wind Gauntlet.

## Prizes and money (proposal)

- Earned currency ("Peanuts"), one level per 150 XP. Streak counts days
  *played*: day 3 a trail, day 7 a hat, day 14 a dance, day 30 a golden podium
  effect. One free streak freeze a week; a break drops to the last milestone,
  never to zero. Mastery per game at 5 / 15 / 40 wins. Nothing gives power.
- Never sell random boxes (banned or age-restricted in several countries).
  Treat the game as a children's product: no free chat, no free-typed names
  for under-13s, no personalised ads.
- Host Pass $7.99 once ($4.99 at launch): tournaments, room themes, podium
  photo card; joining stays free. Store items $2.99-7.99, nothing under $2.99
  (fixed payment fees). Season pass only past about 20,000 monthly players.
- Sell through a merchant-of-record service (it handles tax and refunds);
  local card payment for Kuwait. A web shop avoids the app stores' 15-30 %.
- Watch four numbers before spending on marketing: 25 % return next day, 8 %
  after a week, each host brings 2 new players, 1 % of players pay.

## Growth and worldwide play (proposal)

- One room = one server; choose the region by the host's delay. Order: Gulf,
  Frankfurt, US East, Singapore, São Paulo.
- Loops: join code on the TV all party long, podium picture with a "beat us"
  link, a daily party with the same five games for everyone, streamer mode
  (the stream is the TV), a host kit for schools and offices.
- Earliest warning signs: under 60 % of joiners finish game one; PLAY AGAIN
  under 40 %; under 30 % of parties have two humans.
