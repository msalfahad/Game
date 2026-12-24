# Agent 2 — Onboarding, Controls & How-To-Play

**Question:** can a brand-new player on a phone understand, within 5 seconds, how to move, what the rules are and how to win each game?

**Answer: no.** A new player gets five menu taps, one 13 px paragraph of (partly wrong) control text on the title screen, and then the match starts instantly with no countdown. In 7 of the 12 custom games the only rule line is physically covered by the game's own widgets on a 390 px phone. The role banner in the two role games ("YOU ARE THE GUARD", "COP / ROBBER") is overwritten before anyone can read it. Jump has no touch button in most games that have jumpable hazards.

Everything needed to fix this is text, CSS and small UI code. No mini-game rule has to change.

## How this was checked

- **[RUN]** = seen in headless Chromium against http://localhost:3001 with touch emulation (390x780 portrait, 640x360 landscape). 23 offline match starts across 19 of the 33 games, one match played to the results screen. The other 14 games were checked in code only.
- **[CODE]** = read in source only, not reproduced.
- Screenshots: `/tmp/claude-0/s/691903547355/scratchpad/agent2/shots/`
- Scripts: `/tmp/claude-0/s/691903547355/scratchpad/tools/a2/walk.mjs`, `results.mjs`, `montage.mjs`
- Not tested: real phone hardware, real multi-touch, the online lobby flow (code read only), audio.

Screenshot index (all under the shots folder above):

| File | Shows |
|---|---|
| `390x780-01-title.png` … `390x780-05-versus.png` | Title, hero select, world list, game list, versus |
| `390x780-frost-1-t1.png`, `-t6.png` | First seconds of Ice Hockey |
| `m1.png` | Musical Chairs, Raft, Watermelon, Night Heist at 6 s |
| `m2.png` | Roller Rush, Foot Brawl, Floor Is Lava, Ring Rumble at 6 s |
| `m3.png` | River Rush, Snowball, Great Escape, Avalanche at 6 s |
| `390x780-pirate-4-t3.png` | Olympic Sprint button overlap |
| `390x780-sky-2-t3.png` | Dodge Brawl rule text covered |
| `390x780-wild-2-t3.png` | Rolling Logs with JUMP button |
| `390x780-06-results.png` | Results screen |
| `m-landscape.png` | All screens at 640x360 |

---

## (a) Ranked findings

### F1 — There is no teaching step; the match starts the instant START is tapped  [RUN]
- Evidence: `src/game/match.ts:172-183` enables input and starts the loop immediately. Only Olympic Sprint has a 3-2-1 (`sprint.ts:44 COUNT_START`). Clock already at 1:59 with a goal conceded by 6 s in `390x780-frost-1-t6.png`.
- A beginner holding the stick one way in Ring Rumble lost all 3 lives in about 7 game-seconds (results run log: lives 3→2→1→0, then `390x780-06-results.png`).
- Change: HOW TO PLAY card on the versus screen + 3-2-1-GO in every game + first-time coach overlay. Full design in (b).
- Effort M. Risk low (pure UI; the countdown just delays the first `tick`).

### F2 — Each game's own instruction/role banner is overwritten by the game-name banner  [RUN + CODE]
- Evidence: `match.ts:164` calls `game.init()` (which shows "YOU ARE THE GUARD! 🥢" `chase.ts:126`, "COP 🚔 — memorise the map!" `maze.ts:120`, "PADDLE! 🚣 LEFT + RIGHT" `raft.ts:107`, "GO! 🎢 MASH SPEED UP!" `coaster.ts:97`), then `match.ts:180` calls `HUD.banner(game.name + '!')`, which replaces the text. At t=3 s the banner element read "The Great Escape!" and "Night Heist!" in the run.
- Change: move line 180 above line 164 (or delete it once the card exists). Banner duration 900 ms → 2200 ms for role banners (`hud.ts:106`).
- Effort S. Risk none.

### F3 — On a 390 px phone the rule line is hidden behind game widgets in 7 games  [RUN]
- `#objective` sits at `top:100px` (`styles.css:108`). Per-game widgets are hard-coded into the same band:

| Game | Widget | Position | Result |
|---|---|---|---|
| Croc River Raft | minimap `raft.ts:563` | top:70 | covers clock and objective (`m1.png`) |
| River Rush | minimap `boat.ts:1111` | top:70 | covers clock and objective (`m3.png`) |
| Roller Rush Duo | track map `coaster.ts:381` | top:70 | covers clock and objective (`m2.png`) |
| Night Heist | "FIND THEM" label `maze.ts:515` | top:120 | overlaps objective line 2 (`m1.png`) |
| Watermelon Bomb | 74 px counter `hotpotato.ts:259` | top:120 | overlaps objective line 2-3 (`m1.png`) |
| Musical Chairs | music notes `musicalchairs.ts:534` | top:112 | overlaps objective (`m1.png`) |
| Dodge Brawl | hearts panel `dodgeball.ts:475` | top:112 | covers objective (`390x780-sky-2-t3.png`) |
| Olympic Sprint | race timer `sprint.ts:715` | top:58 | sits on the global clock, which shows a stale "2:00" because sprint never calls `setClock` |

- Change: add one `#hudSlot` flex column under the objective and append every game widget to it instead of fixed `top:` values; hide `#clock` in sprint. Details in (d).
- Effort M (8 files, mechanical). Risk low.

### F4 — Jump has no touch button in most games, and none at all online  [CODE, partly RUN]
- `input.ts:146-174`: touch produces only the stick and the ⚡ corner. Jump is Shift / gamepad X only.
- A JUMP button exists only in Rolling Logs and Laser Dodge (`dodge.ts:94`); Floor Is Lava and the two climbs map ⚡ to jump. HUD dump for Ring Rumble showed no jump control.
- Yet the code makes these jumpable: gear arms in Gear Bash (`pushout.ts:162`), factory lasers in Robot Rumble and Conveyor Chaos (`hazards.ts:268`), tile gaps in Sinking Ship (`breaktiles.ts` fall check skips `p.y > 0.5`).
- Online: `src/net/*.ts` contains no button at all, so a phone player cannot jump in online Rolling Logs / Laser Dodge.
- Change: move the button from `dodge.ts:94-113` into a shared `addJumpButton()` in `freeroam.ts`; call it from pushout, breaktiles, mash (robots), dodge (conveyor) and `onlinefreeroam.ts`.
- Effort S-M. Risk low (jump already exists for keyboard players, so no rule changes).

### F5 — The ⚡ control is an unlabeled 40 %-opacity emoji that means a different thing in almost every game  [RUN + CODE]
- `styles.css:117-119`: opacity .14 / .4 / .85, not a button, no label, no cooldown ring. Tap zone is an invisible 150x150 px corner (`input.ts:153`).
- What it really does:

| ⚡ does | Games |
|---|---|
| Arm a power shot (6 s cooldown) | Ice Hockey, Lava Hockey |
| Hero ultimate (14 s cooldown) | Slip & Slide, Ring Rumble, Gear Bash, Sinking Ship, Gem Grab, Treasure, all four dodge games |
| Throw (ultimate if hands empty) | Snowball, Blast Zone, Cannon, Crate |
| Jump | Avalanche, Volcano, Floor Is Lava |
| Paint bomb (8 s) / shockwave (7 s) | Paint Panic / Mallet Mash, Robot Rumble |
| Same as an on-screen button | Kart, Boat (ITEM), Musical Chairs (RUN/SIT), Watermelon (PASS), Sprint (RUN), Coaster (pump), Foot Brawl (SMASH), Night Heist robber (TORCH) |
| Nothing | Great Escape, Raft, Dodge Brawl, Night Heist cop — the icon is still shown as "ready" |

- Change: replace with a real 72 px button carrying a per-game word (POWER / THROW / JUMP / BOMB / SMASH) and a cooldown ring; hide it where it does nothing or duplicates a button. Spec in (d).
- Effort M. Risk low.

### F6 — You cannot tell which character, role or team is yours  [RUN]
- No in-world "YOU" marker; only a ring in the hero colour and a gold border on a 56 px head tile.
- Great Escape and Night Heist pick the guard/cop at random (`chase.ts:101`, `maze.ts:93`); the role is announced only in the banner lost to F2 and a 12 px line.
- Night Heist labels robbers "🏃 ESCAPE" (`maze.ts:517`) while their actual goal is to torch the cop. The label contradicts the rule.
- 2v2 games never say which side you are on (you are always LEFT / BLUE / the "YOU" cart).
- Change: bouncing "YOU ▼" arrow over the local hero for the first 4 s and after each respawn; full-screen role card for 2 s in the two role games; robber label → "🔦 LIGHT THE COP"; "YOUR TEAM" tag on the team panel.
- Effort S-M. Risk none.

### F7 — Game descriptions are inaccurate, missing the win rule, or far too long  [CODE]
| Game | Current text (`maps.ts`) | Problem |
|---|---|---|
| Night Heist | "hold 5s of torchlight" | Code is 6 s (`maze.ts:27`); the in-game objective says 6 s |
| Croc River Raft | "whack the hungry crocodiles … before they sink you" | No whack control exists; crocs cannot sink you (`raft.ts:12`, `:528`) |
| Roller Rush Duo | "dodge hazards" | Hazards cannot be dodged, only shielded (`coaster.ts:353`) |
| Rolling Logs | "Jump or be flattened" | Logs shove you off the edge; they take no life themselves (`dodge.ts:270-275`) |
| Lava Hockey | "The ember puck burns" | Same rules as Ice Hockey, nothing burns |
| Crate Brawl | "Last basher standing" | Also ends on a 90 s clock; most HP wins |
| River Rush | 49 words | Unreadable at 11.5 px |
| Olympic Sprint | 55 words | Fills the whole versus screen in landscape (`m-landscape.png`) |
| Gear Bash, Blast Zone, Cannon Blast, Paint Panic | flavour only | No goal, no win rule |
| 4 dodge games | objective "Survive the arena · 3 lives" | Identical line for logs, lasers, wind, conveyor (`dodge.ts:24`) |

- Also: no description anywhere says how to move. "Basher", "peg", "T1 · Learn / T4 · Survive", "ULT", "SPD/STR/ACC/DEF" are jargon.
- Change: replace with the text in (c). Effort S. Risk none.

### F8 — On touch, pressing SPEED in Race Kart and River Rush also fires your item  [CODE]
- `input.ts:153` tests the ⚡ corner before the `[data-nostick]` test at `:162`. The SPEED button is inside that corner (measured x 239-370, y 699-754 on 390x780). `kart.ts:412` and `boat.ts:653` map ability to `useItem`.
- So every fresh press of SPEED throws away a held item. Not reproduced in the browser (needs an item pickup).
- Change: in `onTouchStart`, do the `closest('[data-nostick]')` test first and `continue` before the corner test.
- Effort S. Risk low — check Sprint and Coaster still work (their buttons call their own handlers directly, so they should).

### F9 — Keyboard and gamepad cannot play several games properly  [CODE]
- Title promises "Keyboard … Gamepad supported". Real state:

| Game | Unreachable without touch/mouse |
|---|---|
| Race Kart, River Rush | SPEED (boost is pointer-only, `kart.ts:761`) |
| Croc River Raft | Everything — paddles are pointer-only, `ability()` is empty (`raft.ts:402`) |
| Dodge Brawl | THROW, CATCH, DODGE (`dodgeball.ts:157`) |
| Olympic Sprint | PUNCH, DASH |
| Foot Brawl | WIDEN |
| Roller Rush Duo | USE, SWITCH |

- Matters for the big-screen/TV goal and for desktop players.
- Change: extend `Input` with two extra actions (`KeyE`/`KeyQ`, gamepad B/Y) and hold-state for Space; map per game. Raft: ←/→ = paddles.
- Effort M. Risk low.

### F10 — Title-screen control text is wrong and tiny  [RUN + CODE]
- Text (`screens.ts:65`, 13 px, 85 % opacity): "Touch left side to move, tap right for ⚡".
- Reality (`input.ts:150-173`): the stick appears under a touch anywhere on screen; ⚡ is only the bottom-right 150 px corner. Tapping the right side elsewhere starts a stick.
- Change: delete the paragraph. Replace with a "❓ HOW TO PLAY" button opening the generic control card from (b).
- Effort S. Risk none.

### F11 — Landscape menus are clipped at the top and cannot be scrolled back  [RUN]
- `.screen` uses `justify-content:center` with `overflow-y:auto` (`styles.css:35-40`). At 640x360 the title content is 522 px tall: the "BASH ARENA" logo is cut off and unreachable; hero select hides its heading and puts NEXT below the fold; versus cuts its title and BACK (`m-landscape.png`).
- Change: `.screen{justify-content:flex-start}` plus `.screen>:first-child{margin-top:auto}` and `.screen>:last-child{margin-bottom:auto}`.
- Effort S. Risk none.

### F12 — Text and touch targets are below phone minimums  [RUN, measured at 390x780]
| Element | Now | Should be |
|---|---|---|
| Hero names `.cc .n` | 9.5 px | 12 px |
| Tier chip `.tier` | 9 px | remove (see F7) |
| World "4 games" `.fd` | 10.5 px @ 75 % | 12 px @ 100 % |
| World names `.fn`, versus names, stat labels, ULT line | 11 px | 13 px |
| Game description `.ds` | 11.5 px @ 80 % | 14 px @ 95 % |
| Objective `#objective` | 12 px @ 85 % | 14 px @ 100 % |
| Results rows | 13 px | 15 px |
| Difficulty buttons | 38 px tall | 46 px |
| Mute / Quit | 40x40 px, 8 px apart | 48x48 px, separated |
| Settings toggles | 37-39 px tall | 46 px |

- Effort S. Risk none.

### F13 — Sprint buttons overlap at 390 px  [RUN]
- DASH is `left:22px` 98 px wide; PUNCH is `right:182px` 104 px wide (`sprint.ts:717-718`). They collide by about 16 px (`390x780-pirate-4-t3.png`).
- Change: PUNCH → `right:36px; bottom:168px` (stacked above RUN).
- Effort S. Risk none.

### F14 — Quit has no confirmation and sits next to mute  [RUN + CODE]
- `main.ts:91`: one touch on the red ✕ ends the match. It is 8 px from the speaker button.
- Change: first tap turns the button into "LEAVE?" for 2 s; second tap quits. Move ✕ to the top-left.
- Effort S. Risk none.

### F15 — Results screen teaches nothing  [RUN]
- "💀 YOU LOSE!" + "Last basher standing wins." + REMATCH / OTHER GAMES (`390x780-06-results.png`).
- Change: show the game's TIP line under the title when you did not win; add "NEXT GAME ▶" (next in the world).
- Effort S. Risk none.

### F16 — Dead or misleading controls  [CODE, RUN for the icon]
- Watermelon Bomb uses `stickMode='float'` (`hotpotato.ts:19`) although nobody can move: a stick appears and does nothing. Set to `'none'`.
- Avalanche Run / Volcano Rush: ⚡ jumps, but rock and fireball hit tests ignore the player's height (`climb.ts:326`, `:225`), so jumping avoids nothing. Do not teach "jump" there; hide ⚡ in those two games.
- Race Kart steering is kart-relative under a fixed overhead camera (`kart.ts:481`), so it feels mirrored when the kart drives toward the viewer. Consider "thumb up = outer lane, thumb down = inner lane" as an option (control mapping only).
- Effort S each. Risk: kart remap medium (needs play-testing), others none.

### F17 — Five taps to the first match, and developer tools on the front page  [RUN]
- PLAY → NEXT → world → game → START. Default difficulty NORMAL. Front page also shows TUNING, CAMERA SHAKE, QUALITY and a permanent FPS badge (`fps.ts`).
- Change: "▶ QUICK PLAY" as the top button (EASY on first run, a starter playlist of the simplest games: Gem Grab, Paint Panic, Mallet Mash, Ice Hockey, Ring Rumble). Move settings behind a ⚙ button; show FPS only with `?fps=1`.
- Effort S-M. Risk low.

### F18 — Hero select does not explain what it shows  [RUN]
- "ULT: Lightning Blink" with no description; four abbreviations; bars exaggerate differences that are capped at 15 % (`characters.ts:65-72`).
- Change: one plain line per hero (text in (d)).
- Effort S. Risk none.

---

## (b) Design: HOW TO PLAY card + first-time control overlay

### What other games do
| Game | How it teaches | What to copy |
|---|---|---|
| Mario Party | Before every mini-game: rules (2 sentences) + control list with button pictures, next to a live practice area; everyone presses ready | Fixed card layout: rules, controls, ready |
| Fall Guys / Stumble Guys | 4-5 s intro card: round name, type badge (RACE / SURVIVAL / TEAM), one line, then 3-2-1-GO | Type badge + one line + countdown |
| Brawl Stars | First match is guided: a hand shows "drag to move"; every match opens with one goal sentence | Learn by doing; ghost hand; auto-dismiss when the player does it |
| Among Us | Full-screen role reveal in the role's colour | Role card for Great Escape and Night Heist |
| Jackbox | Skippable intro; each phone shows only what that player must do | Split text into "goal" (shared screen) and "your controls" (your phone) for the big-screen mode |
| WarioWare | One verb: "DODGE!" | The GO banner is the verb |

### 1. HOW TO PLAY card
- **Where (offline):** on the existing versus screen (`#scrVs`), replacing the `#vsMap` paragraph. No extra screen, no extra tap. START is the "skip".
- **Where (online):** in the series intermission (`online.ts:479-482`), replacing `def.blurb`. The server countdown already gives the reading time.
- **Where (in match):** a ❓ button in the HUD re-opens it (pauses offline play; overlay only online).
- **How long:** stays until START offline. If the player has seen this game fewer than 3 times, START is disabled for 1.2 s so a double-tap cannot skip the first read.
- **Layout at 390x780** (card `min(360px, 92vw)`, panel colour `--panel`, radius 18 px):

```
┌──────────────────────────────────────┐
│ 🏒  ICE HOCKEY BRAWL      [ SCORE ]  │  22px Bungee + type chip 11px
│                                      │
│ 🕹  MOVE                             │  label 11px caps, aqua
│     Slide your finger left and       │  text 16px Nunito 800
│     right to move along your wall.   │
│ 🎯  GOAL                             │
│     Block the puck. …                │
│ 🏆  WIN                              │  label gold
│     Most points after 2:00 wins.     │
│ ┌──────────────────────────────────┐ │
│ │ 💡 Tap ⚡ before the puck …      │ │  tip strip 14px, gold border
│ └──────────────────────────────────┘ │
│   [ mini phone picture: where your   │  120x64 px diagram, same colours
│     thumbs go and which buttons ]    │  as the real buttons
└──────────────────────────────────────┘
   (4 small portraits, YOU highlighted)
        [      START ▶      ]            56px tall
```
- **Landscape 640x360:** card on the left half, portraits + START on the right half.
- **Type chips:** SCORE, SURVIVE, RACE, 2 v 2, TEAM-UP, ROLES. Replaces "T1 · Learn".
- **Keyboard players:** when `matchMedia('(pointer:fine)')` matches, the MOVE line is swapped for the KEYS line from (c).

### 2. Countdown
- After START: camera already on the arena, big "3 · 2 · 1 · GO!" (reuse `#banner`, 800 ms each), input locked, `game.tick` not called. The MOVE line stays on screen as a ribbon at the bottom until 4 s after GO.
- Role games show the role card during the countdown: full-width band in role colour, "YOU ARE THE GUARD 🥢 — catch all 3".

### 3. First-time control overlay (coach marks)
- **When:** the very first match on this device (`localStorage['ba-coach']` unset), and the first 2 plays of each mechanic for that mechanic's buttons (`ba-seen-<mechanic>` counter).
- **What:** screen dimmed 50 %, countdown held.
  - A ghost thumb slides in a circle on the lower-left with the stick drawn under it: "DRAG ANYWHERE TO MOVE".
  - A pulsing ring on each real button with a one-word bubble: "JUMP", "HOLD = FAST", "TAP FAST".
- **Dismiss:** as soon as the player moves the stick for 0.5 s, or taps "GOT IT" (56 px), or after 6 s. Then the countdown runs.
- **Skip for good:** "Don't show tips" checkbox in ⚙ Settings; "Show tips again" resets the counters.

### 4. Data shape (new file `src/data/howto.ts`, keyed by game id so `maps.ts` stays in sync with the server catalog)
```ts
export interface HowTo { type: 'SCORE'|'SURVIVE'|'RACE'|'2 v 2'|'TEAM-UP'|'ROLES';
  move: string; keys: string; goal: string; win: string; tip: string; ability?: string; }
export const HOWTO: Record<string, HowTo> = { 'frost-1': { … }, … };
```
- `ability` = the word printed under the ⚡ button (F5). Omit it to hide the button.
- Effort for all of (b): M-L (card S, countdown S, coach overlay M). Risk low; nothing touches game rules.

---

## (c) Ready-to-ship text for all 33 games

Written for touch. Every line was checked against the game module named in brackets. "⚡" means the button in the bottom-right corner. Hero power = the hero's special move (14 s recharge).

Shared KEYS lines (keyboard), by control style:
- **K-run:** Arrows or WASD = move · Space = ⚡ · Shift = jump
- **K-hockey:** ← → or A D = slide · Space = ⚡
- **K-lava / K-climb:** Arrows or WASD = move · Space or Shift = jump
- **K-kart:** ← → = steer · Space = use item · (SPEED: click the button — see F9)
- **K-chairs:** Space = RUN / SIT · Shift = HIT
- **K-tap:** Space = tap (RUN / SPEED UP / PASS / SMASH)

### Frostbite Arena
**frost-1 · Ice Hockey Brawl** — SCORE — K-hockey — ⚡ label: POWER  [`hockey.ts`]
- MOVE: Slide your finger left and right. You guard the wall at the bottom.
- GOAL: Block the puck. Do not let it get past your wall.
- WIN: Everyone starts with 10 points. Each puck that gets past you costs 1 point. Most points after 2 minutes wins. 0 points = out.
- TIP: Tap ⚡ before the puck comes. Your next hit is a super-fast POWER SHOT.

**frost-2 · Slip & Slide** — SURVIVE — K-run — ⚡ label: POWER  [`icepush.ts`]
- MOVE: Drag anywhere to run. The ice is slippery! Tap ⚡ for your hero power.
- GOAL: Bump the other players through the ice wall and off the rink.
- WIN: You have 3 lives. Fall off = lose 1. Last player left wins. After 2 minutes, most lives wins.
- TIP: Each piece of wall saves you one time, then it breaks. Grab the yellow ⚡ box to freeze everyone else for 3 seconds.

**frost-3 · Snowball Smash** — SCORE — K-run — ⚡ label: THROW  [`throwfight.ts`, snow mode]
- MOVE: Drag to run. Run over a snowball to pick it up. Tap ⚡ to throw it.
- GOAL: Hit the other players with snowballs.
- WIN: Small snowball = 1 point. Big snowball = 2 points. Most points after 100 seconds wins.
- TIP: Your throw aims by itself at the nearest player. Get close, then tap ⚡. Grab boxes: 👟 fast, 🛡️ shield, ⚡ freeze the others.

**frost-4 · Avalanche Run** — RACE — K-climb — ⚡ hidden  [`climb.ts`]
- MOVE: Drag up to climb. Drag left and right to get out of the way.
- GOAL: Climb to the white line at the top of the mountain.
- WIN: First to the top wins. If nobody gets there in 60 seconds, the highest climber wins.
- TIP: Step sideways when a rock rolls down — it knocks you back. Grab the ❄ box to freeze the others for 3 seconds.

### Inferno Arena
**inferno-1 · Lava Hockey** — SCORE — K-hockey — ⚡ label: POWER  [`hockey.ts`]
- MOVE: Slide your finger left and right. You guard the wall at the bottom.
- GOAL: Block the fire puck. Do not let it get past your wall.
- WIN: Everyone starts with 10 points. Each puck that gets past you costs 1 point. Most points after 2 minutes wins. 0 points = out.
- TIP: More pucks join in later — up to 3 at once. Watch them all!

**inferno-2 · Floor Is Lava** — SURVIVE — K-lava — ⚡ label: JUMP  [`lavafloor.ts`]
- MOVE: Drag to run. Tap ⚡ to jump. Tap ⚡ again in the air for a long leap.
- GOAL: Stay on the stone tiles. A tile falls 1 second after anyone steps on it.
- WIN: Fall in the lava and you are out. Last player standing wins.
- TIP: Never stand still! The long leap flies 2 tiles forward — use it to cross holes.

**inferno-3 · Blast Zone** — SURVIVE — K-run — ⚡ label: THROW  [`throwfight.ts`, bomb]
- MOVE: Drag to run. Run over a bomb to pick it up. Tap ⚡ to throw it.
- GOAL: Hit the other players with bombs. Everyone has 100 health.
- WIN: 0 health = out. Last player standing wins. After 90 seconds, most health wins.
- TIP: A bomb hurts every rival near the blast, so throw at groups. Step off the glowing circles — fire is about to shoot up.

**inferno-4 · Volcano Rush** — RACE — K-climb — ⚡ hidden  [`climb.ts`, volcano]
- MOVE: Drag up to climb. Drag left and right to get out of the way.
- GOAL: Climb to the top of the volcano.
- WIN: First to the top wins. If nobody gets there in 60 seconds, the highest climber wins.
- TIP: The guardian at the top throws fireballs. Big ones stun you longer. Keep moving side to side.

### Dune Clash
**dune-1 · Race Kart** — RACE — K-kart  [`kart.ts`]
- MOVE: Your kart drives by itself. Drag left and right to steer. Hold SPEED to go fast. Tap ITEM to use an item.
- GOAL: Drive around the ring as many times as you can.
- WIN: Most laps after 60 seconds wins.
- TIP: Drive through the floating pictures to get an item. 🚀 and ⚽ hit the kart in front. 🍌 trips karts behind you. 👟 is a boost. ⚡ stops everyone else.

**dune-2 · Musical Chairs** — SURVIVE — K-chairs  [`musicalchairs.ts`]
- MOVE: You walk by yourself. Tap RUN to go faster.
- GOAL: When the music stops, tap SIT fast to grab a chair.
- WIN: There is always one chair too few. No chair = out. Last player sitting wins.
- TIP: Stay near an empty chair. When the yellow HIT button shows, tap it to knock down a player next to you.

**dune-3 · The Great Escape** — ROLES — K-run (no buttons)  [`chase.ts`]
- MOVE: Drag to run. There are no buttons in this game.
- GOAL: One player is the GUARD. The other three are RUNNERS. The game tells you which one you are.
- WIN: Runners: do not get touched for 55 seconds. Guard: touch all three runners before time runs out.
- TIP: Runners, grab boxes: 👟 makes you faster than the guard, ❄ freezes a player near you, the slingshot stuns one. Hide behind walls.

**dune-4 · Night Heist** — ROLES — K-run, Space = torch  [`maze.ts`]
- MOVE: Drag to run. Robbers: tap TORCH to turn your light on and off.
- GOAL: One player is the COP. Three are ROBBERS. Robbers shine their torches on the cop. The cop stays out of the light.
- WIN: Robbers win when the COP BLINDED bar is full (6 seconds of light). The cop wins if 60 seconds pass first.
- TIP: Robbers: shine together, the bar fills faster. Your torch has 3 battery bars — turn it off to charge. Cop: touch a robber from behind to stun them for 2 seconds.

### Wildwood Arena
**wild-1 · River Rush** — RACE — K-kart  [`boat.ts`]
- MOVE: Drag left and right to steer. Hold SPEED to go fast. Tap ITEM to use a weapon.
- GOAL: Race your boat down the river to the castle.
- WIN: First boat through the castle gate wins. After 60 seconds, the boat that is furthest wins.
- TIP: Drive over the glowing pads for a boost. Keep away from the rocks and the river bank — hitting them slows you down.

**wild-2 · Rolling Logs** — SURVIVE — K-run — ⚡ label: POWER  [`dodge.ts`, logs]
- MOVE: Drag to run. Tap JUMP to hop over a log. Tap ⚡ for your hero power.
- GOAL: Big logs roll across and push you. Do not get pushed off the edge.
- WIN: You have 3 lives. Fall off = lose 1. Last player standing wins. After 75 seconds, most lives wins.
- TIP: Stay in the middle. Jump just before a log reaches you. The logs get faster and faster.

**wild-3 · Watermelon Bomb** — SURVIVE — K-tap  [`hotpotato.ts`]
- MOVE: Nobody runs. Tap a player — or tap PASS — to throw the watermelon to them.
- GOAL: Do not hold the watermelon when it explodes.
- WIN: The player holding it when it goes BOOM is out. Last player left wins.
- TIP: Watch the big number. It can explode any time after 8. When the number turns red, pass it right away!

**wild-4 · Foot Brawl** — 2 v 2 — ↑ ↓ = slide · Space = SMASH  [`foosball.ts`]
- MOVE: Drag up and down to slide. Tap SMASH when the ball is near you.
- GOAL: You are on the BLUE team, on the left. Shoot the ball into the RED goal on the right.
- WIN: First team to 3 goals wins. After 60 seconds, the team with more goals wins.
- TIP: Tap WIDEN to make the red goal bigger for a few seconds. Then SMASH!

### Sky Island Arena
**sky-1 · Croc River Raft** — TEAM-UP — (touch/mouse only today, see F9)  [`raft.ts`]
- MOVE: Tap LEFT and RIGHT to paddle. Both = go straight. Only LEFT = the raft turns right. Only RIGHT = it turns left.
- GOAL: All four players ride one raft. Paddle it down the river to the flag.
- WIN: Everyone wins if the raft reaches the flag in 50 seconds.
- TIP: In the fast white water, keep tapping both buttons. If the PADDLE POWER bar runs empty, the raft flips over.

**sky-2 · Dodge Brawl** — 2 v 2 — (buttons touch/mouse only today, see F9)  [`dodgeball.ts`]
- MOVE: Drag to run. Run over a ball to pick it up. Tap THROW. Tap DODGE to dash away.
- GOAL: You are on the LEFT team. Hit the players on the right side with the ball. Nobody can cross the middle line.
- WIN: Everyone has 3 lives. Knock out both players on the other team to win. After 75 seconds, the team with more lives wins.
- TIP: When CATCH turns blue, tap it! A catch saves you and brings back a teammate or costs the thrower a life. Hold THROW for a red power throw.

**sky-3 · Wind Gauntlet** — SURVIVE — K-run — ⚡ label: POWER  [`dodge.ts`, wind]
- MOVE: Drag to run. Tap ⚡ for your hero power.
- GOAL: A strong wind pushes everyone. Do not get blown off the island.
- WIN: You have 3 lives. Fall off = lose 1. Last player standing wins. After 75 seconds, most lives wins.
- TIP: Push your thumb against the wind and stay near the middle. The wind slowly turns and gets stronger.

**sky-4 · Roller Rush Duo** — 2 v 2 — K-tap  [`coaster.ts`]
- MOVE: Tap SPEED UP again and again to pump your cart forward.
- GOAL: You and a teammate share one cart. Race the other cart to the end of the track.
- WIN: First cart to 100 metres wins. After 90 seconds, the cart that is furthest wins.
- TIP: A steady beat is enough — about 2 taps a second. Tap USE when you get a power-up, and tap SWITCH! when it pops up for a shortcut.

### Mech Factory
**mech-1 · Gear Bash** — SURVIVE — K-run — ⚡ label: POWER  [`pushout.ts`, gears]
- MOVE: Drag to run. Tap ⚡ for your hero power.
- GOAL: Push the other players off the round floor. Watch out for the two big spinning bars — they sweep you to the edge.
- WIN: You have 3 lives. Fall off = lose 1. Last player standing wins. After 90 seconds, most lives wins.
- TIP: The floor keeps getting smaller. Stay near the middle and run into players fast to bump them hard.
- (Add "Tap JUMP to hop over a bar" to MOVE once F4 ships.)

**mech-2 · Laser Dodge** — SURVIVE — K-run — ⚡ label: POWER  [`dodge.ts`, lasers]
- MOVE: Drag to run. Tap JUMP to hop over a laser. Tap ⚡ for your hero power.
- GOAL: Two red laser beams spin around the room. Do not touch them.
- WIN: You have 3 lives. Each laser touch = lose 1. Last player standing wins. After 75 seconds, most lives wins.
- TIP: The two beams spin in opposite ways and speed up. Jump when a beam is close.

**mech-3 · Robot Rumble** — SCORE — K-run — ⚡ label: SMASH  [`mash.ts`, robots]
- MOVE: Drag to run. Run into a robot to smash it. Tap ⚡ for a shockwave that smashes every robot near you.
- GOAL: Smash as many robots as you can.
- WIN: Robot = 2 points. Gold robot = 5 points. Most points after 60 seconds wins.
- TIP: Go for gold robots first. Save ⚡ for when lots of robots are close — it takes 7 seconds to charge again.

**mech-4 · Conveyor Chaos** — SURVIVE — K-run — ⚡ label: POWER  [`dodge.ts`, conveyor]
- MOVE: Drag to run. Tap ⚡ for your hero power.
- GOAL: The floor is a moving belt. It drags you sideways into the red crusher walls. Run the other way!
- WIN: You have 3 lives. Crushed = lose 1. Last player standing wins. After 75 seconds, most lives wins.
- TIP: The belt changes direction every 8 seconds. Stay in the middle and be ready to run the other way.

### Pirate Cove
**pirate-1 · Cannon Blast** — SURVIVE — K-run — ⚡ label: THROW  [`throwfight.ts`, cannon]
- MOVE: Drag to run. Run over a cannonball to pick it up. Tap ⚡ to throw it.
- GOAL: Hit the other players. Everyone has 100 health.
- WIN: 0 health = out. Last player standing wins. After 90 seconds, most health wins.
- TIP: About 5 hits knock a player out. Your throw aims by itself at the nearest player, so get close first.

**pirate-2 · Sinking Ship** — SURVIVE — K-run — ⚡ label: POWER  [`breaktiles.ts`, side]
- MOVE: Drag to run. Tap ⚡ for your hero power.
- GOAL: The deck is breaking! A plank shakes and then falls about 1 second after someone steps on it. Do not fall in the sea.
- WIN: You have 3 lives. Fall = lose 1. Last player standing wins. After 90 seconds, most lives wins.
- TIP: Keep moving to planks nobody has stepped on. The far end of the ship (top of the screen) sinks first.

**pirate-3 · Treasure Scramble** — SCORE — K-run — ⚡ label: POWER  [`collect.ts`, coin]
- MOVE: Drag to run. Tap ⚡ for your hero power.
- GOAL: Gold coins fall from the sky. Run over them to grab them.
- WIN: Most coins after 60 seconds wins.
- TIP: Grab the purple magnet power-up — coins fly to you for 6 seconds.

**pirate-4 · Olympic Sprint** — RACE — ← → = lane · Space = RUN  [`sprint.ts`]
- MOVE: Tap RUN again and again to run. Drag left and right to change lane. PUNCH knocks down a runner beside you. DASH is a short speed boost.
- GOAL: Run 200 metres to the finish line.
- WIN: First over the line wins the gold medal.
- TIP: Tap RUN in a steady, even beat. That is faster than wild tapping. Save DASH for the end.

### Classic Arena
**classic-1 · Ring Rumble** — SURVIVE — K-run — ⚡ label: POWER  [`pushout.ts`]
- MOVE: Drag to run. Tap ⚡ for your hero power.
- GOAL: Bump the other players off the glowing ring.
- WIN: You have 3 lives. Fall off = lose 1. Last player standing wins. After 90 seconds, most lives wins.
- TIP: There is no wall — do not run off the edge! The ring keeps getting smaller, so stay near the middle.

**classic-2 · Gem Grab** — SCORE — K-run — ⚡ label: POWER  [`collect.ts`]
- MOVE: Drag to run. Tap ⚡ for your hero power.
- GOAL: Gems fall from the sky. Run over them to grab them.
- WIN: Most gems after 60 seconds wins.
- TIP: Go where the others are not. Grab the purple magnet — gems fly to you for 6 seconds.

**classic-3 · Paint Panic** — SCORE — K-run — ⚡ label: BOMB  [`paint.ts`]
- MOVE: Drag to run. Tap ⚡ to drop a PAINT BOMB that paints the 9 tiles around you.
- GOAL: Every tile you walk on turns your colour. Other players can paint over it.
- WIN: Most tiles in your colour after 60 seconds wins.
- TIP: Walk over other players' colours to steal their tiles. The paint bomb is ready again after 8 seconds.

**classic-4 · Crate Brawl** — SURVIVE — K-run — ⚡ label: THROW  [`throwfight.ts`, crate]
- MOVE: Drag to run. Run over a crate to pick it up. Tap ⚡ to throw it.
- GOAL: Hit the other players. Everyone has 100 health.
- WIN: 0 health = out. Last player standing wins. After 90 seconds, most health wins.
- TIP: With empty hands, ⚡ uses your hero power instead. Grab a crate first if you want to throw.

**classic-5 · Mallet Mash** — SCORE — K-run — ⚡ label: SMASH  [`mash.ts`]
- MOVE: Drag to run. Run into a target to smash it. Tap ⚡ for a shockwave that smashes every target near you.
- GOAL: Targets pop up from the floor. Smash as many as you can.
- WIN: Target = 2 points. Gold target = 5 points. Most points after 60 seconds wins.
- TIP: Go for the gold ones first. Save ⚡ for when lots of targets are close.

### Short in-match objective lines (replace the `objective` strings; max ~34 characters so they fit one line at 14 px)
| Mechanic | New objective line |
|---|---|
| goal | Block the puck · 0 points = out |
| icepush | Bump them off the ice · 3 lives |
| throwfight (snow) | Hit players · most points wins |
| throwfight (others) | Grab · throw · last one standing |
| climb | First to the top wins! |
| lavafloor | Tiles fall! Last one standing wins |
| kart | Most laps in 60 seconds wins |
| musicalchairs | Music stops → tap SIT! |
| chase | RUNNER: don't get caught / GUARD: catch all 3 |
| maze | ROBBER: light the cop / COP: stay in the dark |
| boat | First boat to the castle wins |
| dodge logs | Jump the logs · don't fall off |
| dodge lasers | Jump the lasers · 3 lives |
| dodge wind | Fight the wind · don't fall off |
| dodge conveyor | Run from the crushers · 3 lives |
| hotpotato | Pass it before it goes BOOM! |
| foosball | BLUE team · first to 3 goals |
| raft | Paddle LEFT + RIGHT to the flag |
| dodgeball | LEFT team · hit them out |
| coaster | Tap SPEED UP · first to 100 m |
| pushout | Bump them off · 3 lives |
| breaktiles | Floor is breaking · 3 lives |
| collect | Grab the most before time is up |
| paint | Paint the most tiles |
| mash | Smash targets · gold = 5 |
| sprint | Tap RUN · first to the line |

---

## (d) Menu and HUD fixes

### Wording
| Where | Now | Change to |
|---|---|---|
| Title paragraph | "Original 2-4 player arcade brawler · … Touch left side to move…" | "33 party games. Play with friends or bots." + ❓ HOW TO PLAY button |
| Title buttons | PLAY / DAILY / PLAY ONLINE / LEADERBOARD / TUNING | ▶ QUICK PLAY / 🎮 PICK A GAME / 🌐 PLAY WITH FRIENDS / 📅 DAILY / 🏆 / ⚙ |
| Hero screen heading | CHOOSE YOUR HERO | PICK YOUR HERO |
| Stat labels | SPD / STR / ACC / DEF | SPEED / PUSH / AIM / TOUGH (or drop the bars) |
| Power line | "ULT: Lightning Blink" | "⚡ POWER: Lightning Blink — jump forward in a flash" |
| Difficulty | EASY / NORMAL / HARD / EXPERT, default NORMAL | label the row "BOTS:"; default EASY on first run |
| Game list | "T1 · Learn" chips | type chip (SCORE / SURVIVE / RACE / 2 v 2 / TEAM-UP / ROLES) |
| Game list description | blurb | the GOAL line from (c), 2-line clamp |
| Results subtitle | "Last basher standing wins." | "Last player standing wins." + the TIP when you lost |
| Results title | "FULL TIME!" for 2nd/3rd | "2ND PLACE!" / "3RD PLACE!" |
| Banners | "YOU ARE OUT!" etc. | keep; add "YOU ▼" marker |

Hero power one-liners (from `ultimates.ts`):
- Zap — Lightning Blink: jump forward in a flash.
- Vex — Shadow Spin: spin and knock back players near you.
- Luna — Phantom Clone: leave a copy that bots chase, and run faster.
- Ollie — Gadget Burst: a big blast that pushes everyone away.
- Slam — Ground Shaker: freeze players near you for a moment.
- Rolo — Repair Field: a shield for 3 seconds.
- Pix — Boom Drop: freeze and push players near you.
- Brutus — Rolling Fortress: a shield, and push players near you.

### CSS values (`src/ui/styles.css`)
```css
.tag            { font-size: 15px; opacity: .95; }
.cc .n          { font-size: 12px; }
#selInfo .sl    { font-size: 12px; }
#selInfo .selUlt{ font-size: 13px; }
.diff           { font-size: 14px; padding: 13px 16px; min-height: 46px; }
.famCard .fn    { font-size: 13px; }
.famCard .fd    { font-size: 12px; opacity: 1; }
.gameBtn .nm    { font-size: 16px; }
.gameBtn .ds    { font-size: 14px; opacity: .95; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.vsCard .n      { font-size: 13px; }
.resRow .rn, .resRow .rs { font-size: 15px; }
#objective      { font-size: 14px; opacity: 1; max-width: 86vw; white-space: nowrap; }
#clock          { font-size: 22px; }
#mute, #quit    { width: 48px; height: 48px; }
#quit           { right: auto; left: 10px; }            /* away from mute */
.settingRow > button, .settingRow > select { min-height: 46px; }
/* landscape clipping fix (F11) */
.screen { justify-content: flex-start; }
.screen > :first-child { margin-top: auto; }
.screen > :last-child  { margin-bottom: auto; }
/* landscape HUD: one row instead of three */
@media (orientation: landscape) and (max-height: 480px) {
  #hudHeads { justify-content: flex-start; left: 8px; }
  #clock { top: 8px; }  #objective { top: 44px; }
  #mute { top: 8px; }   #quit { top: 8px; }
}
```

### HUD structure
- **`#hudSlot`**: `position:fixed; top:132px; left:50%; transform:translateX(-50%); display:flex; flex-direction:column; align-items:center; gap:6px`. Raft/boat/coaster maps, the dodgeball hearts, the watermelon counter, the music notes and the maze label are appended here instead of using fixed `top:` values. Minimaps shrink to 84 px tall on screens under 700 px high, or dock to the left edge.
- **Head tiles**: add a unit so numbers mean something — "♥3", "10 pts", "20 m", "LAP 1"; "IN" → "♥".
- **⚡ button** (replaces `#abilityHint`): 72 px circle, `right:22px; bottom:26px`, full colour, word underneath from `HOWTO[id].ability`, conic-gradient ring for cooldown. Hidden when the word is omitted. The tap zone becomes the button itself plus 16 px, not a 150 px corner.
- **JUMP button**: shared helper, 80 px, `right:22px; bottom:118px` (directly above ⚡).
- **Button minimums**: every in-match button at least 64 px in its smaller dimension (kart ITEM/SPEED and dodgeball buttons are 52-55 px tall today).
- **Sprint**: PUNCH moves to `right:36px; bottom:168px`; `#clock` hidden.
- **Countdown + "YOU ▼"**: see (b).
- **Quit**: two-tap confirm.
- **Order fix**: `match.ts:180` moved above `:164`.

---

## (e) Accessibility and ease options worth adding

Put these in one ⚙ SETTINGS screen (saved in `localStorage`, same pattern as `muteAll`).

| Option | What it does | Implementation note | Effort |
|---|---|---|---|
| Button size S / M / L | Scales all in-match buttons ×1.0 / 1.2 / 1.4 | CSS variable `--btn` used by the shared button style; per-game inline sizes must be moved to classes first | M |
| Left-handed mode | Buttons on the left, stick expected on the right | Per-game UIs use inline `right:` — switch to a `.ctl-main` class with `inset-inline-end`; mirror the ⚡ zone test in `input.ts:153` | M |
| Fixed stick | Stick always visible at bottom-left instead of appearing under the thumb | New `StickMode 'fixed'`; helps first-timers see where to touch | S |
| Colour-blind player markers | Shape + number per player slot on rings and head tiles (● 1, ▲ 2, ■ 3, ◆ 4); your ring always has a white outline | Hero colours today include green `#7ED321`, orange `#FF9C3F` and red `#E05038`, which are hard to tell apart with red-green colour blindness. 2v2: use blue vs orange instead of blue vs red | M |
| Text size Normal / Large | ×1.0 / 1.2 on menus and HUD text | `html{font-size}` + rem units | M |
| Hold instead of tap fast | Holding RUN / SPEED UP counts as steady tapping | Raft already does this (`raft.ts:23 HOLD_INTERVAL`). For Sprint and Coaster cap it slightly below a perfect rhythm so it is an assist, not an advantage. Needs the owner's OK — it touches game feel | S |
| Vibration | Short buzz on hits and button presses | `navigator.vibrate(15)`; Android only | S |
| Show tips again / Don't show tips | Resets or disables the coach overlay | localStorage counters | S |
| Pause (offline) | ❓ and ✕ pause the match | Engine already has `stop()`/`start()` | S |
| Reduced motion | Already respected for transitions; camera shake already defaults to 0 | Also skip the knockout slow-motion when set | S |

### Arabic language support
The owner is in Kuwait, so this is worth doing properly rather than as a late patch.
- **Text system**: new `src/data/i18n.ts` with `t(key)` and two dictionaries (`en`, `ar`). About 280 strings: 33 × 4 how-to lines, ~70 banners, ~50 menu/HUD labels, button words. Detect with `navigator.language.startsWith('ar')`; add a "العربية / English" switch on the title screen.
- **Fonts**: Bungee and Nunito have no Arabic letters. Add one Arabic display face and one body face, self-hosted like the current fonts (`styles.css:3-16`): for example Baloo Bhaijaan 2 (playful, matches Bungee's weight) and Tajawal or Cairo for body text. Subset to Arabic + digits to keep each file small.
- **Direction**: set `<html lang="ar" dir="rtl">`. Mirror menus and text alignment only. Do **not** mirror the controls — stick left, buttons right is about hands, not reading direction (left-handed mode covers the swap).
- **Pitfalls**:
  - `letter-spacing` breaks Arabic letter joining; force `letter-spacing:0` under `:lang(ar)`. Several inline styles set it (`maze.ts:516`, `sprint.ts:715`).
  - `.toUpperCase()` is used all over the menus; harmless for Arabic but the "all caps" look has no equivalent — use the heavier font weight instead.
  - Text drawn on canvas (Sprint "FINISH", maze role labels, coaster map "YOU / RIVAL") must go through `t()` too.
  - Keep Western digits for clock and scores.
- **Starter glossary (needs review by a native Gulf-Arabic speaker before shipping)**:

| English | Arabic |
|---|---|
| PLAY | العب |
| START | ابدأ |
| BACK | رجوع |
| NEXT | التالي |
| HOW TO PLAY | طريقة اللعب |
| MOVE | الحركة |
| GOAL | الهدف |
| WIN | الفوز |
| TIP | نصيحة |
| YOU | أنت |
| JUMP | اقفز |
| RUN | اركض |
| THROW | ارمِ |
| CATCH | امسك |
| PASS | مرّر |
| SPEED | سرعة |
| LIVES | أرواح |
| YOU WIN! | فزت! |
| YOU ARE OUT! | خرجت! |
| REMATCH | إعادة |
| GOT IT | فهمت |
| SETTINGS | الإعدادات |

  Sample card (Ice Hockey Brawl):
  - الحركة: اسحب إصبعك يمينًا ويسارًا. أنت تحرس الجدار في أسفل الشاشة.
  - الهدف: صدّ القرص ولا تدعه يمرّ من جدارك.
  - الفوز: يبدأ الجميع بـ 10 نقاط. كل قرص يمرّ منك ينقص نقطة. الأكثر نقاطًا بعد دقيقتين يفوز.
  - نصيحة: اضغط ⚡ قبل وصول القرص لتضربه ضربة قوية.
- Effort: M for the system and fonts, M for translating and laying out all strings. Risk: medium for layout (RTL in hand-built inline styles); low for gameplay.

### Note for the big-screen ("phone connects to TV") work
The HowTo data is already split the way that mode needs it: GOAL / WIN / TIP go on the shared screen, MOVE goes on each player's phone (Jackbox model). Whoever builds that screen should read `HOWTO[id]` rather than `blurb`.

---

## Suggested order of work
1. S, same day: F2 banner order, F8 corner-tap order, F10 title text, F11 landscape CSS, F12 sizes, F13 sprint overlap, F14 quit confirm, F16 watermelon stick mode, F7 text swap using (c).
2. M: `howto.ts` + card on versus/intermission, countdown, "YOU ▼" + role card, `#hudSlot`.
3. M: labelled ⚡ button, shared JUMP button (offline + online), keyboard/gamepad parity.
4. M: coach overlay, settings screen with the options in (e).
5. M-L: Arabic.
