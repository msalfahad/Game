# Agent 5 — Big-screen / phone-to-TV mode

Owner's request: *"I want to also add a screen to connect my phone to screen so everyone can see our multiplayer game."*

**Recommendation in one line:** build **"TV as spectator" (option A)**. The TV/laptop opens the game with `?tv=1`, shows a
big room code + QR, phones scan and play exactly as they do online today, and the TV renders the match as a non-playing
viewer. It needs about 120 lines on the server, no change to the three game simulations, and no change to any game rule.
"Phone as controller only" (option B) can be added later on top of the same protocol as a per-phone switch.

**Hard prerequisite:** TV mode is online play. It only works when every device can reach a running game server. Today there
is none (the old Render server is dead), so step zero is to bring a server back up — see section 9.

## How this was checked

| Claim | How |
|---|---|
| What each client in a party room receives; state rate and size | **Ran** two socket clients against `http://localhost:3001` (`agent5/probe.mjs`) |
| A room code is dead once the match starts | **Ran** (late `room:join` returned `null` in 4 of 4 runs) |
| Sinking Ship online ends in under 4 s with idle players | **Ran** (`agent5/probe2.mjs`) |
| QR codes for the invite URL encode and decode correctly | **Ran** `lean-qr` → `jsQR` round trip (`agent5/qrtest.mjs`) |
| The arena already fits a 16:9 screen | **Ran** one offline match at 960×540 (`agent5/shots/tv169-classic1-2.png`) |
| Everything else (crash sites for a viewer, room lifecycle, hero duplication, audio, wake lock) | **Code reading only** |
| The spectator role itself | **Not built** — this round is read-only, so nothing below has run as a TV yet |

Working files are in `/tmp/claude-0/s/691903547355/scratchpad/agent5/`.

Side effect to know about: my probes signed in as `ProbeHost` / `ProbeGuest`, and one probe game per run finished, so the
sandbox server's leaderboard (`/leaderboard`, stored in the git-ignored `server-data/accounts.json`) now lists four probe
rows with 0 wins. Nothing in the repo was edited.

---

## 1. What exists today (the parts TV mode reuses)

- **Party rooms**: 4-letter codes from a 24-letter alphabet without I and O (`server/src/rooms.ts:145`), max 4 members
  (`rooms.ts:158`), first member is host and only the host can start (`rooms.ts:225`).
- **Invite links**: `?room=CODE` plus `&server=…` when the server is on another host (`src/ui/online.ts:329-338`). Opening
  one shows a pulsing "JOIN FRIEND'S PARTY (CODE)" button on the title screen (`online.ts:358-370`).
- **Best-of-5 series**: 5 s intro, game, 5 s gap, first to 3 wins; a rematch needs every remaining human to vote
  (`rooms.ts:264-432`).
- **Rendering from snapshots**: three client controllers (`onlinematch.ts` pushout, `onlinehockey.ts`, `onlinefreeroam.ts`
  for the other 8 mechanics) build the scene from `match:start` and draw from `state` messages. Snapshots are **absolute**
  (positions, lives, tiles, entities, puck positions), not deltas, so a viewer that starts listening at any tick is correct
  one tick later.
- **Camera**: every online game frames the whole arena with a fixed camera (`engine.camera.frame`); only the two climb
  games follow the local player (`onlinefreeroam.ts:691`). So a viewer needs no new camera for 19 of 21 games.
- **One server process serves both the game files and the sockets** (`server/src/index.ts:19-24`), which makes a
  home-network setup possible.

Measured on the local server, two humans plus two bots:

| Game | Events a guest receives | State rate | Avg state size | Bandwidth per client |
|---|---|---|---|---|
| Ring Rumble (`classic-1`, pushout) | `room:update` ×2, `series:next`, `match:start`, `state` | 30.3 Hz | 235 bytes | 57 kbit/s |
| Ice Hockey (`frost-1`) | same | 30.4 Hz | 160 bytes | 39 kbit/s |
| Paint Panic (`classic-3`, 81 tiles) | same | 30.3 Hz | 404 bytes | 98 kbit/s |
| Sinking Ship (`pirate-2`, 121 tiles) | same, plus `match:end` | 30.4 Hz | 490 bytes | 119 kbit/s |

A TV is one more client at these rates, so server and network cost is negligible.

---

## 2. The three options

### A. TV as spectator — recommended

The TV joins the room as a viewer with no seat. Phones keep their own view and their local prediction.

- **For**: reuses the three existing controllers, the lobby, the series screens and the invite link. Players' controls stay
  instant because each phone still predicts its own hero. Server change is small and isolated. Works for all 21 online games.
- **Against**: each phone still renders 3D (battery, heat), and players look at their phone rather than the TV.
- **Effort**: M (about 2 days). **Risk**: low to medium, mostly the unguarded "local player" code paths in section 6.

### B. Phone as controller only (Jackbox / AirConsole style)

Phones show a stick and buttons; the TV is the only game view.

- **Less work than it sounds**: the input message is already uniform (`ax, ay, jump, ult`, plus `pos` for hockey —
  `server/src/protocol.ts:66-74`), so only **two** controller layouts are needed (stick + two buttons, and a slider for
  hockey), not one per mechanic.
- **The real problem is latency.** With no view on the phone, the player sees their hero only on the TV, after: uplink +
  server tick (up to 33 ms) + downlink + interpolation buffer (50–180 ms, `src/net/interp.ts:4-5`) + TV processing lag
  (roughly 20–150 ms unless the TV is in Game Mode). My estimate is 150–350 ms from thumb to picture with a Frankfurt
  server (90–110 ms ping from Kuwait per `docs/GULF-SERVER.md`), and 100–200 ms with a Gulf or home server. That is
  fine for Jackbox-style turn games and poor for a shove-them-off-the-ring game. These are estimates, not measurements.
- **Verdict**: build it later as an optional "controller mode" toggle on each phone (Phase 3). The server work from option A
  already covers it.

### C. Screen mirroring — zero code, usable tonight

Mirror one player's device to the TV. Because the camera shows the whole arena, one mirrored device already shows the whole
match. Limits: the TV shows that player's personal messages ("YOU FELL!"), no names, phone-sized HUD, and AirPlay/Chromecast
add their own delay, so the mirrored player should keep looking at the phone. Details in section 10.

### Not recommended now: TV runs the game locally

Having the TV run the offline match with phones as remote inputs would unlock the 12 offline-only games, but the offline
match assumes one human and three bots with a single input device. That is a large rewrite across every game module.

---

## 3. Recommended design

```
┌──────────────────────────── TV / laptop / tablet ────────────────────────────┐
│  BASH ARENA                                              📺 TV MODE          │
│                                                                              │
│   ┌───────────────┐     JOIN ON YOUR PHONE                                   │
│   │               │                                                          │
│   │   QR  CODE    │     1  Point your camera at the code                     │
│   │   (45% of     │     2  Or open  basharena.example  and type              │
│   │    height)    │                                                          │
│   │               │            K  Q  T  M                                    │
│   └───────────────┘                                                          │
│                                                                              │
│   [Zip] SARA 👑    [Luna] DAD    [ + waiting… ]    [ + waiting… ]            │
│                                                                              │
│   SARA: press START on your phone      Empty seats are played by bots        │
└──────────────────────────────────────────────────────────────────────────────┘
```

Design rules:

1. **The TV never takes a seat.** It is not in `room.members`, so it cannot fill the room, be put on a team, be host, or be
   counted in the rematch vote.
2. **The first phone to join is the host** (👑) and starts the match from the phone, as Jackbox does with its "VIP". The TV
   can also start with Enter / the remote's OK button once at least one player is in.
3. **The TV is the room's speakers.** Music, effects and hero voices play on the TV. Phones keep effects only.
4. **Same code path as normal online play.** A viewer is `youSlot = -1` in the existing controllers.
5. **Old and new versions must coexist.** GitHub Pages redeploys the client on every push, but the server is redeployed by
   hand. The server announces `features: ['tv']`; the client hides the TV button when it is missing.

---

## 4. User flow, with on-screen wording

**On the big screen**

1. Open the game on the TV, laptop (HDMI) or tablet and press **📺 PLAY ON TV** on the title screen — or open the link
   with `?tv=1` to skip the title.
2. One full-screen prompt: **"PRESS OK / CLICK TO START TV MODE"**, small text *"Turns on sound and full screen."* This
   single press is required by browsers before sound or full screen can start.
3. *"CONNECTING…"* (same overlay as today, including the "waking the server" countdown). Because the TV connects first, a
   sleeping server is already awake by the time phones scan.
4. Lobby as drawn above. Each time a phone joins, its hero card pops in with the join sound and its name in large type.
5. Bottom line changes with state:
   - nobody in: **"Waiting for players… scan the code"**
   - players in: **"SARA: press START on your phone"** and *"or press OK here"*
6. Intermission (existing series screen, scaled up): **"GAME 2 / 5"**, the game's icon, name and one-line rule, the series
   score with names, and the countdown.
7. Match: full-screen arena, name + portrait + score for each player along the top, clock, objective line. No stick, no ⚡
   button, no quit button.
8. Series end: **"🏆 DAD WINS THE SERIES!"**, standings, then **"Vote REMATCH on your phones — 2 / 3"**.
9. If every player leaves: back to step 4 with a fresh code.

**On each phone**

1. Scan the QR. The game opens with **"🎉 JOIN FRIEND'S PARTY (KQTM)"** (exists today).
2. Tap it, type a name the first time (exists today), land in the party room.
3. Party room shows a new chip: **"📺 TV connected — sound plays on the TV"**.
4. Host taps **START MATCH ▶**. Everything after that is today's online game.

**Phone-first variant** (someone already made a party): the party room gets a small **📺 SHOW ON TV** button that explains
*"On the TV open basharena.example/?tv=1 and enter code KQTM."* The TV lobby has a matching **"HAVE A CODE? ENTER IT"** field.

---

## 5. Protocol additions

Both copies must change together: `server/src/protocol.ts` and `src/net/protocol.ts`.

### Client → server

| Event | Payload | Meaning |
|---|---|---|
| `hello` | `HelloMsg` gains `tv?: boolean` | Sign in as a screen. No account is created or renamed; the stored player token is **not** sent. |
| `tv:create` | ack `(code: string \| null)` | Create a room owned by this TV. No seat is taken. |
| `tv:join` | `code: string`, ack `({ ok: boolean, code?: string, reason?: 'not_found' \| 'full' })` | Attach as viewer to an existing lobby room (Phase 2: also to a running series). |
| `room:start` | unchanged | Now also accepted from the TV that owns the room, if at least one player is seated. |
| `room:leave`, `series:leave` | unchanged | Also detach a viewer. |

New event names are used instead of changing `room:create`, so an old server simply never answers; the client waits 5 s and
shows *"This game server needs an update for TV mode."*

### Server → client

| Event | Change |
|---|---|
| `welcome` | `WelcomeMsg` gains `features?: string[]` (contains `'tv'`) and `lanUrl?: string` (see section 9). |
| `room:update` | `RoomUpdateMsg` gains `tv: number` (screens attached). Sent to viewers too, with `you: false` on every player. |
| `match:start` | Sent to viewers with `youSlot: -1`. |
| `state` | Same message, sent once per tick to each viewer with `ack: 0`. |
| `match:end`, `series:next`, `series:end`, `reaction:show`, `rematch:update` | Unchanged, also sent to viewers. `SeriesNextMsg` gains `tv?: number`. |
| `tv:closed` (new) | `{ reason: 'empty' }` — the series was disposed because no human is left. The TV returns to its lobby and calls `tv:create` again. |

What a viewer needs that players already get: all of it. Names and heroes come in `match:start`; lives, scores, tiles,
entities and pucks come in `state`. Taunt bubbles are chosen on each client today (`src/game/taunt.ts`), so the TV can
choose its own without a new message.

---

## 6. Server changes

All in `server/src/`. **No change to `sim.ts`, `hockeysim.ts` or `freesim.ts` in Phase 1.**

**`rooms.ts`**

| Where | Change |
|---|---|
| `Session` (line 35) | add `spectator: boolean` |
| `Room` (line 46) | add `spectators: string[]`, `tvOwner: string \| null` |
| `SeriesState` (line 23) | add `spectators: Set<string>` |
| `addSession` | third argument `spectator = false` |
| new `createTvRoom(socketId)` | like `createRoom` but `members: []`, `hostId: ''`, `spectators: [socketId]`, `tvOwner: socketId` |
| new `watchRoom(socketId, code)` | push to `room.spectators` (cap 2 per room), `broadcastRoom` |
| `joinQueue`, `joinRoom`, `createRoom` | return early for `spectator` sessions, so a screen can never be seated |
| `joinRoom` (line 154) | if the room has no valid host, the joiner becomes host |
| `leaveRoom` (line 206) | remove from `spectators` too; delete the room only when members **and** spectators are empty; when the last member leaves a TV room set `hostId = ''` |
| `startRoom` (line 221) | allow `room.tvOwner === socketId`; require `members.length >= 1`; pass `room.spectators` to `startSeries` |
| `broadcastRoom` (line 239) | also send to spectators; add `tv: room.spectators.length` |
| `startSeries` (line 264) | new last argument `spectators: string[] = []`; set `sess.series = state` for each |
| `seriesEmit` (line 322) | also loop `state.spectators` — this one edit covers `series:next`, `series:end`, `reaction:show`, `rematch:update` |
| `runGame` (lines 353, 360) | wrap `sendState` (below); send `match:start` with `youSlot: -1` to spectators |
| `onGameEnd` (line 374) | after the seat loop, send `match:end` to spectators (no `recordResult`) |
| `voteRematch` / `detachFromSeries` (lines 430, 455) | pass `[...state.spectators]` into the new `startSeries` so the TV follows the rematch |
| `detachFromSeries` (line 440) | first line: if the socket is a spectator, remove it and return |
| `disposeSeries` (line 460) | clear spectators' `series`; emit `tv:closed` unless the caller is the rematch path |

The state fan-out, which is why the sims need no change — each sim already calls `broadcast` once per seated human with
the same tick:

```ts
let lastTick = -1;
const sendState = (socketId: string, m: StateMsg) => {
  this.sessions.get(socketId)?.socket.emit('state', m);
  if (state.spectators.size && m.tick !== lastTick) {
    lastTick = m.tick;
    const sm = { ...m, ack: 0 };
    for (const id of state.spectators) this.sessions.get(id)?.socket.emit('state', sm);
  }
};
```

Already safe without edits (read in code): `handleInput` ignores a viewer because its `match` stays null (`rooms.ts:467`);
`voteRematch` and `sendReaction` ignore a socket with no seat (`rooms.ts:412, 421`); `humanSlots` is built from seats only,
so a viewer cannot block a rematch.

**`index.ts`**: in `hello`, use an unsaved account when `msg.tv` is set and pass the flag to `addSession`; add `features`
and `lanUrl` to the welcome; register `tv:create` and `tv:join`.
**`accounts.ts`**: add `ephemeralAccount(name)` that returns an `Account` without storing it. This matters because a
`hello` with an existing token and a different name **renames that account** (`accounts.ts:65`); a laptop used both to
play and as the TV would otherwise be renamed "TV".

---

## 7. Client changes

| File | Change | Size |
|---|---|---|
| `src/net/protocol.ts` | mirror section 5 | S |
| `src/net/client.ts` | `connect(url, name, { tv })`; `createTvRoom()`, `watchRoom(code)` with a 5 s ack timeout; expose `me.features` | S |
| `src/ui/tv.ts` (new) | TV lobby screen, start prompt, full screen, wake lock, reconnect, `tv:closed` handling | M (~250 lines) |
| `src/ui/qr.ts` (new) | `drawQr(canvas, text)` | S (~25 lines) |
| `src/ui/online.ts` | export `inviteUrl`; drop `&server=` when it equals the built-in server; in TV mode hide the reaction bar, REMATCH and FIND NEW GAME and show the vote count and winner's name; "📺 TV connected" chip and "📺 SHOW ON TV" button for phones | M |
| `src/main.ts` | read `?tv=1` / `?tv=CODE`; route to `tv.ts`; no quit/back handling in TV mode | S |
| `src/net/onlinematch.ts` | viewer guards, below | S |
| `src/net/onlinehockey.ts` | viewer guards, below | S |
| `src/net/onlinefreeroam.ts` | viewer guards, below; climb camera follows the leader | S–M |
| `src/game/taunt.ts` | with no local player, a random surviving rival taunts (today it returns early, line 14) | S |
| `src/ui/hud.ts` | `makeHeads` gets optional player names for TV | S |
| `src/ui/styles.css` | `html.tv { … }` block: 10-foot sizes, hide stick, ⚡, ✕ | S |
| `src/core/engine.ts` | in TV mode cap the canvas at 1920×1080 (`setQuality`, line 44) so a 4K TV does not render four times the pixels | S |
| `src/ui/screens.ts` | **📺 PLAY ON TV** button on the title screen (line 68 area) | S |

**Viewer guards.** With `youSlot = -1`, `this.players[this.youSlot]` is `undefined`. These lines would throw on the first
frame (code reading):

- `onlinematch.ts:214-215` (ability hint), `:223-224` (`predictLocal`)
- `onlinehockey.ts:188-189` (local paddle)
- `onlinefreeroam.ts:664-665` (race gate), `:677` + `:691` (climb camera), `:698` (ability hint), `:705-706` (`predictLocal`)

In each controller: set `const spectator = msg.youSlot < 0`; skip `input.setEnabled(true)`, `net.sendInput` and
`predictLocal`; guard the lines above; at match end play the win sound instead of the lose sound (`onlinematch.ts:312-314`
and the two equivalents treat "not the winner" as a loss). The interpolation loops already skip only `youSlot`, so with -1
every hero is interpolated, which is what a viewer wants.

**Big-screen presentation.** The 960×540 run showed the arena fits but is small: the ring covers about 43% of the screen
height, heroes are about 40 px tall, and the score cards are 60 px wide with no names. For TV mode:

- pass a zoom of about 0.72 to `camera.frame` on wide screens (starting value — confirm with screenshots per game);
- HUD cards at about 2.2× with the player's name under the portrait;
- room code at about 16 vh, QR at about 45 vh, no text under 24 px at 1080p;
- keep everything 5% inside the screen edges (TV overscan).

**QR code.** Use the `lean-qr` package (MIT, no dependencies, 6.9 KB minified) bundled by Vite, so nothing is fetched at
run time. Round-trip verified with a decoder:

| Link | Length | Modules |
|---|---|---|
| `https://msalfahad.github.io/Game/?room=ABCD` | 43 | 29×29 |
| same + `&server=https://basharena.duckdns.org` (what `inviteUrl` builds today) | 80 | 37×37 |
| `http://192.168.1.23:3001/?room=ABCD` | 35 | 25×25 |

Fewer modules scan from further away, which is the reason to drop `&server=` when the client already has that server built
in. A rough rule is scan distance ≈ 10× the code's width, so across a living room the code has to be large.

**Sound.** TV: music, effects, hero voices (ability bark on `ult`, a rival's line on `fall`, the winner's victory line at
series end; the existing 900 ms throttle in `voice-barks.ts:58` stops overlap). Phones: when `tv > 0`, set
`SFX.musicMuted = true` for the session and keep effects, otherwise several devices play the same track out of sync.

**Screen staying on.** Nothing in the client requests a wake lock or full screen today (searched `src/` and `index.html`).
Add `navigator.wakeLock.request('screen')` on the TV and on phones, re-requested on `visibilitychange`. It only works on
HTTPS. Full screen is requested in the same press that unlocks sound.

---

## 8. Phased plan

**Phase 0 — tonight, no code.** Mirroring (section 10). Bring a server online (section 9).

**Phase 1 — smallest shippable TV mode. Effort M, about 2 days.**
- Server: spectator role, `tv:create`, `tv:join` (lobby only), `tv:closed`, `features`, `lanUrl`. About 120 lines.
- Client: `?tv=1` and the title button, TV lobby with code + QR, start prompt with full screen / wake lock / sound, viewer
  guards in the three controllers, names on the HUD, scaled intermission and series-end screens, TV canvas cap. About 450 lines.
- Also in Phase 1 because the TV exposes it: on `joinRoom`, if the joiner's hero is already taken in the room, give them the
  first free one (about 6 lines). Reason: players who arrive by invite link never see the hero picker — it lives only on the
  online home screen (`online.ts:56`), which the join flow passes straight through (`online.ts:410-412`) — so they all arrive
  as the default hero (`online.ts:33`). My two probe clients both arrived as `zip`. Four identical heroes on a TV are unreadable.
- Limits accepted in Phase 1: the code changes after everyone leaves a series; nobody can join mid-series; 21 of 33 games.

**Phase 2 — party polish. Effort M.**
1. Room code stays valid all evening; a late joiner takes over a bot's seat at the next intermission.
2. Seat reclaim: a phone that locks or drops gets its seat back by its account token. Today the seat becomes a bot for the
   rest of the series (`rooms.ts:440-443`) and the client just shows "Disconnected" (`online.ts:305-308`).
3. Hero picker inside the party room.
4. Name tags over heroes on the TV (the canvas-label sprite in `player.ts:600-632` can be reused).
5. Longer TV intermission (8–10 s instead of `INTRO_SEC = 5`) with a "how to play" card — also serves the owner's request
   for explanations. This is a timing number, not a rule.
6. Phone emote buttons during the match, shown large on the TV.
7. TV attaches to a series already running; remote-control map and mode choice; a silent looping video as a keep-awake
   fallback for TV browsers without wake lock.

**Phase 3 — optional. Effort M–L.** Controller mode on phones (option B) for weak phones; an "audience" role so a fifth and
sixth family member can watch and send emotes from their phones (the seat limit stays 4).

---

## 9. What must be true for it to work at home

1. **A game server is running and reachable from every device.** Two ways:
   - **Internet server with HTTPS** — redeploy with `render.yaml` (free, sleeps after idle and takes about a minute to wake)
     or follow `docs/GULF-SERVER.md` for a Gulf VM. Then set the repository variable `GAME_SERVER_URL` so the GitHub Pages
     build connects by default (`.github/workflows/deploy.yml:37`). I could not see whether that variable is set; the local
     build has no server address built in.
   - **Home network, no internet** — run the server on a laptop (`cd server && npm install && npm run build && npm start`
     after `npm run build` at the root). Every device opens `http://<laptop-ip>:3001/`. The GitHub Pages site cannot be used
     for this: an HTTPS page is not allowed to talk to a plain-HTTP server.
2. **Same Wi-Fi, and not a "guest" network** that blocks devices from seeing each other (home-network case only).
3. **The QR must not say `localhost`.** If the laptop opens `http://localhost:3001/?tv=1`, today's `inviteUrl` would encode
   `localhost`, which phones cannot open. Hence `lanUrl` in the welcome message: the server reports its own network address
   (`os.networkInterfaces()`), and the TV uses it for the QR when its own address is `localhost`.
4. **Client and server are the same version** (the `features` check covers the mismatch case).
5. **One press on the TV** to allow sound and full screen.
6. Over plain HTTP at home, wake lock, "install as app" and the share sheet are unavailable; the QR replaces the share sheet.

**How each kind of screen opens it**

| Screen | How | Expectation |
|---|---|---|
| Laptop + HDMI | open the link, press F11 or the start prompt | Best option. Keyboard Enter starts the match. |
| Tablet on a stand | open the link | Works; small for a room. |
| Chromecast / Google TV | cast a Chrome tab from a laptop | Works, adds cast delay — harmless for a viewer screen. |
| Fire TV / Android TV | Silk or Chrome, type the link once and bookmark it | Should work; performance unknown. |
| Samsung / LG built-in browser | type the link with the remote | Untested and the riskiest: weak graphics chips. Start on Low quality. |

---

## 10. Zero-code tip for tonight

All of these still need a working online server for multiplayer.

1. **Best: a laptop as one of the players, plugged into the TV by HDMI.** That player uses the keyboard (WASD or arrows,
   Space = ⚡, Shift = jump) or a gamepad. Create a party on the laptop, tap INVITE FRIENDS, and the others join on phones.
   The TV shows the whole arena because the camera is fixed for every online game except the two climbs.
2. **iPhone → Apple TV or an AirPlay TV**: Control Centre → Screen Mirroring. Turn the phone sideways so the picture fills
   the TV.
3. **Android → Chromecast or most smart TVs**: Quick Settings → Cast / Smart View.
4. **Chrome on a laptop → Chromecast**: ⋮ menu → Cast… → Cast tab.

Limits: the TV shows one player's personal view and messages; no player names; wireless mirroring is delayed, so the
mirrored player should watch their phone; notifications on that phone appear on the TV (turn on Do Not Disturb).

---

## 11. What the party games get right about joining

| Game | What makes joining effortless | Bash Arena today | Proposal |
|---|---|---|---|
| Jackbox | Code is on the TV the whole time; phones need only a short site name, the code and a name; first player in starts the game | Code exists; shown only on the host's phone | TV lobby + first-joiner-is-host (Phase 1) |
| Kahoot | Big PIN and QR; names pop onto the big screen with a sound as people join; lobby music | Party list updates silently | Join pop + sound on the TV (Phase 1) |
| AirConsole | Phone is a pure controller; scan and you are in | — | Controller mode (Phase 3) |
| Among Us | Code stays visible in the lobby; people come and go between rounds | Code dies at match start (verified) | Persistent code + late join (Phase 2) |
| Mario Party | Everyone looks at one screen; a rules card before every mini-game | 5 s intro with a one-line blurb | Longer TV intermission with a how-to card (Phase 2) |
| All of them | A dropped phone can come back | Seat becomes a bot for the rest of the series | Seat reclaim (Phase 2) |

---

## 12. Findings ranked by impact

| # | Finding | Evidence | Proposed change | Effort | Risk |
|---|---|---|---|---|---|
| 1 | No reachable server, so neither online play nor TV mode can work at home | Task statement; `render.yaml`, `docs/GULF-SERVER.md`; no server address in the local build | Redeploy (Render or Gulf VM), set `GAME_SERVER_URL` | S | Low |
| 2 | No big-screen mode exists | No spectator role anywhere in `server/src/rooms.ts` | Option A, Phase 1 | M | Low–Med |
| 3 | A viewer would crash each controller on the first frame | Lines listed in section 7 (read) | `spectator` guards | S | Low |
| 4 | Invite-link joiners all get the same default hero | `online.ts:33, 56, 317, 410-412` (read); both probe clients were `zip` (ran) | Server gives a free hero on join; picker in party room later | S | Low |
| 5 | A phone that locks loses its seat for the whole series | `rooms.ts:440-443`, `online.ts:305-308` (read) | Seat reclaim by token + wake lock on phones | M | Med |
| 6 | Room code is dead once the match starts; no late join | Ran: late join returned `null` 4/4; `rooms.ts:235` | Persistent TV room, bot seat hand-over | M | Med |
| 7 | UI is phone-sized: 11–26 px text, 60 px score cards, no player names in the match HUD | `styles.css:50-51, 101-103, 144`; screenshot `agent5/shots/tv169-classic1-2.png` | `html.tv` style block, names on cards, zoom ≈ 0.72 | S | Low |
| 8 | A QR built on `localhost` is useless; today's link carries `&server=` even when unnecessary | `online.ts:329-338` (read); 80 vs 43 characters (ran) | `lanUrl`; drop redundant `&server=` | S | Low |
| 9 | No wake lock or full-screen request anywhere | Search of `src/`, `index.html` | Add both on TV; wake lock on phones | S | Low |
| 10 | Several devices in one room would play music out of sync | `audio.ts:34-35` has a separate music mute, nothing sets it automatically | Phones mute music when `tv > 0` | S | Low |
| 11 | **Side finding, outside TV mode:** Sinking Ship online ended in 3.65 s — all four players, bots included, lost a life at about 1.0 s and again at about 2.1 s | Ran `agent5/probe2.mjs pirate-2` with two idle humans; tiles crack 0.8 s after being stood on, from tick 0 (`freesim.ts:743-749`) | For whoever owns online balance: bots should not die at the same rate as idle players; consider a short grace period before step-cracking starts | S | Low |
| 12 | Docs are stale: README says all 33 games are online, a 20 Hz server and a 12 s bot fill | `README.md:73, 81-83` vs `catalog.ts` (21 games), `protocol.ts:6` (30 Hz), `rooms.ts:20` (5 s); `ONLINE_GAMES_FFA` in `protocol.ts:12-13` is unused and wrong | Correct the README; delete the unused constants | S | Low |

The 12 games that cannot appear on the TV until they get a server simulation: Floor Is Lava, Race Kart, Musical Chairs,
The Great Escape, Night Heist, River Rush, Watermelon Bomb, Foot Brawl, Croc River Raft, Dodge Brawl, Roller Rush Duo,
Olympic Sprint. The TV lobby should say **"21 party games"**, not 33.

---

## 13. Risks

| Risk | Mitigation |
|---|---|
| New client talks to an old server | `features` in the welcome; ack timeouts; hide the TV button |
| Room lifecycle edits break normal online play | Viewers live in separate lists; the trace in section 1 is the baseline — a non-TV room must produce the identical event sequence after the change |
| An unguarded local-player line in the 873-line free-roam controller | Test one game per mechanic as a viewer (10 mechanics) |
| Smart-TV browser too slow or missing features | Recommend laptop + HDMI; Low quality and 1080p cap in TV mode |
| TV misses a `fall` / `goal` event | Use plain `emit` like players, not `volatile`; positions and scores are absolute anyway |
| Someone guesses a code and watches | 331,776 codes; viewers see names only; cap 2 screens per room; rate-limit `tv:join` |
| Whether an open socket keeps Render's free plan awake | Unknown — not verified |

## 14. Test plan

**Socket level (no browser; extend `agent5/probe.mjs`), on a private server instance** (`PORT=3002 DATA_DIR=/tmp/… node server/dist/index.js`):

1. TV creates a room; two players join → TV receives `room:update` with `tv: 1`, two players, no `you`.
2. Four players join a TV room → all four seated; a fifth is refused.
3. Start → TV gets `series:next`, `match:start` with `youSlot: -1`, and `state` at 30 Hz with the same tick numbers as a player.
4. TV sends `input` and `rematch:vote` → no effect; the rematch count excludes the TV.
5. Both players vote rematch → TV receives the new `series:next` without a `tv:closed` in between.
6. All players leave → TV receives `tv:closed`; a new `tv:create` works.
7. TV disconnects mid-match → the match continues.
8. Regression: a room with no TV yields the same trace as section 1.

**Browser** (one headless Chromium, two contexts: 1280×720 `?tv=1`, 390×780 phone), with `FORCE_GAME` set per run:

9. Screenshot the TV lobby and decode the QR from the screenshot with `jsQR`; it must equal the invite link.
10. One match as viewer for each controller — `classic-1`, `frost-1`, `classic-3`, and `frost-4` for the climb camera —
    with no page errors, and `window.__ONLINE_DEBUG()` on the TV matching the phone.
11. Intermission and series-end screens on the TV show names and no phone-only buttons.

**At home, by hand:** scan from the sofa; lock a phone mid-match; leave the TV idle 10 minutes in the lobby; check that
sound comes from the TV only.

---

## Summary

**Top 8 proposals**

1. Bring a game server back online and set `GAME_SERVER_URL` — nothing online works without it. (S)
2. Build TV mode as a spectator role: `?tv=1`, `tv:create` / `tv:join`, about 120 server lines, no simulation changes. (M)
3. TV lobby with a large room code and QR (`lean-qr`, verified), first phone in is host, Enter on the TV also starts. (M)
4. Guard the three online controllers for `youSlot = -1` and add names, larger HUD and a tighter zoom for 16:9. (S)
5. Give each joiner a free hero on the server — invite-link players all arrive as the default hero today. (S)
6. TV is the speakers; phones mute music when a TV is attached; add wake lock and full screen. (S)
7. Phase 2: code that lasts all evening, late join into bot seats, and seat reclaim after a phone locks. (M)
8. Tonight: laptop on HDMI as one of the players, or mirror one phone — the fixed camera already shows the whole arena.

**What I should own in the upgrade rounds:** the whole TV feature — the spectator role in `server/src/rooms.ts`,
`index.ts`, `accounts.ts` and both `protocol.ts` files; new `src/ui/tv.ts` and `src/ui/qr.ts`; the viewer guards in the
three `src/net/online*.ts` controllers; the `html.tv` styles — plus the socket-level regression test. Shared files that
need coordination with other agents: `src/ui/online.ts`, `src/ui/hud.ts`, `src/ui/styles.css`, `src/main.ts`.
