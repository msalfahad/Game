# Round 5 handover — paused by the owner, to continue the following Wednesday

Everything below is saved on GitHub in backup branches. **Nothing from this
round is live**: the live branch `claude/awaiting-info-wfsny5` is still at
`64ea2d3`. The owner's rule stands: ask before pushing to the live branch.

## Branches

| Backup branch | What it holds | State |
|---|---|---|
| `claude/backup-round5-leader` | Live build + the finished fixes below + this note | Built; test run on the merged build was in progress when paused |
| `claude/backup-round5-wind` | Wind Gauntlet (`sky-3`) | Five feature commits + a WIP commit; agent had not reported |
| `claude/backup-round5-heist` | Night Heist (`dune-4`) | ONE WIP commit only (`maze.ts` rewritten, +861/-203); nothing verified |
| `claude/backup-round5-foot` | Foot Brawl (`wild-4`) | Five commits (scoring retune, stadium look, how-to); agent had not reported |
| `claude/backup-round5-dance` | Winner dances + locker base | Five feature commits + a WIP commit; agent had not reported |

All four agent branches start from `8f9f85d`. None has been reviewed, merged
or tested by the leader. Their agents were stopped mid-work, so treat every
claim in their commit messages as unverified until re-run.

## Finished on the leader branch (not live)

- A picture that fails to load is retried twice, then hidden (Zap showed as a
  "?" box on the owner's iPhone). Test: `scripts/qa/flow-img.mjs`.
- Winners' stage picture behind the final results (offline, party, TV):
  `public/maps/winners.webp`.
- Race Kart: trailing bots hold SPEED more (gentle catch-up). Measured with
  `scripts/qa/kart-balance.mjs`: effect within noise. If the owner still wins
  easily, raise `BOT_BOOST` / `BOT_BOOST_CAP` in `src/game/games/kart.ts`.
- Medal + score labels over the heroes no longer overlap.
- Pick-ups have their own shape, badge and ring per kind (merged from
  `team5/pickups`). Open from that agent: no icon in the banner/HUD
  (`drawPickupIcon` is exported for it), kart and boat items still emoji,
  `scripts/qa/pickups.mjs` not in `all.sh`, online Wind Gauntlet has no
  pick-ups.

## The owner's reports that the paused branches answer

1. Wind Gauntlet: nobody ever falls; wind direction not shown; wants stronger
   wind and the island tilting with it; island must NOT get smaller.
2. Night Heist: bot cop chain-stunned him for 10-15 s; robber bots do not help;
   the robber who shines on the cop longest should place first (rule change he
   asked for); labels overlap, black boxes, maze too dark.
3. Foot Brawl: "PlayStation 1 graphics"; "impossible to win, we can't score".
4. Winner dance: one free dance per hero; more dances, caps, glasses, clothes
   through streaks and packs. Caps / glasses / clothes are NOT started; the
   dance agent was asked to measure head-bone attach points first.

The exact briefs given to each agent, with measurable targets, are in the
leader session; the shared rules are in `WORKER-RULES.md` beside this file.

## Next steps, in order

1. For each of wind, foot, dance: check out the branch, build, run its own
   test scripts (`scripts/qa/` — look at what the branch added), look at
   screenshots, then merge into the leader branch one at a time.
2. Heist: read the WIP diff of `src/game/games/maze.ts`; decide whether to
   finish it or restart from the brief. `scripts/qa/heist.mjs` is its test.
3. Run `scripts/qa/all.sh merged`, `scripts/party-socket-test.mjs`,
   `scripts/tv-socket-test.mjs`, `scripts/tv-browser-test.mjs`.
4. Show the owner pictures and ask before pushing to the live branch.

## Things learned this round

- Never stop a server with `pkill -f "node server/dist/index.js"`: it kills
  every agent's server. Kill by pid or by port.
- Four agents with browsers is the limit on this 4-core machine.
- Higgsfield pictures can be fetched through `sandbox_exec` with
  `image_paths` (JPEG, under 512 KiB per call). Sound files cannot.
- Still open from earlier rounds: see `docs/team/LEADER-PLAN.md`.

## Test run on the leader branch (`9cae418` build, after the pick-ups merge)

`scripts/qa/all.sh merged` + extras, 31 min, no agents running:

- PASS: unused, gpu-leak 19/19, sweep 33/33, flow-back 38/38, flow-storage
  18/18, flow-input 122/122, flow-online 30/30, flow-party 179/179, flow-misc
  31/31, flow-sw 11/11, flow-phone 30/30, flow-img 4/4, layout 33/33, fit
  264/264, sideways 11/11, pickups 27/27, party-socket 94/94, tv-socket
  119/119.
- FAIL, new: `size` 12/13 — the game script is 314 kB (brotli), budget 310 kB.
  The pick-up art added about 4 kB. Trim it or raise the budget on purpose
  before this goes live.
- FAIL, known from earlier rounds: `games` frame budget, 9 of 33 games over
  `scripts/qa/perf-baseline.json` (inferno-2 draw calls +60 %; wild-3, sky-2,
  sky-4, mech-1, mech-3, classic-3, classic-4, classic-5 triangles +23-39 %).
  Still needs a decision: reduce the art or accept and re-baseline.
- Not run: `scripts/tv-browser-test.mjs`, `scripts/reconnect-browser-test.mjs`,
  load tests.

## Added after the pause: The Great Escape (`dune-3`)

Owner on the live build: "all players are too slow, slow motion" and "flooring
are so not clear". On the leader branch (not live):

- Everyone runs 30 % faster (`PACE` in `src/game/games/chase.ts`), on paved
  stone instead of loose sand (full grip, no sand wobble). A bot guard runs at
  93 % of guard speed so matches do not get shorter.
- Pale stone floor with a tinted middle room, teal walls, dark rocks: the
  walls, floor, rocks and desert were all the same orange.
- `scripts/qa/chase-balance.mjs`, 12 matches each. Before: player guard caught
  all three in 3 of 4 (32 s); with a bot guard, all caught in 7 of 8 (30 s).
  After: player guard 2 of 2 (27 s); bot guard 9 of 10 (31 s).
- Open: the script's runner (runs straight away from the guard) never escapes,
  before or after. A bot guard may be too strong against a human runner; needs
  a smarter runner script, or the owner's own impression, to judge.

## The Great Escape: red-rock fort (owner's pick)

The owner rejected the teal walls ("no green") and then the brick look, and
picked the **fort** layout out of three shown. What is in `chase.ts` now:

- Walls: each corner is one clean L-shaped red rock, built like the mesas
  around the yard (sloping slab plus a smaller darker tier, the mesas' two
  colours). The owner turned down, in order: teal, bricks, a pile of small
  stones. The corner boulders use the mesas' darker rock.
- One big boulder is wedged into each inside corner, flush with both walls. The
  four small loose rocks left a pocket behind them where a hero could hide or
  get stuck. Pushing into every corner from three angles and pulling back: free
  every time.
- Layouts are data (`MAZES`): walls, rocks, bot waypoints, spawn distance. Bot
  links come from line of sight, so a new layout needs no hand-written graph.
  `?maze=2` (pinwheel) and `?maze=3` (four rocks) still exist for a look; the
  game uses the fort.
- Wall sliding for the player: with the thumb at 45 degrees into a wall the hero
  keeps 91 % of full pace (was about 71 %).
- Runner bots route around the guard. Bot guard eased (`GUARD_BOT` 0.93 to 0.87).
- Scenery (dunes, cacti, rocks) can no longer lie on the yard.

Checks on this build: frame budget and HUD pass for dune-3, gpu-leak 19/19,
sweep dune-3 1/1, flow-input 122/122 (run on the build before the stone look;
movement code unchanged since). Balance, 10 scripted matches: the bot guard
still catches all three in 8 of 9 (about 30 s of 60). Still lopsided towards
the guard, as it was before this work. Not on the live branch.
