# Round 5 — rules for every worker agent

You are a worker agent on "Bash Arena" (Three.js browser party game: 33 one-minute mini-games, 4 players on phones,
bots fill seats, optional TV screen; repo msalfahad/Game). A leader session hands out tasks, merges and tests. Code map
and sandbox tools: /tmp/claude-0/s/691903547355/scratchpad/BRIEF.md (its "READ-ONLY" rules do not apply to you).

## Workspace
- You work in YOUR OWN git worktree (your current directory; confirm with `pwd`, it must NOT be /home/user/Game).
  FIRST command: `git checkout -B team5/<your-agent-name> 8f9f85d` (the live build plus the leader's latest fixes).
- Dependencies: `ln -s /home/user/Game/node_modules node_modules` and
  `ln -s /home/user/Game/server/node_modules server/node_modules` (git-ignored; never commit them).
- Build: `npm run build` (= tsc + vite) and, if you touch server/, `cd server && npm run build`.
- Your own server on YOUR port only:
  `PORT=<port> DATA_DIR=/tmp/claude-0/s/691903547355/scratchpad/<agent>/data setsid nohup node server/dist/index.js > /tmp/claude-0/s/691903547355/scratchpad/<agent>/srv.log 2>&1 & echo $! > /tmp/claude-0/s/691903547355/scratchpad/<agent>/pid`
  Stop it by killing THAT pid. NEVER use pkill/killall with a name pattern; never touch :3001 or another agent's port.
- Testing: the QA harness is in scripts/qa (read scripts/qa/README.md and scripts/qa/lib.mjs: launch, newPage,
  gotoTitle, startGame, turbo, runFor, checker). `?debug=1` exposes `window.__ba = { engine, input, match, party }`.
  Put temporary probes in scripts/qa/_name.mjs and delete them before you finish; keep useful permanent tests.
  Chromium is at /opt/pw-browsers/chromium (the harness knows). Only 4 CPU cores are shared: ONE browser at a time.
- Look at your own screenshots with the Read tool before you claim something looks right. Main target: a phone,
  390x780 portrait, touch.

## Hard rules
1. Do NOT change the rules of a mini-game (how you win, what the player does). Numbers, bot behaviour, visuals,
   effects, UI and explanation text are fine.
2. Stay inside the files your task names; list any other file you had to touch.
3. Everything must build cleanly and be verified by RUNNING the game. Do not claim what you did not run; report
   failures and unfinished parts plainly, with numbers.
4. Small logical commits on your branch. End every commit message with exactly:
   Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>
   Claude-Session: https://claude.ai/code/session_017AkbF2icokzwCkctfGVYfV
   NEVER push, never merge, never touch /home/user/Game's checked-out branch. No model names anywhere in the repo.
5. Nothing may lower the frame rate on a mid-range phone. No new files over 100 kB.
6. User-facing English text you add or change needs its Arabic twin in src/data/i18n-ar.ts (keyed by the English text).
7. Original work only: never name or copy another publisher's game.

## Final reply (under 300 words, plain language)
Branch, worktree path, commits (hash + one line), files touched outside the assignment, what you verified by running
(numbers, screenshot paths), what is NOT done or NOT verified.
