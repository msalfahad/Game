# Run the game server in the Gulf (lowest lag from Kuwait)

*Advanced option, for a developer. The simple, free way to get online play
working is [SERVER-SETUP.md](SERVER-SETUP.md) (Render, 10 minutes, no
programming). Come here when you want the lowest lag and no "waking the
server" wait.*

Ping is distance. Render's closest region (Frankfurt) is roughly 90-130 ms from
Kuwait; a server in the Gulf is roughly 15-40 ms (estimates from distance — not
measured by us from Kuwait). This guide puts the **whole game** (client +
multiplayer server) on one small VM with automatic HTTPS.

> Prices, free tiers and region availability change — check the provider's
> page before you commit. Nothing here needs more than 1 vCPU / 1-2 GB RAM.

## 1. Pick a VM region

| Provider | Gulf region | Region id |
|---|---|---|
| Google Cloud | Doha, Qatar | `me-central1` |
| Google Cloud | Dammam, Saudi Arabia | `me-central2` |
| AWS | Bahrain (opt-in region) | `me-south-1` |
| AWS | UAE | `me-central-1` |
| Azure | UAE North | `uaenorth` |
| Oracle Cloud | Dubai / Jeddah (has an Always-Free tier; capacity varies) | `me-dubai-1` / `me-jeddah-1` |

Any of them works — choose by price and what your account already has. Pick
**Ubuntu 22.04/24.04**, 1-2 GB RAM, and allow inbound **TCP 80 and 443** (plus 22 for SSH).

Size and cost: the server is light. In our load test a container limited to
half a CPU core and 512 MB carried 100 simulated players (25 full rooms)
smoothly while using about 100 MB of memory — see
[team/round-3/server.md](team/round-3/server.md). The smallest VM of any
provider is enough: expect roughly 5-12 USD a month (Oracle's Always-Free tier
costs nothing when it has capacity), plus a little for traffic — a phone in a
match downloads about 33 MB an hour.

Google Cloud example:

```bash
gcloud compute instances create bash-arena \
  --zone=me-central1-a --machine-type=e2-small \
  --image-family=ubuntu-2204-lts --image-project=ubuntu-os-cloud \
  --tags=http-server,https-server
gcloud compute firewall-rules create allow-web --allow=tcp:80,tcp:443 \
  --target-tags=http-server,https-server
```

## 2. Get a domain name pointing at the VM

HTTPS needs a name. Free option: make one at https://www.duckdns.org (e.g.
`basharena.duckdns.org`) and set its IP to the VM's public IP. Any domain you
own works too (add an A record).

## 3. Install and start

SSH into the VM, then:

```bash
curl -fsSL https://get.docker.com | sudo sh
git clone https://github.com/msalfahad/Game.git && cd Game
git checkout claude/awaiting-info-wfsny5     # or main once merged
echo "DOMAIN=basharena.duckdns.org" | sudo tee .env      # remembered for every later command
GIT_SHA=$(git rev-parse --short HEAD) sudo -E docker compose up -d --build
```

The first build takes a few minutes (it downloads Node and builds the game).
Caddy fetches a free HTTPS certificate on first start (takes ~30 s). Then open
`https://basharena.duckdns.org` — that URL is the full game and plays online
with zero setup. Accounts and XP persist in a Docker volume (`game-data`)
across restarts and updates.

Update later (do it when nobody is playing — the restart ends running matches;
players see "the game server was updated" and tap PLAY WITH FRIENDS again):

```bash
git pull && GIT_SHA=$(git rev-parse --short HEAD) sudo -E docker compose up -d --build
```

What the stack does for you, all checked with this exact compose file:

- HTTPS and HTTP→HTTPS redirect by Caddy; WebSockets pass through it with no
  extra configuration, and no "sticky sessions" are needed (one game process).
- The game runs as an unprivileged user, restarts by itself after a crash or a
  reboot, and its logs are capped at 30 MB.
- `TRUST_PROXY=1` is set, so the server sees each player's real address
  (check: `https://<your-domain>/health?whoami=1` shows your own IP).
- If the game is also published on another web address, allow it:
  add `ALLOWED_ORIGINS=https://that.site` to `.env` and run the update command.
  The GitHub Pages site `msalfahad.github.io` and the VM's own domain are
  always allowed.

Back up the scores now and then:
`sudo docker compose cp game:/data/accounts.json ./accounts-backup.json`.

Upgrading a VM that ran an older build of this image (it ran as root): give the
data to the new user once —
`sudo docker compose run --rm -u root game chown -R node:node /data`.
`/health` says `"saved":"nowhere (folder not writable)"` if this is needed.

## 4. Make the GitHub Pages site use it too (optional)

In the GitHub repo: **Settings → Secrets and variables → Actions → Variables →
New repository variable**: name `GAME_SERVER_URL`, value
`https://basharena.duckdns.org`. The next deploy bakes it in, so
msalfahad.github.io/Game connects to the Gulf server by default (players
with an old saved server are moved over automatically).

## 5. Check it's healthy

- `https://<your-domain>/health` should start with `{"ok":true` and show the
  version, the commit, players, rooms, tick time and
  `"saved":"disk (DATA_DIR)"`. (`/healthz` is the short yes/no version.)
- `sudo docker compose ps` should show `game` as `healthy`.
- In-game, the PLAY WITH FRIENDS button should connect in a second or two (no
  "waking the server" wait — a VM never sleeps like Render's free tier).
- Logs: `sudo docker compose logs -f game` — one line per event, and one
  `stats` line a minute while players are connected (players, games, tick
  time, lag, CPU, memory).
- From your own computer, the full check:
  `node scripts/load/smoke.mjs https://<your-domain>`.

## Why not just stay on Render?

Render stays a fine fallback and the easiest start (`render.yaml`, Frankfurt,
[SERVER-SETUP.md](SERVER-SETUP.md)). Its free plan sleeps after 15 idle minutes
(~1 min to wake), has a tenth of a CPU core and no disk; a small always-on VM
in the Gulf fixes all three and is the biggest single lag improvement
available. The price is that somebody has to look after the VM.
