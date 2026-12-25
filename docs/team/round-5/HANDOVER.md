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
