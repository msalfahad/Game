# Round 3 — server reliability

Branch `team3/server` (from `000a624`). Author: the server reliability agent.

**The answer to "why does nothing online work": the old free Render server is
gone, and the file that would create a new one (`render.yaml`) would most
likely not have built.** As far as I remember Render's documentation, it sets
`NODE_ENV=production` for the build, and then a plain `npm ci` skips the build
tools (TypeScript, Vite). The second half I ran, in a clean checkout:
`NODE_ENV=production npm ci && npm run build` fails; with `--include=dev` it
passes. That is fixed, and the rest of this round makes the server safe to run
and honest to the player while it wakes up.

Everything below is marked **RAN** (I ran it and saw the result) or **READ**
(from reading code or from memory of a provider's documentation — not proven
here). Nothing on Render, GitHub Actions, Upstash or a real phone could be run
from the sandbox; those are listed under "Not verified".

---

## What the owner must do

1. Merge this branch, then follow **`docs/SERVER-SETUP.md`** (about 10 minutes,
   phone is enough): create the server on Render from the blueprint, copy its
   address, test `…/health`, put the address in the GitHub variable
   `GAME_SERVER_URL`, run the "Deploy to GitHub Pages" workflow, tap PLAY ONLINE.
2. Decide about scores. On the free plan XP, wins and the leaderboard are
   erased whenever the server restarts or wakes up. Either accept that, add the
   free online backup (Upstash, steps in the guide), or pay for a disk.
3. Decide about the wake-up wait (up to a minute after 15 quiet minutes on the
   free plan). Choices with costs are in the guide: free + uptime pinger (0),
   Render Starter (about 7 USD a month), or a small Gulf server (about 5–12 USD
   a month, lowest lag from Kuwait, needs a developer for an hour).
4. Tell me what you see on the first real deploy — the first build on Render
   is the one thing I could not run.

---

## Capacity (RAN)

Simulated phones (`scripts/load/loadtest.mjs`): every room has 4 human
players (the heaviest case), each sends random input 30 times a second and
plays best-of-5 series back to back. The server ran in a Docker container
limited to the CPU share and 512 MB of each plan (Node 24). The load generator
ran on the same 4-core machine, shared with five other agents, over loopback —
so treat single numbers as ±20 % and remember that no real internet is in them.

| Instance | Verdict | Players |
|---|---|---|
| **0.1 CPU / 512 MB** (Render Free size) | smooth enough for a family | **4–8**, 12 still worked; 20 degraded; 40 unplayable |
| **0.5 CPU / 512 MB** (Render Starter size, small VM) | comfortable | **about 100** (25 full rooms); 150 playable; 200 over the limit |
| unthrottled core | 200 players used 43 % of one core | not pushed further |

Memory is never the limit (about 100–120 MB at 200 players). The limit is CPU,
and a third of that CPU is the kernel writing snapshots to sockets.

All runs: 0 client errors, 0 unexpected disconnects, 0 uncaught server errors,
and all counters back to 0 after the players left.

| run (2 min unless noted) | clients | cpu % of a core mean/max | tick ms mean/p95/max | ticks >33 ms | loop lag ms p95/max | snapshots/s per client | gap between snapshots ms p95/p99/max | freezes >250 ms | input→ack ms p50/p95 | rss MB max | kB/s per client |
|---|---|---|---|---|---|---|---|---|---|---|---|
| native, no limit | 40 | 13.5/18.5 | 0.26/0.39/23.2 | 0 | 0.93/22.9 | 30.1 | 34.3/35.7/67.8 | 0 | 18.4/32.2 | 100.5 | 8.7 |
| native, no limit (1.5 min) | 200 | 43.2/47.8 | 0.19/0.36/7.8 | 0 | 1.25/11.8 | 29.8 | 35.8/38.3/60.9 | 0 | 17.8/33.1 | 122 | 9.0 |
| 0.5 CPU | 40 | 15.9/21.2 | 0.34/0.64/7.7 | 0 | 0.98/68.8 | 30.0 | 34.8/36.8/101.7 | 0 | 18.4/32.8 | 84.4 | 9.2 |
| 0.5 CPU | 100 | 27.9/31.9 | 0.30/0.56/67.4 | 8 | 1.25/72.9 | 29.6 | 35.9/40.5/109 | 0 | 18.9/33.5 | 98.7 | 9.3 |
| 0.5 CPU, `--single-threaded-gc` | 100 | 24.4/28.9 | 0.33/0.81/58.6 | 4 | 1.89/60.0 | 29.7 | 36.6/40.1/98.2 | 0 | 19.8/33.6 | 101.5 | 9.8 |
| 0.5 CPU | 150 | 33.5/39.5 | 0.35/1.22/58.2 | 13 | 6.27/119.6 | 27.6 | 46.1/80.1/158.8 | 0 | 20.8/37.8 | 100.5 | 8.6 |
| 0.5 CPU | 200 | 45.8/49.8 | 0.27/0.51/80.3 | 61 | 8.1/102.7 | 26.3 | 65.1/102.5/190.6 | 0 | 20.4/39.6 | 106.6 | 8.4 |
| **0.5 CPU, 20-minute soak** | 40 | 13.4/16.8 | 0.37/1.08/66.2 | 9 | 1.67/66.9 | 29.8 | 36.3/39.3/103.4 | 0 | 18.5/33.4 | 98.5 | 10.4 |
| 0.1 CPU | 4 | 4.1/5.7 | 0.95/2.22/67.9 | 6 | 1.43/286 | 29.1 | 36/98.1/323 | 4 | 16.7/33.5 | 81.8 | 8.7 |
| 0.1 CPU | 8 | 6.3/8.1 | 0.61/1.11/98.1 | 5 | 1.12/275.7 | 28.5 | 35.7/99.9/308.6 | 8 | 20.5/33.8 | 83.5 | 8.2 |
| 0.1 CPU, `--single-threaded-gc` | 8 | 5.1/7.9 | 0.71/2.05/81.2 | 5 | 1.88/92.9 | 29.0 | 36.1/98.9/202.7 | 0 | 17.7/33.4 | 83.5 | 10.6 |
| 0.1 CPU | 12 | 6.9/9.1 | 0.61/1.34/69.8 | 6 | 1.64/270.8 | 28.5 | 36.2/100.2/301.8 | 12 | 18.8/33.6 | 84.8 | 8.9 |
| 0.1 CPU | 20 | 9.2/10.1 | 0.50/0.46/100.5 | 17 | 4.99/189.5 | 26.8 | 67/100.6/205.3 | 0 | 20.1/53.8 | 83.5 | 9.8 |
| 0.1 CPU | 40 | 9.5/10.1 | 0.82/0.84/204.2 | 127 | 59.7/290.4 | 18.1 | 100.3/105.4/307.8 | 109 | 25.2/104.5 | 88 | 5.9 |

How to read it: 30 snapshots a second is perfect (one every 33 ms). On 0.1 CPU
the container is paused by the host whenever it uses up its 10 ms of CPU per
100 ms, so even 4 players see one snapshot in a hundred arrive about 0.1 s
late. That is the price of the free size and cannot be tuned away.

**One thing could be tuned.** On 0.1 CPU with the default settings, 5 of 6
two-minute runs (4, 8, 8, 8, 12 players) froze *every* player once for about
0.3 s at the same moment. The freezes line up with Node's memory cleaner: its
helper threads burn the container's whole CPU allowance at once. With
`--single-threaded-gc` 0 of 4 runs froze (worst gap 0.2 s); with
`--v8-pool-size=1` 0 of 3; pinned to one core 0 of 3. Small samples, but the
direction is consistent, and at 0.5 CPU the flag also cost nothing (24 % CPU
vs 27 %, throttled 22 times vs 39). `render.yaml` now starts Node with
`--single-threaded-gc`. The Docker image does not (a VM normally has a whole
core, where the default is right).

**Mobile data:** 8–11 kB/s received per phone in a match, about 30–40 MB per
hour. Upload is tiny.

### Soak: 20 minutes, 40 players, 0.5 CPU / 512 MB (RAN)

176 games, 34 finished series, 0 errors, 0 freezes, 29.8 snapshots a second.

| | fresh server | after a 2-minute run, players gone | after the 20-minute run, players gone |
|---|---|---|---|
| JavaScript heap, right after a forced clean-up | 11.2 MB | 13.3 MB | 13.7 MB |
| process memory (rss) | 76–77 MB | 85.9 MB | 98.0 MB |

- **Heap returns to baseline**: 13.7 MB after 176 games against 13.3 MB after
  12 games — 0.4 MB apart. (Both are above the 11.2 MB of a server nobody has
  touched: code that is loaded on first use stays loaded.) During play the heap
  stayed between 15 and 19 MB with no upward trend (lowest value in each
  5 minutes: 15.1, 15.9, 15.6, 15.5 MB). I see no leak that grows with games
  or with time.
- **rss does not go back down** — it stays at its high-water mark (98 MB),
  which is normal for Node (freed memory is kept for reuse, not returned to
  the system). It was still creeping up, more and more slowly: 90.3 → 93.4 →
  97.2 → 97.9 MB average per 5 minutes. At that size it is harmless on 512 MB,
  but I did not run for hours, so "rss is flat for ever" is not proven.
- Rooms, series, games, players and sockets all read 0 afterwards.

### Where the CPU goes (RAN, CPU profile at 200 players)

kernel socket writes 34 %, socket.io parser/encoder 11 %, Node internals 9 %,
**the game simulations 9 %**, socket.io 7 %, engine.io 6 %, garbage collection
4 %, `index.js` 4 %, ws 3 %, `rooms.js` 2 %.

So there is no cheap bottleneck outside the sims left to fix on the server
side; the cost is "30 snapshots a second to every phone". The lever is in the
ONLINE developer's code, not mine, and I did not touch it: sending snapshots
20 times a second instead of 30 (the client already interpolates) would cut
roughly a third of the CPU and of the players' mobile data. Worth a round of
its own with a real-phone feel test.

---

## What I verified by running

**Deploy kit**

- Clean clone of the base commit: `npm ci && npm run build` for the client and
  the server, production start, every route (`/`, `/healthz`, `/leaderboard`,
  `/sw.js`, manifest, 404s, socket.io handshake). Worked on Node 22.
- `NODE_ENV=production npm ci && npm run build` in a clean clone: **fails**
  before the fix, passes after (`--include=dev`).
- **The exact `buildCommand` and `startCommand` from `render.yaml`**, with the
  blueprint's environment plus `NODE_ENV=production`, `PORT=10000`, in a clean
  clone inside a Node 24.24 container: builds, starts, `/health` shows the
  commit, the limits (30) and "temporary folder (lost on redeploy)"; smoke test
  against it 17/17; stops in 1.7 s with exit code 0.
- Docker image built from a clean clone of commit `6840310` (Node 24.24, runs
  as user `node`, 418 MB): health check goes `healthy`, `/health` shows the
  commit, smoke test against the container 17/17, `docker stop` 0.3 s with
  exit code 0.
- `docker compose` stack with Caddy (image pre-built, `DOMAIN=localhost`):
  HTTPS with Caddy's own certificate, HTTP→HTTPS redirect, WebSocket upgrade
  101, smoke test through Caddy 17/17 over WebSocket and over polling,
  `TRUST_PROXY=1` reports the real client address, restart of the game
  container 2.1 s.
- A data volume created by the old image (owned by root): the new image says
  `accounts.unwritable` in the log and in `/health`; the one-line `chown` in
  `docs/GULF-SERVER.md` fixes it.

**Production behaviour** (`node scripts/load/smoke.mjs`, 32/32 in about 70 s,
and `node scripts/load/ops-test.mjs`, 11/11 in about 30 s)

- `/health`: version, commit, Node version, uptime, sockets, players, TVs,
  rooms, queue, series, games, tick time, event-loop lag, CPU, memory, traffic,
  error counters, where scores are saved, allowed sites.
- Allowed sites: the game's GitHub Pages site, the server's own address and
  localhost are let in; any other web site is refused with a reason the player
  sees within seconds, and the log names the site and the setting.
- Sign-in over WebSocket and over polling only; a quick-play match delivers
  about 30 snapshots a second.
- Graceful stop: players are told (`server:shutdown`), scores are written,
  the process exits 0 inside the grace time.
- Scores survive a restart when `DATA_DIR` is kept; `/health` warns when it is
  a temporary folder.
- `MAX_CONNECTIONS=3`, four phones at once: three in, one told "server full".
  **This found a real bug in my own first version** (all four were refused).
- `MAX_CONN_PER_IP`: the next socket from one address is refused, and accepted
  again after one leaves.
- A phone that goes silent (process frozen, connection left open) is removed
  after ping interval + timeout: 5.2 s with 2 s + 3 s; production uses
  10 s + 20 s.
- Crash policy: one uncaught exception plus one unhandled rejection — server
  keeps running, players stay connected, both are counted in `/health`, one
  log line each with the stack. Five uncaught exceptions inside a minute —
  players are told, scores saved, exit code 1 (the host restarts it).
- Online backup of scores (`scripts/load/backup-test.mjs`, 11/11) against a
  local stand-in for Upstash: upload after a change, restore on an empty disk,
  a dead store never stops the server from starting.

**The player's side of a sleeping server** (`scripts/load/flow-connect.mjs`,
17/17, real browser at phone size)

- Before: the client stopped retrying after 9 attempts (measured: 36.9 s)
  while the screen kept saying "waking" until 75 s — a server that needed 40 s
  to wake could never be joined without tapping again.
- Now: CONNECTING → WAKING THE SERVER with a seconds counter and a progress
  bar → joins by itself 0.3 s after the server answers; "still starting" after
  a minute; at 90 s a card that says what happened with a TRY AGAIN button;
  CANCEL works at any time; a refused site or a full server is told at once.
- A server restart while in the lobby shows "the game server was updated and
  restarted", and PLAY ONLINE works again.
- While signed in, the phone asks `/healthz` every 4 minutes (so a free host
  does not fall asleep mid-party) and stops when the connection is gone.

**Final build**

- `node scripts/tv-socket-test.mjs`: **68 passed, 0 failed**.
- `node scripts/load/smoke.mjs` 32/32, `ops-test.mjs` 11/11,
  `backup-test.mjs` 11/11, `flow-connect.mjs` 17/17.
- `QA_BASE=http://localhost:3033/ scripts/qa/all.sh quick`: unused PASS,
  flow-back 31/31, flow-storage 18/18, flow-online 29/29, flow-misc 29/29,
  flow-sw 11/11, **flow-input 36/37 — the suite's exit code was 1.** See
  "Open point" below.
- After those runs my server on :3033 had been up 27 minutes: 0 sockets,
  0 rooms, 0 games, 0 uncaught errors.

## Verified by reading only

- Sticky sessions are not needed: one process holds every room, there is one
  instance, and a phone that starts on polling upgrades on the same instance.
  (Polling and WebSocket both RAN through Caddy.) `render.yaml` and the guide
  say "one instance only".
- Render facts (free = 0.1 CPU / 512 MB, sleeps after 15 minutes, no disk;
  Starter = 0.5 CPU, about 7 USD; disk about 0.25 USD per GB; `NODE_VERSION`
  variable; `RENDER_GIT_COMMIT`; "first proxy" for the client address) are
  from memory of Render's documentation. Prices in the guide are marked
  approximate.
- Node 20 is past its end of life; everything is moved to Node 24 (the Docker
  runs above are on 24.24, the native runs on the sandbox's 22.24).

## Not verified / not done

- **Nothing was run on Render.** The blueprint is parsed and its two commands
  were run exactly, but the first real deploy is unproven.
- **GitHub Actions**: the new `server-check.yml` and the edited `deploy.yml`
  parse as YAML and their steps were run by hand; the workflows themselves
  have never run.
- **Upstash**: tested against a local stand-in only.
- **Whether Render counts the 4-minute `/healthz` request as activity** (the
  guide says so, and names the uptime pinger as the fallback).
- **Real phones, real networks, lag from Kuwait**: none measured. The lag
  figures in the guide are estimates from distance and say so.
- `docker compose build` itself (the stack test used a pre-built image); the
  image was built with a stand-in base image that trusts the sandbox proxy —
  the repo's `Dockerfile` is otherwise unchanged from what was tested.
- The 200-player runs are 1.5–2 minutes; the 20-minute soak is at 40 players.
- Scores are still one JSON file on one instance. Fine for this size; not a
  database.

## Open point: `flow-input` check "stays put afterwards"

In the final QA quick run one check of `scripts/qa/flow-input.mjs` failed:
an offline match against bots, the hero is left standing for 3 seconds and
must not move more than 0.3 units; it moved 0.35.

I ran that script 14 more times, alternating between the untouched base
commit and my build (RAN):

| build | passed | failed (always this one check) |
|---|---|---|
| base `000a624` | 6 | 1 |
| this branch | 4 | 3 |

So it fails on the base commit too. The match is not seeded (`Math.random`)
and the bots can bump a standing hero, which fits a random failure. None of
my client code runs in an offline match — `connect()` is never called and the
two new modules do nothing when loaded (READ). But 3 of 7 against 1 of 7 is
too few runs to prove the rates are equal, so I am reporting it as it is
rather than calling it green: **6 of the 7 quick-suite scripts pass every
time; `flow-input` passes 36/37 or 37/37 depending on the run.** The script
belongs to the TESTER; making that check deterministic (no bots near the
hero, or a seeded match) would settle it.

---

## Fixes, by commit

| Commit | What |
|---|---|
| `0ced771` | `/health`; allowed-sites list (`ALLOWED_ORIGINS`, safe default) with readable refusals; `TRUST_PROXY`; ping 10 s / timeout 20 s; graceful stop that tells players; crash policy; one-line structured logs; connection limits; warning when scores are on a temporary folder. New `server/src/config.ts`, `metrics.ts`, `health.ts`, `lifecycle.ts`, `backup.ts`. |
| `a5708be` | `scripts/load/smoke.mjs` and `lib.mjs` (simulated phone). |
| `f4fbb93` | Per-address connection rate follows `MAX_CONN_PER_IP`; `/healthz` readable from the Pages site. |
| `e867f33` | Dockerfile: Node 24, non-root, health check follows `PORT`, build installs dev tools; `.dockerignore`; compose: `TRUST_PROXY`, log rotation, `init`, stop grace. |
| `b11ec31` | `render.yaml` that builds (`--include=dev`, Node 24, `TRUST_PROXY=first`); new workflow `server-check.yml` (separate from the Pages deploy, never blocks it); warning-only `GAME_SERVER_URL` check in `deploy.yml`; `loadtest.mjs`, `backup-test.mjs`, `flow-connect.mjs`. |
| `df12e21` | Client connect path: live status and progress, retry that does not stop early, clear error card with TRY AGAIN, "server restarted" notice. New `src/net/wake.ts`, `src/ui/connecting.ts`. |
| `faf9441` | "Server full" counted sockets still waiting at the gate (found by my own test). |
| `65fd0dd` | 4-minute keep-awake request while signed in; free plan capped at 30 sockets; TV shows why it was refused. |
| `d36a9bc` | `--single-threaded-gc` on Render; `/health` reports live memory. |
| `0eca024`, `b83b81a` | `docs/SERVER-SETUP.md` (new), `docs/GULF-SERVER.md` (updated), `server/package.json` (`engines`, `smoke`, `loadtest`). |
| `6840310` | `scripts/load/ops-test.mjs` (limits, silent phone, crash policy), added to the CI check. |

## Files I changed that belong to other agents

All small, all in the connection path or a one-line hook:

- `server/src/guard.ts` (+3 lines): `guardedInterval` reports each tick's
  duration to the metrics.
- `server/src/rooms.ts` (+13 lines): a read-only `stats()` method at the end of
  `Lobby`, used by `/health`.
- `server/src/index.ts`: start-up and shutdown only (config, health, gate,
  lifecycle, backup); the message handlers are untouched.
- `src/net/client.ts`: `connect()` only (plus the `serverRestartAt` field and
  the keep-awake timer).
- `src/ui/online.ts`: the connect call, its error handler and the wording of
  the disconnect notice.
- `src/ui/tv.ts` (3 lines): status text from the new connect path.

## For the other developers

- **ONLINE**: the snapshot rate is the capacity lever (see "Where the CPU
  goes"). Also: `enterOnline` still does `store.remove('ba-server')` on a
  failed connect — with a build-time `GAME_SERVER_URL` that is harmless, but a
  player who typed an address by hand loses it after one failure; I worked
  around it in the retry button instead of changing your logic.
- **TESTER**: `public/sw.js` excludes `/healthz` from caching but not
  `/health`; nothing in the client fetches `/health`, so nothing is broken,
  but adding it would be tidy. `scripts/load/flow-connect.mjs` uses your
  `scripts/qa/lib.mjs` — if its exports change, that test needs the same
  change.
- The server now refuses web sites it does not know. A fork on another
  address needs `ALLOWED_ORIGINS` (the refusal message says so).

## Round 4, if there is one

1. Run the first real Render deploy with the owner and fix whatever the real
   platform says.
2. Snapshot rate 30 → 20 with the ONLINE developer, measured with this load
   kit before and after.
3. A two-hour soak, and a 200-player run of 20 minutes.
4. Measure real lag from a phone in Kuwait to Frankfurt and to a Gulf VM, and
   replace the estimates in the guide.
