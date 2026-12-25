# Set up the online game server

*For the owner. No programming. About 10 minutes on a phone.*

The game has two parts:

- **The website** (https://msalfahad.github.io/Game/) — already works. It is the
  game itself, and playing against bots works without anything else.
- **The game server** — a small computer on the internet that PLAY WITH FRIENDS,
  the party rooms, the LEADERBOARD and WATCH ON TV all talk to. **This is the
  part that is missing today.** This page creates it, free, on a service called
  Render.

You need: your GitHub account (the one that owns the game) and a browser.
Button names on Render and GitHub change a little from time to time — if a
name below is not exactly what you see, pick the closest one.

---

## Part 1 — Create the server (Render)

1. Open **https://render.com** in your browser. Tap **Get Started** and choose
   **GitHub** to sign in with your GitHub account.
2. You are now on the Render "dashboard". Tap **+ New** and choose **Blueprint**.
3. Render shows your GitHub repositories. Find **Game** and tap **Connect**.
   - If the list is empty, tap **Configure account** (or **Connect GitHub**),
     choose your account, allow access to **Game**, and come back.
4. Fill in the two boxes:
   - **Blueprint name:** `bash-arena`
   - **Branch:** `claude/awaiting-info-wfsny5`
     (if your developer told you everything was moved to `main`, choose `main`)
5. Render reads the file `render.yaml` from the game and shows one service
   called **bash-arena** on the **Free** plan. Tap **Deploy Blueprint**
   (on some screens the button says **Apply**).
6. Wait. The first build takes 3 to 6 minutes. It is ready when the service
   shows a green **Live**.

## Part 2 — Copy the server address and test it

7. Tap the service **bash-arena**. Under its name is its address. It looks like
   `https://bash-arena.onrender.com` (yours may have a few extra letters, like
   `https://bash-arena-x7k2.onrender.com`). Tap the copy icon next to it.
8. **Test it:** paste the address into your browser and add `/health` at the
   end, for example `https://bash-arena.onrender.com/health`.
   You should see a page of text that begins with `{"ok":true`.
   **That means the server is working.**
   (If you open the address without `/health` you get the game itself, served
   by your new server.)

## Part 3 — Tell the website where the server is (GitHub)

9. Open **https://github.com/msalfahad/Game** in your **browser** (not the
   GitHub app — the app does not have this setting). If the page looks cut
   off on a phone, open the browser menu and choose **Desktop site**.
10. Tap **Settings** → **Secrets and variables** → **Actions** → the
    **Variables** tab → **New repository variable**.
11. Fill in:
    - **Name:** `GAME_SERVER_URL`
    - **Value:** the address you copied — starting with `https://`, with
      nothing after `.com` (no `/health`, no `/` at the end, no spaces)

    Tap **Add variable**.
12. Rebuild the website so it learns the address: tap the **Actions** tab →
    **Deploy to GitHub Pages** (in the list on the left) → **Run workflow** →
    choose the same branch as in step 4 → green **Run workflow** button.
    Wait for the green tick (2 to 3 minutes).

## Part 4 — Check that online play works

13. Open the game: **https://msalfahad.github.io/Game/**
    (if it was already open, close it and open it again).
14. Tap **PLAY WITH FRIENDS**.
    - If nobody has played for a while you see **WAKING THE SERVER…** with a
      bar and a seconds counter. That is normal on the free plan and takes up
      to a minute. Then you are in.
    - If the server is awake you are in within a second or two.
15. On a second phone open the game, tap **PLAY WITH FRIENDS**, and join the first
    phone's party with its 4-letter code (or its invite link).
16. Tap **LEADERBOARD** on the title screen: it should open (it is empty until
    someone wins an online series).

**You are done.**

---

## If something does not work

| What you see | What it means | What to do |
|---|---|---|
| Render says **Build failed** or **Deploy failed** | The server could not be built | Tap **Logs**, copy the last 20 lines and send them to your developer. Then try **Manual Deploy → Deploy latest commit** once. |
| `…/health` keeps loading for a long time | The free server is asleep and is starting | Wait one minute, then reload the page. |
| `…/health` shows an error page from Render | The service is not **Live** | Open the service on Render and look at its status and **Logs**. |
| `/health` works, but the game says **"The game server did not answer"** | The website does not know the right address | Check step 11: the value must be exactly the address, with `https://`, and nothing after it. Then do step 12 again, then close and reopen the game. |
| The game says **"This web site is not allowed to use that game server"** | You opened the game from an address the server does not know | Render → **bash-arena** → **Environment** → **Add environment variable**: name `ALLOWED_ORIGINS`, value = the address of the site (for example `https://play.example.com`). Save. |
| The game says **"The game server is full right now"** | More players than the server accepts | Try again in a few minutes, or move to a paid plan (see below). |
| The game says **"…awake, but the game connection could not be made"** | The Wi-Fi or mobile network blocks the connection | Try mobile data instead of Wi-Fi (or the other way round). |
| **WAKING THE SERVER…** for a minute each time you start | The free plan sleeps after 15 quiet minutes | Normal. To remove it, see "The server sleeps" below. |
| XP, wins and the leaderboard went back to zero | The free plan has no disk; scores are erased when the server restarts or wakes up | See "Keep the scores" below. |
| Everyone was thrown out of a match at the same moment | The server restarted (an update was installed, or Render moved it) | Tap **PLAY WITH FRIENDS** again. Updates restart the server, so install them when nobody is playing. |
| Play is jumpy for everyone | Too many players for the plan, or the server is far away | Open `/health` and look at `"loopLag"`: if `p95Ms` is above 15 the server is too weak (move to a paid plan). If it is small, the distance is the cause (see the Gulf option below). |

A developer can see everything the server knows about itself at `/health`:
players, rooms, games, how long each game step takes, memory, and where scores
are saved.

---

## The server sleeps — your choices

The free plan stops the server after 15 minutes without visitors and needs up
to a minute to start it again. The game shows this honestly ("WAKING THE
SERVER… 23 s so far") and connects by itself as soon as the server is up.
While at least one phone is signed in to PLAY WITH FRIENDS, the game quietly asks
the server "are you there?" every 4 minutes, so it should not fall asleep in
the middle of a party. (We tested that the phone sends this; whether Render
counts it could only be checked on Render itself — if a party is ever cut off
after 15 minutes, use choice B.)
If you want the wait gone completely:

| Choice | Cost per month (approx.) | Wake-up wait | Lag from Kuwait | Scores kept | Good | Not so good |
|---|---|---|---|---|---|---|
| **A. Render Free** (what Part 1 creates) | 0 | up to 1 minute after 15 quiet minutes | medium (server in Frankfurt) | No — unless you add the free backup below | Free, 10 minutes to set up | The wait; a small processor: fine for one or two families at once (see "How many players") |
| **B. Render Free + an "uptime pinger"** — a free service such as UptimeRobot opens `…/healthz` every 5 minutes so the server never falls asleep | 0 | none while the pinger works | medium | No — unless you add the free backup below | Free, removes the wait | Uses up the whole free monthly allowance of one account (enough for exactly one always-on server); Render may change its free rules; still the small processor |
| **C. Render Starter** (paid) | about 7 USD, plus about 0.25 USD for a 1 GB disk | none | medium | Yes, with the disk | Always on, 5x the processor, scores on a real disk, no technical work | Costs money; server still in Frankfurt |
| **D. A small server in the Gulf** (Bahrain / UAE / Qatar / Saudi) — see [GULF-SERVER.md](GULF-SERVER.md) | about 5 to 12 USD depending on the provider (Oracle has a free tier when it has capacity) | none | **lowest** | Yes | Best feel for players in Kuwait, always on | Needs a developer for about an hour, and someone to keep it updated |

Honest notes: prices are approximate and change — check the provider's page
before paying. The lag figures are not measured from Kuwait by us; distance
says Frankfurt is roughly 90–130 ms away and a Gulf server 15–40 ms. For a
party game Frankfurt is playable; the Gulf server is what makes it feel
instant.

**To set up choice B:** make a free account at https://uptimerobot.com → **New
monitor** → type **HTTP(s)** → URL: your server address followed by `/healthz`
→ interval **5 minutes** → **Create**.

**To move to choice C:** Render → **bash-arena** → **Settings** → **Instance
type** → **Starter**. Then add the disk as described under "Keep the scores",
option 2, and in **Environment** change `MAX_CONNECTIONS` from `30` to `150`.

---

## Keep the scores (XP, wins, streaks, leaderboard)

The server keeps every player's scores in one small file. A player's phone
remembers a secret key; the server matches it to the scores.

- On a server **with a disk** the file survives everything.
- On the **free plan there is no disk**: each time the server restarts, is
  updated, or wakes up from sleep, the file is gone — every player starts
  again at 0 XP and the leaderboard is empty. Nothing else is lost (the game,
  heroes and settings live on the phone).

Three ways to keep them — pick one:

**1. Free: an online backup (Upstash).** The server copies the file to a free
online database and fetches it back when it starts empty.

1. Open **https://upstash.com**, sign up (you can use GitHub).
2. **Create database** → type **Redis** → name `bash-arena` → pick a region in
   Europe → plan **Free** → **Create**.
3. On the database page find the **REST API** box. Copy the two values shown
   there: the **URL** (`https://….upstash.io`) and the **token** (a long line
   of letters).
4. Render → **bash-arena** → **Environment** → add two variables:
   `STORE_URL` = the URL, `STORE_TOKEN` = the token → **Save**. The server
   restarts by itself.
5. Check: open `…/health` — it now says `"saved":"disk + online backup"`.

   *Honest note: this was tested against a local copy of the Upstash
   interface, not against Upstash itself. Check step 5 after you set it up,
   and after the first finished online game look for `"lastOkSecAgo"` with a
   number in `/health`.*

**2. Paid Render plan: a disk.** Render → **bash-arena** → **Disks** → **Add
disk**: name `bash-arena-data`, mount path `/var/data`, size 1 GB. Then
**Environment** → add `DATA_DIR` = `/var/data` → **Save**. `/health` then says
`"saved":"disk (DATA_DIR)"`. (Disks need the Starter plan or higher.)

**3. Gulf server (choice D):** nothing to do, it has a disk.

---

## How many players, and how much mobile data

Measured with simulated phones playing full matches (4 real players in every
room, which is the heaviest case), on a test machine limited to the same size
as each plan. Real hosts differ a little; treat these as a guide.

| Plan | Processor | Plays smoothly with | Beyond that |
|---|---|---|---|
| **Render Free** | a tenth of a core | **1 or 2 full rooms (4–8 players)**; 12 players still worked. Updates arrive 28–29 times a second (30 is perfect). Because the processor is so small there is a short hitch of about 0.1 s every few seconds, and now and then one of 0.2 s. Fine for a family evening, not for a tournament. | 20 players: the game slows for everyone (27 updates a second, frequent 0.1 s hitches). 40 players: unplayable (18 a second). The blueprint therefore stops at 30 connections and tells later arrivals "the server is full". |
| **Render Starter**, or any small VM | half a core | **about 100 players (25 full rooms)**: 29.6 updates a second, 99 of 100 updates arrive within 0.05 s, no freeze longer than 0.13 s. 20 minutes non-stop with 40 players: 176 games, 0 errors, memory steady. | 150 players: still playable (27.6 a second). 200: stutter (26 a second). |
| A VM with one whole core | one core | 200 players used under half of it (not limited in this test) | not measured |

Memory is never the limit: 200 players used about 110–120 MB of the 512 MB.

- **Mobile data:** a phone in a match receives about **8 to 11 kB per second —
  roughly 30 to 40 MB per hour of play** — and sends very little.
- A full report with all numbers is in
  [team/round-3/server.md](team/round-3/server.md).

---

## For a developer

Settings (all optional — the defaults work on Render and in Docker):

| Variable | Meaning | Default |
|---|---|---|
| `PORT` | port to listen on (Render sets it) | `3001` |
| `DATA_DIR` | folder for `accounts.json` — put it on a disk | `./server-data` (`/data` in Docker) |
| `ALLOWED_ORIGINS` | extra web sites that may connect, comma-separated; `https://*.example.com` and `*` work | the repo's GitHub Pages site, the server's own address and localhost are always allowed |
| `TRUST_PROXY` | proxies in front: `0`, `1` (Caddy), `2`…, or `first` (Render) — check with `/health?whoami=1` | `0` |
| `PING_INTERVAL_MS` / `PING_TIMEOUT_MS` | socket keep-alive | `5000` / `10000` |
| `MAX_CONNECTIONS` / `MAX_CONN_PER_IP` | socket limits; a refused phone is told "the server is full" | `400` / `40` (`render.yaml` sets 30 for the free plan) |
| `STORE_URL` / `STORE_TOKEN` / `STORE_KEY` | Upstash-compatible backup of accounts | off |
| `GIT_SHA` | shown by `/health` (Render fills it in by itself) | `unknown` |

Checks and tools (all in `scripts/load/`):

```bash
npm ci && npm run build && (cd server && npm ci && npm run build)
node scripts/load/smoke.mjs                      # 70 s: routes, sign-in, a match, graceful stop, persistence
node scripts/load/smoke.mjs https://your-server  # check a live server (signs in test players and plays one short match)
node scripts/load/ops-test.mjs                   # 30 s: full server, silent phone, crash policy
node scripts/load/backup-test.mjs                # scores survive an empty disk
node scripts/load/flow-connect.mjs               # browser: asleep / waking / dead / refused server
node scripts/load/loadtest.mjs --clients 40 --minutes 3            # 10 full rooms
node scripts/load/loadtest.mjs --url http://host:3001 --clients 200 --minutes 20 --drain 90
```

The same smoke test runs on every push (GitHub → **Actions** → **Server
check**). To make Render wait for it before deploying: Render → the service →
**Settings** → **Build & Deploy** → **Auto-Deploy** → **After CI Checks Pass**.

On a plan with a fraction of a CPU core start Node with `--single-threaded-gc`
(`render.yaml` does): in our test on a tenth of a core it removed a 0.3 s
freeze of every match that happened about once a minute.

One server process holds all rooms in memory: run **one instance** only.
WebSockets work on Render and behind Caddy without extra settings, and no
"sticky sessions" are needed with one instance.
