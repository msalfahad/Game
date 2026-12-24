# Round 2 — tester & performance engineer: results

Branch `team2/tester` (from `567de6e`). Everything below was measured by
running the built game in headless Chromium at 390x780 unless it says
otherwise. "Before" is the build of `567de6e`; "after" is this branch.

Headless Chromium renders in software, so **GPU time and real frame rates
were not measured**. What is measured: download bytes, live WebGL objects,
draw calls / triangles / textures per frame, CPU time per frame, and
behaviour.

## 1. The numbers

### Download

| | Before | After | |
|---|---:|---:|---|
| `dist/` total | 38.3 MB (125 files) | **15.8 MB** (124 files) | −59 % |
| Published source map | 3,949 kB | 0 | `npm run build:debug` still makes one |
| Voices (48 clips) | 12,966 kB WAV | **836 kB** MP3 | −94 % |
| 2D hero strips (fallback art) | 7,282 kB PNG | 1,354 kB WebP | same 3740x220 pixels, PSNR 39–42 dB |
| Hero portraits (`chars/render`) | 639 kB | 219 kB | 1024x1280 → 640x800 |
| World cards (`maps/<family>.webp`) | 1,495 kB | 572 kB | 1920 → 1280 px wide |
| Icons | 294 kB | 72 kB | palette PNG |
| `chars/hd` (nothing loads it) | 435 kB | 0 | moved to `assets-staging/chars-hd` |
| Hero models | 5,152 kB | 7,163 kB | the 8 light models were **added** (2,011 kB) |
| Game script (brotli) | 247 kB | 247 kB | unchanged |

Bytes a phone transfers on a first visit (Chrome network counters, brotli on):

| Stage | Before | After |
|---|---:|---:|
| Until the title screen is usable | 1,179 kB | **614 kB** |
| Hero select (eight heroes in 3D) | 4,408 kB | **1,677 kB** |
| World select | 1,313 kB | **504 kB** |
| First match (Gem Grab) | 856 kB | **671 kB** |
| Title → first match, total | 7,756 kB | **3,466 kB** (−55 %) |

Before, each voice bark was a 150–480 kB WAV fetched when it was first heard;
a hero's six lines are now about 100 kB together and are fetched when the
match starts.

### Per-frame cost (Medium tier — what a mid-range phone starts on)

Average over the 33 games, 10 s of play each (the shadow pass is included in
draw calls and triangles):

| | Before | After |
|---|---:|---:|
| Triangles per frame | 266.7k | **81.6k** (−69 %) |
| Draw calls per frame | 147 | 150 |
| Live textures | 30 | 27 |
| Games over 300 draw calls or 120k triangles | 33 of 33 | **4 of 33** |

The triangles were the four hero models: 31,000 triangles each, in every game.
Low and Medium now use 7,000–11,500-triangle versions (section 3).

Still over that budget after this round (none of it is in my files):

| Game | Draw calls | Triangles | Cause |
|---|---:|---:|---|
| wild-1 River Rush | 669 | 84k | 815 meshes, 815 separate geometries, 422 materials |
| sky-1 Croc River Raft | 554 | 91k | 650 meshes, none shared or instanced |
| dune-1 Race Kart | 492 | 76k | 300 meshes; 170 of the calls are the shadow pass |
| pirate-4 Olympic Sprint | 157 | 374k | about 310k of it is the arena (stadium and crowd), shadow pass included |

### GPU and memory over a long session

Live WebGL objects, counted in the GL context itself, in the menu after each match:

| | Before | After |
|---|---|---|
| Vertex buffers, 10 mixed matches | 29 → 79 | 31, flat |
| Vertex buffers, the four throw-fight games played 3x | 55 → **403**, +32 per match | 31, flat |
| 66 matches (every game twice): buffers / textures / framebuffers | not run | 31 / 21 / 13, flat from match 4 |
| 66 matches: JS heap after forced GC | not run | 9 MB after match 3, 11–12 MB through the second half |
| 66 matches: DOM elements | not run | 379 → 385 |
| Hero-select WebGL context during a match | 48 buffers, 20 textures, a 304,200-pixel canvas | 0 buffers, 4 textures, a 1-pixel canvas |
| Listeners left on `document` | Hot Potato left one after ✕ | none |

Shader programs rise from 14 to 31 over the 66 matches and are not released
(three.js keeps one shadow-pass shader per material variant). Bounded, and
guarded at 70.

### Mid-range phone emulation

390x780 at device pixel ratio 3, CPU slowed 4x (`scripts/qa/phone.mjs`). CPU
time per frame = game logic + three.js preparing the frame; 16.7 ms is the
whole budget at 60 FPS.

| Game | Low | Medium | High | Draw calls |
|---|---:|---:|---:|---:|
| classic-2 Gem Grab | 6.5 ms | 5.9 ms | 4.7 ms | 94 |
| pirate-4 Olympic Sprint | 10.3 ms | 10.8 ms | 12.7 ms | 153 |
| dune-1 Race Kart | 18.5 ms | 18.3 ms | 17.5 ms | 489 |
| sky-1 Croc River Raft | 21.0 ms | 23.9 ms | 26.8 ms | 555 |
| wild-1 River Rush | 32.0 ms | 29.9 ms | 37.0 ms | 653 |
| 95th percentile, mean of the five | 31.5 ms | 36.7 ms | 37.2 ms | |

What each tier asks of the GPU on that phone: Low 390x780 (0.30 Mpx), no
bloom, 1024² shadow map; Medium 487x975 (0.47 Mpx), half-size bloom, 1024²;
High 546x1092 (0.60 Mpx), full bloom, 2048², full hero models (+185k
triangles).

Reading: **CPU time follows draw calls, not the tier.** Three of the five
games cannot reach 60 FPS on such a phone on any tier, and River Rush cannot
hold 30 at its 95th percentile. Game logic itself is small (0.4–4 ms).

## 2. What changed

**Harness (`scripts/qa/`)** — see `scripts/qa/README.md`.

- `all.sh merged` (`npm run qa`): unused files, download size, GPU leak,
  per-game frame budget + HUD layout, all 33 games to the results screen with
  balance lines, and the eight flows. **11 min 54 s** on the shared 4-core
  machine (limit 15).
- `gpu-leak.mjs` — goal 1a. `games.mjs` — goals 1b and 1c, with the committed
  baselines `perf-baseline.json` and `hud-baseline.json`. `sweep.mjs` prints
  the balance lines — goal 1d. `size.mjs`, `flow-phone.mjs` (30 checks),
  `phone.mjs` are new.
- A test clock of the harness's own: a 3-second fast-forward takes about
  0.3 s instead of 2.4 s, which is what makes the merged mode fit.
- The frame-budget counters repeat to the unit between runs (fixed seed,
  frozen clock). CPU time is corrected for a busy machine.

**Game**

- Voices: MP3 mono 24 kHz, decoded and played through WebAudio. Leading and
  trailing silence trimmed; pauses shortened in one 10 s clip (8.4 s now).
  Originals in `assets-staging/voices`; `scripts/dev/encode-voices.sh` redoes it.
- Light hero models in `public/models/lod/`, used on Low and Medium and in
  hero select; the full model is the fallback if a light one fails to load.
- Hero select gives its GPU memory back when its screen closes.
- Meshes a game detaches mid-match are freed with the arena, wherever in the
  scene they were (this was the throw-fight leak).
- `GameModule.dispose()` — optional hook called by `Match.stop()`; Hot Potato
  uses it.
- Tab in the background: the AudioContext is suspended and nothing is
  scheduled; the time handed to games no longer jumps by the length of the
  absence (it jumped 60 s after a 60 s absence).
- Automatic quality (below).
- Service-worker cache `ba-v3`, so phones drop the cached WAVs and PNG strips.

### Automatic quality, tuned from the phone data

Lower tiers cut only GPU work, and the table above shows CPU time is the same
on every tier. The old governor stepped down whenever the frame rate was under
45 for four seconds, kept the lower tier even when it bought nothing, and
remembered it for three days — so one match of River Rush on a slow phone
would have put every other game on Low.

- A second of low frame rate in which the game's own code used 60 % or more of
  the frame interval is counted as CPU-bound and does not lead to a step down.
- A step down that bought less than 5 % more frames is taken back two seconds
  later, and is not remembered. After two such attempts the governor stops for
  the session.
- Unchanged: 45 FPS threshold, four consecutive one-second windows, 2.5 s
  warm-up, keep lowering under 25 FPS.

Verified with simulated frame times (`flow-phone.mjs`): slow GPU → Medium to
Low, stays, remembered; 28 ms of game code per frame → tier untouched; capped
at 30 FPS → tries Low, returns to Medium, nothing remembered; 58 FPS → nothing.

## 3. Hero models

`scripts/dev/make-hero-lod.mjs` (gltf-transform + meshoptimizer): weld,
simplify, 512² WebP texture, quantize, meshopt compression. Skeleton (24
joints) and all 72 animation channels are kept and checked after writing.

| Hero | Triangles before | After | File before | After |
|---|---:|---:|---:|---:|
| brutus | 31k | 8,160 | 653 kB | 258 kB |
| luna | 31k | 8,339 | 662 kB | 262 kB |
| ollie | 31k | 8,445 | 637 kB | 252 kB |
| pix | 31k | 11,548 | 771 kB | 356 kB |
| rax | 31k | 8,158 | 575 kB | 233 kB |
| rolo | 31k | 7,000 | 602 kB | 214 kB |
| slam | 31k | 6,999 | 607 kB | 212 kB |
| zip | 31k | 7,000 | 640 kB | 219 kB |
| all eight | | | 5,152 kB | 2,011 kB |

Textures went from 1024² to 512² (WebP inside the model file).

Five heroes stop above 7,000 because the simplifier is held to a 2 % error
limit; pix has the most fine detail.

Side by side at phone size, full model left, light model right:

- Hero select, like for like: `img/hero-lod-select.webp`
- Avalanche Run, the closest camera in the game, device pixel ratio 2:
  `img/hero-lod-frost-4.webp` (rivals are random, so compare the same hero)

I could not see a difference at these sizes. Not checked: a tablet or desktop
forced to Medium, where heroes are drawn larger.

## 4. Findings for the other agents

Found by the harness, present before this round, not in my files.

**HUD layout** (`hud-baseline.json` lists them as known, so they do not fail):

- 640x360 (phone held sideways): the objective pill lies under the 🔊 button
  in 31 of 33 games; in dune-4 it also overlaps the game's own panel.
- 360x640: in dune-1 the hero heads and score labels lie under ✕ and 🔊.
- All three sizes: the faint ⚡ corner hint sits under a game button in 7
  games (dune-1, wild-1, wild-4, sky-1, sky-2, sky-4, pirate-4).

**Balance** (information; an idle player, bots at default difficulty):

Two runs of all 33 games on the final build, 0 errors of any kind in both
(the full sweep: 33/33 in 9 min; the fast sweep inside `all.sh merged`: 33/33
in 4 min). Rivals are random, so the lists differ a little between runs.

| | Full sweep | Fast sweep |
|---|---|---|
| The idle player **won** | inferno-3 Blast Zone, sky-2 Dodge Brawl, classic-4 Crate Brawl | inferno-3, sky-2 |
| Decided in under 25 s of play | pirate-2 7.5 s, mech-2 11 s, sky-2 12.5 s, dune-3 14.5 s, inferno-2 15 s, wild-2 16.5 s, frost-4 22 s | pirate-2 7.5 s, sky-2 13 s, mech-2 16 s, frost-4 23 s |
| Longer than 120 s | none | none |

Standing still wins the throw-fight games (inferno-3 and classic-4 are the
same mechanic) and Dodge Brawl in both runs: the bots finish each other off.
Sinking Ship ends for an idle player after 7.5 s in every run. In Olympic
Sprint the match ran 73.5 s although the winner crossed the line at 13.8 s:
it waits for the idle player.

**Performance:** the three arenas in the table of section 1 need their props
merged or instanced; that is where a mid-range phone loses its frame rate.

## 5. Not done, not verified

- Nothing was run on a real phone. MP3 decoding, the light models and the
  governor were verified in desktop Chromium only.
- Three voice lines are still 5.7–7.1 s (brutus-trash, pix-trash,
  slam-trash): continuous speech, and cutting it needs someone to listen.
- `race.ts` is still in the bundle (about 4 kB): six files outside my
  assignment refer to the `'race'` mechanic. `backdrop.ts` and `skydome.ts`
  are imported by nothing, so they add nothing to the download; left in place.
- The arena backgrounds (`maps/*-bg.webp`, 1200x1607, 170–540 kB each) were
  left alone: the arena artist is replacing them.
- The frame-budget and HUD baselines describe this branch. After the art
  branches are merged they must be rewritten once (`games.mjs --update`) and
  the diff read.
- `scripts/tv-socket-test.mjs` was not run; the server is untouched.
