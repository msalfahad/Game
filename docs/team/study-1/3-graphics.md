# Agent 3 — Graphics & Art Direction report (study round, read-only)

Scope: why Bash Arena looks amateur next to Fall Guys / Stumble Guys / Brawl Stars / Mario Party, and the
highest-impact, phone-safe upgrades. Nothing under /home/user/Game was edited, nothing built, no git.

## 0. How this was produced (verified vs. read)

**Verified by running** (headless Chromium, software GL, 390x780 portrait, touch emulated, DPR 1, QUALITY = High default):
- 9 menu screens and 23 offline matches (every mechanic in the catalog), 3 frames each.
  Screenshots: `/tmp/claude-0/s/691903547355/scratchpad/agent3/shots/` (`menu-*.png`, `<gameId>-1..3.png`).
- Pixel measurements on those PNGs (mean luma / saturation of hero vs floor crops, section 1).
- A **runtime-patched proof of concept**: Playwright rewrote the served JS bundle in memory (no file touched) to test
  the code-only fixes A1-A6. Valid "after" frames: `fixA-frost-2.png`, `fixB-inferno-2.png`, `fixC-*.png` (8 games).
  Side-by-side sheet (top row = today, bottom row = patched):
  `/tmp/claude-0/s/691903547355/scratchpad/agent3/before-after.png`
  Driver scripts: `/tmp/claude-0/s/691903547355/scratchpad/tools/agent3/batch.mjs` and `patched.mjs`.
- GLB inspection (triangle counts, texture size, bone names) by parsing the 8 files in `public/models`.

**Read in code only (not run):** MSAA/quality-tier behaviour, shadow settings, memory disposal, env-map absence,
the missing hit-flash on 3D heroes, online screens beyond the first lobby page, results screen.

**Not verified at all:** real phone GPU output and FPS, DPR > 1, landscape, the victory walk / results screen.
Night Heist rendered almost fully black in my capture; that needs a check on a real device before anyone trusts it.

Note for the other agents: the production build registers a service worker on localhost. Playwright `page.route`
patches are silently bypassed from the second page load onward unless the context uses `serviceWorkers: 'block'`.
My first two patched runs were affected; the invalid frames were deleted.

---

## 1. Ranked findings

### F1. Heroes render as dark, grey silhouettes in every arena (the single biggest "amateur" tell)
Evidence (measured on screenshots, 0-255 luma):

| Shot | Hero body crop | Floor crop |
|---|---|---|
| `frost-2-1.png` Brutus / Pix | luma 61 / 51, sat 0.12 / 0.25 | luma 166 |
| `wild-2-2.png` Brutus / Vex | 76 / 73 | 130 |
| `inferno-2-2.png` Slam | 18 | 52 |
| `sky-1-2.png` Vex (chase cam, fills 15% of screen) | **13** | - |
| `classic-4-2.png` Zap | 40 | 36 |

Heroes are 2-3x darker than the floor and almost colourless. Four stacked causes, all confirmed in code:

1. **Light intensities are in the wrong units.** three is 0.160.1 (`node_modules/three/package.json`) and nothing sets
   `useLegacyLights`, so lights are physical: a Lambert surface gets `albedo * intensity / PI`.
   `src/game/world.ts:144-145` uses `AmbientLight 0.75` + `DirectionalLight 0.9`, i.e. about 0.24 + 0.29 of albedo
   at best. The values were clearly written for the pre-r155 convention.
2. **The sun points the wrong way.** `world.ts:146` puts it at `(24, 95, -12)`: almost overhead and slightly *behind*
   the arena. The camera sits at +z, so the faces the player sees get ambient only.
3. **Hero textures are dark and the self-light is tiny.** `src/game/char3d.ts:92` sets `emissiveIntensity = 0.12`.
   The Meshy GLBs ship with emissive = albedo (they are meant to be near-unlit). Mean texture colour, measured:
   Vex `(51,37,58)`, Brutus `(83,63,55)`, Zap `(97,92,59)` sRGB. Black leather + dark denim on most of the cast.
4. **The grade then crushes what is left.** `src/core/postfx.ts:40` applies contrast around 0.5 *in linear space
   before tone mapping* (`c*1.06 - 0.03`), which deletes everything under ~sRGB 0.18; then tint multiply, a vignette
   that removes 25% at edge centres and 60% in corners (`postfx.ts:48-49`), then ACES (`postfx.ts:117`).

Also dead: the "rim" `PointLight(t.trim, 0.6, 300)` at `world.ts:154`. In physical units at ~60 units distance it
contributes about 0.0002. It does nothing.

Why floors look bright anyway: see F3 (an accidental colour-space bug brightens them).

Proof the fix works: `fixC-classic-4.png`, `fixC-mech-1.png`, `fixC-pirate-3.png`, `fixA-frost-2.png` (hero luma
rises from 40-61 to 103-150 and colours return). Change: A1 + A3. Effort S. Risk: per-family tuning (F1 caveat in A1).

### F2. Heroes are about 40 px tall on a 780 px phone screen (5% of screen height)
Evidence: every fixed-camera shot (`frost-3-2`, `dune-2-2`, `mech-3-2`, `classic-3-2`). Maths: hero height is
`HITBOX_RADIUS * 2.15 = 6.45` units (`src/game/player.ts:9, 260`); the portrait camera pulls back by `0.6/aspect`
(`src/core/camera.ts:43-46`) so a 60-unit arena fills the 390 px width; result ~7.5 px/unit, ~40 px after tilt.
Kart Race is worse (~30 px karts, `dune-1-2.png`). Brawl Stars characters are ~10% of screen height, Stumble Guys
15-20%. The two games here with a chase camera (River Rush `wild-1-2.png`, Olympic Sprint `pirate-4-3.png`) are
exactly the two that look closest to a real product.
The proportions make it worse: the models are 6-7 heads tall (see
`/tmp/claude-0/s/691903547355/scratchpad/agent3/hero-contact.png`), so the face, the most recognisable part, is ~6 px.
Change: A6 (visual scale + big head, hitbox untouched). Effort S. Risk: vehicle seats.

### F3. Floors are washed out, stretched and flat
- `src/game/textures.ts:103` and `:209` return `new THREE.CanvasTexture(c)` with **no `colorSpace`**. In r160 that
  means the canvas is read as linear data, so every floor is paler and less saturated than authored (ice, sky and
  desert floors look like pastel fog: `frost-3-2.png`, `sky-2-2.png` floor sat 0.20).
  With the tag applied (and the lights corrected, A1) the deck, ice and neon floors become rich instead of pale:
  compare `pirate-3-2.png` with `fixC-pirate-3.png`, and `classic-4-2.png` with `fixC-classic-4.png`.
- One 512 px canvas is stretched over the whole arena, any size: the climb corridor is 24 x 124 units so the
  snowflake is smeared 5:1 (`frost-4-2.png`); pirate planks are metres wide (`pirate-3-2.png`).
- No anisotropic filtering, so the far half of every floor is blurred at the 34 degree camera tilt.
- `world.ts:191-193` already says real tiling floor maps were planned in `public/textures/` and never landed.
Change: A2 now, asset request B1 next. Effort S / M.

### F4. Fog is tied to arena size, not camera distance: Ice Hockey (the daily/default game) is 50% fog
`world.ts:141`: `Fog(near = halfSize*3, far = halfSize*7.5)`. Hockey uses `halfSize = 14.4` and camera zoom 1.62
(`src/game/match.ts:113, 158`), so the camera is 75.7 units from the rink centre while fog starts at 43 and ends at
108: the rink sits at ~50% fog colour. That is the grey-blue haze in `frost-1-2.png`. The far half of the 30-unit
arenas loses 20-25% too (`wild-2-2.png` far edge). Patched: `fixC-frost-1.png` is crisp. Change: A4. Effort S.

### F5. Film grain, heavy vignette and no anti-aliasing
- Grain: `postfx.ts:51` adds +-0.0175 in linear space before tone mapping (`setTier` forces 0.035, `:144`). Near
  black that is roughly +-14% in display space: the dirty speckle in the dark lower third of every shot
  (`mech-1-2.png`, `frost-1-2.png`). No party game ships grain; it also hurts video/stream compression (relevant
  for the planned big-screen spectator mode).
- Vignette: see F1.4. It darkens exactly where thumbs and buttons are. `smoothstep(0.85, 0.315, x)` also has
  reversed edges, which is undefined behaviour in GLSL ES.
- AA: `src/core/engine.ts:20` asks for `antialias: true`, but everything is drawn through `EffectComposer`
  (`postfx.ts:88`) whose render targets default to 0 samples, so MSAA is silently off. Rink walls, trims and
  rings are stair-stepped in every screenshot.
- `GTAOPass` is constructed and kept in the chain although permanently disabled (`postfx.ts:99-102`): wasted
  full-screen render targets on phones.
Change: A5, A7, A19. Effort S.

### F6. Three art styles that do not belong together
1. Backgrounds: polished painterly key art (`/tmp/claude-0/s/691903547355/scratchpad/agent3/bg-contact.png`). Good.
2. Characters: semi-realistic Meshy models with dark palettes.
3. Everything else: raw three.js primitives. Cones for trees, sails and ice (`world.ts:278-336`), a wireframe sphere
   tumbleweed (`src/game/ambientlife.ts:263`, visible in `dune-2-2.png`), dodecahedron boulders
   (`src/game/games/climb.ts:255`), plain cubes for crates/robots/pickups (`throwfight.ts:210`, `mash.ts:52`,
   white glowing cubes in `wild-1-2.png`), flat blue planes for water, an empty sea-and-gradient world for the
   coaster (`sky-4-2.png`).
Top party games pick one style and apply it to everything. Recommended direction: keep the backgrounds as distant
scenery, move heroes/props/floors/UI to one chunky, saturated toon style. Change: B1-B4, A10, A11.

### F7. A giant prop sits between the camera and the arena
`world.ts:271-276` places 12 props on a full circle at `halfSize*1.5`, including the camera side. In portrait the
one at +z fills the bottom quarter of the screen, on top of the thumb zone: `frost-3-2.png`, `frost-2-2.png`,
`wild-2-2.png`, `wild-3-2.png`, `pirate-2-2.png`, `classic-4-2.png`. Change: A11. Effort S.

### F8. VFX are square pixels and flying cubes
- Ambient snow/embers/stars: `world.ts:358` `PointsMaterial` with no texture = hard white squares up to 8 px
  (`frost-1-2.png`, `sky-2-2.png` where "stars" cover the whole court).
- Hit/KO burst: `match.ts:69-81` spawns up to 22 separate `Mesh(BoxGeometry, MeshBasicMaterial)` per burst, a new
  geometry and material for each, never disposed (a slow GPU-memory leak as well as an ugly effect).
- Lightning is a chain of boxes (`src/game/boltfx.ts:19`).
- No impact ring, no dust on landing, no trail on dashes, no confetti on win.
Change: A10, asset B10. Effort M.

### F9. Hit, freeze, shield and invulnerability feedback is missing on 3D heroes
`player.ts:659-673` tints only `pieceMats` (2D puppet) or a `THREE.Sprite`. Since all 8 heroes now use GLBs
(`char3d.ts:11`), the red hit flash, blue freeze tint, black "zapped" tint, shield tint and 55% invulnerability
blink never show. Same for landing squash: `landSquash` is computed at `player.ts:415-417` in the 3D branch and
never applied to the model. This is both a graphics and a readability bug. (Read in code; consistent with the
captures, where no hero ever changes tint.) Change: A3/A15. Effort S-M.

### F10. HUD and menus look like a prototype
- Player chips show the full-body 512 px art squeezed into 34 px (`src/ui/hud.ts:83`): unreadable blobs in every
  screenshot. Real games use a face in a coloured circle.
- A debug FPS badge is always on (`src/main.ts:20`, `src/ui/fps.ts`), top-left, in every screen.
- The ability control is a lightning emoji at 14% opacity (`src/ui/styles.css:117-119`), not a button.
- HUD overlaps: per-game minimaps are pinned at `top:70px` centre, on top of `#clock` (`top:64px`) and
  `#objective` (`top:100px`): `boat.ts:1111`, `coaster.ts:381`, `raft.ts:563` (see `wild-1-2.png`, `sky-1-2.png`,
  `sky-4-2.png`); banner and taunt bubble collide with the objective pill (`dune-2-2.png`, `inferno-2-2.png`,
  `dune-4-2.png`).
- Title (`menu-1-title.png`): no logo art, a paragraph of control instructions, and four settings rows on the
  front page; background key art is hidden under a 55-82% dark overlay (`src/ui/screens.ts:141-144`).
- World picker (`menu-3-families.png`): the key art is dimmed 55-80% (`screens.ts:218`) and covered by an emoji.
- Game picker (`menu-4-games.png`): emoji + text rows, no picture of the game.
- Emoji are used as icons everywhere (buttons, medals, world cards). They render differently on Apple, Samsung
  and Windows, so the game has no consistent icon set.
- App icon (`public/icons/icon-512.png`) is a crop of a T-pose render with the arms cut off.
Change: A13, A14, assets B5-B9. Effort M.

### F11. Dead space and framing
Fixed-camera games leave the bottom 25-30% of a portrait screen as a black/navy void (`mech-1-2.png`,
`classic-3-2.png`, `pirate-3-2.png`). Kart Race uses only the middle quarter of the screen (`dune-1-2.png`) and
shows low-res yellow "melted" blobs from the 256 px ground-halo alpha map (`world.ts:37-50`, also `dune-2-2.png`).
Change: part of A11/A14 (arena skirt, floor reflection plane or family ground texture), B1.

### F12. Cost without benefit (phone FPS)
- Each hero GLB is ~31,000 triangles with a 1024 px texture (measured). Four heroes plus the shadow pass is
  roughly 250k skinned triangles per frame for characters 40 px tall. ~6-8k triangles would look identical.
- Shadow map 2048 px PCFSoft on every tier (`world.ts:148`, `engine.ts:26-27`), no bias set.
- "Low" quality still runs the full composer with bloom (`postfx.ts:137-145`); only pixel ratio changes
  (`engine.ts:44-53`). Quality choice is not saved and never auto-detected.
- `Engine.clearScene` (`engine.ts:110-112`) removes objects without disposing geometries, materials, 512 px canvas
  textures, the 2048 px shadow map or the 1200x1607 background, so memory grows every match.
- `public/chars/anim/*.png` (7.2 MB) is only a fallback now that all heroes have GLBs.
Change: A8, A17, A18. Effort M.

### F13. Small visible bugs
- Olympic Sprint: the "200 M" track decal is mirrored (`pirate-4-2.png`; `src/game/games/sprint.ts:444-445`).
- Olympic Sprint: at the start all four runners appear stacked on one spot (`pirate-4-2.png`). Possibly caused by
  my held arrow key; worth a check by the gameplay agent.
- Night Heist: screen is black apart from HUD (`dune-4-2.png`, `dune-4-3.png`). Ambient is 0.34 in physical units
  (`maze.ts:164`), i.e. ~0.1 of a very dark albedo. Needs a real-device check.
- Croc River Raft: a large untextured dark block on the left bank (`sky-1-2.png`).
- Gold coins and gems look like dull brown blobs (`pirate-3-2.png`): `collect.ts:63` uses `metalness 0.6` but
  the scene has no environment map anywhere (grep for `environment|PMREM|envMap` finds nothing), so metals have
  nothing to reflect. Same for the hockey rides and mech pylons.

---

## 2. Comparison with the genre leaders

| Trait | Fall Guys / Stumble Guys | Brawl Stars | Mario Party | Bash Arena today |
|---|---|---|---|---|
| Character on screen | 15-20% of height, huge head | ~10%, thick outline | 10-20% | ~5%, realistic proportions |
| Character lighting | near-unlit, rim light, always the brightest thing | flat toon + outline | bright key + fill | darkest thing on screen (luma 13-76) |
| Palette | candy, saturated | saturated, team-coloured | primary colours | navy/black UI, dark heroes, pastel floors |
| World geometry | one chunky style | one chunky style | one style | photo backgrounds + raw primitives |
| Hit feedback | squash, stars, shockwave ring, shake | flash, numbers, shake | flash, stars | flying cubes; flash missing on 3D heroes |
| Post FX | none or light bloom | none | light bloom | bloom + grain + vignette + ACES |
| HUD | face icons, big buttons with art | face icons, radial buttons | face icons | full-body thumbnails, emoji, debug FPS |

The gap is mostly presentation plumbing, not missing content. Most of it closes with section 3A.

---

## 3. Prioritised upgrade list

### (A) Code-only wins

Values marked (tested) were run through the runtime patch; treat them as starting points.

| # | Change | Where | Values | Effort | Risk |
|---|---|---|---|---|---|
| A1 | Fix light units and direction | `world.ts:144-156` | Replace ambient with `HemisphereLight(t.light, t.ground, 1.6)`; sun `2.0` at `(-28, 80, 50)` (camera-side key); replace the dead PointLight with a no-shadow `DirectionalLight(t.trim, 0.8)` from `(0, 40, -60)` as a back rim. I tested ambient 2.0 / sun 2.2: right for frost, inferno, mech, pirate, classic; **too bright for sky and dune** (`fixC-sky-2.png`, `fixC-dune-3.png`, `fixC-sky-1.png`), so use a per-family multiplier (start 0.7 for sky and dune) in `FAMILY_GRADE`. | S | Games with their own lights need the same re-tune: `foosball.ts:64-65`, `sprint.ts:108-110`, `maze.ts:164-187`, `lavafloor.ts:94`, `world.ts:247`. Check all 23 once. |
| A2 | Tag floor canvases sRGB + anisotropy | `textures.ts:27, 37, 103, 209, 234` | `tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;` (tested). Must ship together with A1 or floors go dark. | S | Low |
| A3 | Hero material pass (one function in `char3d.ts:76-97`, cloned per player) | `char3d.ts:92`, `player.ts:284-294` | `emissiveIntensity 0.12 -> 0.32`; lift dark albedo with gamma 0.8 and saturation 1.2 (best baked offline into the GLB textures with sharp: zero runtime cost); fresnel rim `pow(1-NdotV, 2.4) * 0.28` in the **player colour** via `onBeforeCompile`. I tested gamma 0.7 / emissive 0.45 / white rim 0.55: readable everywhere but chalky, so use the lower values. Clone the material per player so the rim colour, hit flash (F9), freeze tint and invulnerability blink can be uniforms. | S-M | Raise bloom threshold `0.82 -> 0.92` (`postfx.ts:105`) or heroes start glowing. |
| A4 | Fog relative to the camera | `world.ts:141` | `near = camDist + halfSize*1.0`, `far = camDist + halfSize*6` (or simply `halfSize*6 / *14`, tested). | S | Low |
| A5 | Clean the grade | `postfx.ts:20-25, 40, 48-51, 144` | grain 0 on all tiers; contrast 1.0 (or run the grade pass *after* `OutputPass` so it works in display space); vignette mix `0.6 -> 0.2`; fix the reversed `smoothstep`; saturation `1.12 -> 1.2`. (tested) | S | Low |
| A6 | Bigger, chunkier heroes without touching rules | `player.ts:260`, `charanim.ts` rig | `baseH = r*2.15 -> r*2.7` (2.8 tested in 8 games, no clipping seen) and `rig.bones.Head.scale.setScalar(1.25)` for a big-head look (`poseRig` only writes quaternions, so scale survives). `HITBOX_RADIUS` and the ground ring stay as they are, so collisions are unchanged. | S | Seated heroes (kart, raft, coaster, boat) may clip their vehicle: keep 2.15 there. Head scale not tested. |
| A7 | Real anti-aliasing | `postfx.ts:88` | `new EffectComposer(renderer, new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 }))` on High/Ultra, 2 on Medium, 0 on Low. | S | MSAA + HalfFloat cost on old phones; tier it. |
| A8 | Quality tiers that actually scale + auto-pick | `engine.ts:44-53`, `postfx.ts:137-145`, `screens.ts:149-150` | Low: no composer (direct render, renderer tone mapping, native MSAA), shadows off, DPR 1. Medium: bloom on, shadow map 1024, DPR 1.25. High: current + MSAA. Auto: reuse the FPS counter in `fps.ts`; if the 3 s average is under 45, step down once. Save to `localStorage`. | M | Low |
| A9 | Blob shadow under every hero | `player.ts:236-257` | One 64 px radial-gradient quad, `MeshBasicMaterial`, opacity 0.35, y = 0.05, scale shrinks with jump height. Works on Low where the shadow map is off and makes jumps readable. | S | None |
| A10 | Particle kit | `world.ts:341-362`, `match.ts:69-98`, `boltfx.ts` | One shared `Points`/`InstancedMesh` pool: soft round sprite (canvas radial gradient), star, ring shockwave quad, dust puff; additive for sparks. Family shapes: snowflake, ember, leaf, bubble. Size 0.8-1.6 units, max 150 live particles. Replace the cube burst and dispose nothing per hit. | M | Low |
| A11 | No props between camera and arena; arena skirt | `world.ts:271-276` | Skip props where `pz > halfSize*0.4`; lower the side ones 20%. Give square arenas a 4-unit-thick coloured base so the bottom of the screen is a platform edge, not a void. | S | None |
| A12 | Tiny environment map | `world.ts` | `PMREMGenerator.fromScene(new RoomEnvironment(), 0.04)` once at boot (or a 3-colour gradient scene), `scene.environment = it`, `envMapIntensity 0.5` on floors/props, 0 on heroes. Makes coins, gems, ice and metal look like materials. | S-M | Re-check A1 brightness after adding it (IBL adds ambient). Not tested. |
| A13 | HUD pass | `hud.ts:83`, `styles.css:100-119`, `main.ts:20` | Face chips: crop the top 38% of `chars/render/<key>.webp` into a 44 px circle with a 3 px ring in the hero colour. FPS badge only with `?fps=1`. Ability: a 72 px round button, bottom-right, with a conic-gradient cooldown ring and a pop when ready. Move minimaps to `top:132px` or the right edge; auto-fade `#objective` after 4 s. | M | Touch layout must be re-checked against per-game buttons. |
| A14 | Menu pass | `screens.ts:62-80, 141-144, 215-218, 306`, `styles.css` | Title: logo image, PLAY / ONLINE / DAILY only, settings behind a gear, overlay `0.55-0.82 -> 0.15-0.6`. World cards: art at full brightness with a bottom gradient only. Game rows: 96x54 thumbnail on the left. Add 150 ms scale+fade screen transitions and a slow pulse on PLAY (reuse the `pulse` keyframes at `styles.css:179`, today only used in `online.ts:364`). | M | None |
| A15 | Squash and stretch + status feedback on 3D heroes | `player.ts:413-417, 659-673` | Land: `scale.y = 1 - 0.18*landSquash`, `x/z = 1 + 0.10*landSquash`; jump apex stretch 1.08; hit: emissive flash to white for 80 ms then red tint; freeze: blue tint; invulnerable: 8 Hz blink. | S-M | None |
| A16 | Shadow quality/cost | `world.ts:145-153` | `shadow.bias = -0.0005`, `normalBias = 0.02`, `shadow.camera.near = 20`, `far = 220`; map 1024 on Medium, 2048 only on High+. | S | None |
| A17 | Dispose between matches | `engine.ts:110-112` | Traverse and dispose geometry/material/texture; cache background textures by URL. | M | Shared hero materials must be excluded. |
| A18 | Hero LOD (offline tool step) | `public/models/*.glb` | `gltf-transform simplify` to ~7k triangles + 512 px texture for matches; keep the 31k version for hero select. | M | Check skinning at elbows/knees. |
| A19 | Remove the dead GTAO pass | `postfx.ts:99-102` | Delete construction. | S | None |
| A20 | Small fixes | `sprint.ts:444-445`, `ambientlife.ts:263`, `world.ts:37-50` | Flip the mirrored "200 M" decal; solid flat-shaded tumbleweed instead of wireframe; 512 px halo alpha map. | S | None |

Camera shake is 0 by default by owner request (`camera.ts:13`); I left it alone. If the owner agrees, 0.25 with the
slider kept would give hits more weight.

### (B) Asset requests for Higgsfield

Shared style suffix to append to every prompt (call it STYLE):
`stylized 3D mobile party game art, chunky rounded shapes, bold clean silhouettes, saturated candy colours, soft even
lighting, subtle painted gradients, in the style of Supercell and Fall Guys, no text, no logos, no watermark`

Budget rule for everything below: WebP, quality ~80, sizes as stated. One floor + one or two props load per match,
so the extra download per match stays under ~400 KB.

**B1. Tiling floor textures, one per family (highest-impact asset).**
Target: `public/textures/floor-<family>.webp`, 1024x1024, seamless, ~150 KB each. Code tiles it
(`repeat = arenaSize / 16`) and keeps the existing centre emblem as a separate decal.
Common prefix: `seamless tileable texture, top-down orthographic view, flat even lighting, no shadows, no
perspective, no objects, edges wrap perfectly,`

| File | Prompt (prefix + this + STYLE) |
|---|---|
| `floor-frost.webp` | hand-painted glacier ice floor, pale cyan and deep blue, soft white frost cracks, a few skate scratches, glossy |
| `floor-inferno.webp` | dark basalt stone slabs with thin glowing orange lava seams between them, charcoal and ember orange |
| `floor-dune.webp` | warm sandstone paving tiles, honey yellow and terracotta, sand drifted in the joints |
| `floor-wildwood.webp` | mossy forest floor of rounded mossy stones and short bright grass, fresh greens, tiny clover |
| `floor-sky.webp` | polished white marble tiles with pale blue veins and thin gold inlay lines |
| `floor-mech.webp` | brushed steel deck plates with rivets and diamond tread, cool grey with thin cyan light strips |
| `floor-pirate.webp` | weathered ship deck planks running one direction, warm brown, iron nails, tar seams |
| `floor-classic.webp` | neon arcade dance floor, dark indigo glass tiles with glowing cyan and magenta grid lines |

**B2. Perimeter prop sprites (replace the cones and cylinders).** The arena camera is fixed, so flat camera-facing
cutouts cost 2 triangles each and match the painted backgrounds.
Target: `public/props/<family>-a.webp` and `-b.webp`, 512x768, transparent (generate on plain white, then
remove background). Prompt prefix: `single game prop, isolated on plain white background, viewed from a high
three-quarter angle about 35 degrees above, soft contact shadow only,`

| Files | Subjects |
|---|---|
| `frost-a/b` | cluster of tall blue ice crystals / snow-covered round pine tree |
| `inferno-a/b` | jagged black lava rock spire with glowing cracks / stone brazier with fire |
| `dune-a/b` | chunky cartoon palm tree / broken sandstone pillar with a gold cap |
| `wildwood-a/b` | fat round-canopy cartoon tree / giant red mushroom |
| `sky-a/b` | small floating grassy rock island / puffy cloud with a marble column |
| `mech-a/b` | factory pylon with a glowing cyan lamp / big brass cog on a stand |
| `pirate-a/b` | ship mast with a furled striped sail and lantern / stack of barrels and a treasure chest |
| `classic-a/b` | neon light tower / giant arcade speaker stack |

**B3. Gameplay object models (3D, small).** Use image -> 3D, then decimate.
Target: `public/models/props/<name>.glb`, at most 1,500 triangles, one 512 px colour texture, meshopt + WebP like
the hero GLBs, under 120 KB each. Prompt prefix: `single object, centred, plain white background, three-quarter view,`
Objects, in priority order: `crate` (wooden crate with metal corners), `bomb` (round black cartoon bomb, lit fuse),
`coin` (thick gold doubloon with a skull stamp), `gem` (big faceted gem, one colour, tintable), `mysterybox`
(glowing question-mark box), `boulder` (rounded cartoon boulder, cracks), `log` (fat tree log with bark and rings),
`barrel` (wooden barrel, iron hoops), `chair` (simple wooden chair, painted red seat), `snowball` (lumpy snowball),
`cannonball`, `watermelon` (already decent procedurally; lowest priority).

**B4. Logo.** `public/ui/logo.webp`, 1200x600, transparent.
Prompt: `game logo, the words "BASH ARENA" in huge chunky 3D cartoon letters, yellow to orange gradient face, thick
dark navy outline and drop shadow, cyan lightning bolt cracking through the letters, slightly tilted, isolated on
plain white background` + STYLE (drop "no text" for this one). Check the spelling; regenerate until exact.

**B5. Title key art.** `public/ui/title-portrait.webp` 1080x1920 and `public/ui/title-wide.webp` 1920x1080 (the
wide one doubles as the idle screen for the planned TV/spectator mode). Use `public/chars/hd/*.webp` as character
references.
Prompt: `dynamic key art for a party brawler: a green lizard with a red mohawk and goggles, a purple wolf in a
purple jacket, a blue-haired fox mage, a blond boy inventor with a backpack, a big bear in a blue number 7 jersey,
a grey rabbit pilot, a black and pink punk bird, a bulldog in spiked armour, all leaping toward the camera in a
chaotic mid-air brawl above a glowing arena, confetti, motion streaks, bright sky, lower third kept clear for
buttons` + STYLE.

**B6. App icon.** `public/icons/icon-512.png` (then downscale to 192; also a maskable version with 20% padding).
Prompt: `mobile game app icon, close-up face of a grinning green cartoon lizard with a red mohawk and goggles,
fist raised, bright yellow sunburst background, thick dark outline, no T-pose, no text, rounded square
composition` + STYLE.

**B7. Game-card thumbnails (33).** `public/thumbs/<gameId>.webp`, 640x360, ~25 KB each, lazy-loaded.
Template: `mini-game thumbnail, wide shot, <SCENE>, two or three chunky cartoon animal heroes in action, big
readable shapes, strong diagonal composition` + STYLE.

| gameId | SCENE |
|---|---|
| frost-1 | square ice hockey rink under an aurora, heroes guarding four walls, puck flying |
| frost-2 | round ice rink with breakable ice walls, heroes sliding and shoving |
| frost-3 | snowball fight on ice, giant snowball in mid-air |
| frost-4 | heroes climbing a snowy mountain slope dodging boulders |
| inferno-1 | hockey on black obsidian with a burning ember puck |
| inferno-2 | stone tiles sinking into bright lava, heroes jumping gaps |
| inferno-3 | heroes throwing cartoon bombs, big orange explosion |
| inferno-4 | heroes climbing an erupting volcano, fireballs |
| dune-1 | go-karts racing round a desert ring track, banana peel and rocket |
| dune-2 | musical chairs in the desert, heroes diving for wooden chairs |
| dune-3 | walled sand yard seen from above, guard with a stick chasing three escapers |
| dune-4 | dark maze at night, robbers with torch beams and a police hero |
| wild-1 | speedboats racing down a forest river toward a castle gate |
| wild-2 | giant logs rolling across a grove, heroes jumping |
| wild-3 | heroes in a circle passing a watermelon with a lit fuse |
| wild-4 | table-football pitch with heroes on rails, ball and cheering crowd |
| sky-1 | four heroes paddling one round raft down a river, crocodiles |
| sky-2 | dodgeball court above the clouds, ball mid-throw |
| sky-3 | heroes leaning into gale wind on a floating platform |
| sky-4 | two roller-coaster carts racing on rails in the sky, heroes pumping a lever |
| mech-1 | round metal platform with spinning gear arms knocking heroes off |
| mech-2 | heroes jumping red laser beams in a factory |
| mech-3 | heroes smashing small repair robots with mallets |
| mech-4 | conveyor belts dragging heroes toward crushers |
| pirate-1 | heroes hurling cannonballs on a ship deck |
| pirate-2 | ship deck breaking apart into the sea, heroes on the last planks |
| pirate-3 | gold coins raining on a ship deck, heroes grabbing them |
| pirate-4 | 200 m sprint on a red track in a packed stadium |
| classic-1 | glowing neon ring platform, heroes bumping each other off |
| classic-2 | colourful gems raining on a neon floor |
| classic-3 | floor tiles painted in four team colours |
| classic-4 | heroes throwing wooden crates in a neon arena |
| classic-5 | heroes with mallets smashing pop-up targets, one golden |

**B8. UI icon set (replace emoji).** `public/ui/icons/<name>.webp`, generate at 512x512, ship at 128x128,
transparent. Prompt prefix: `single game UI icon, thick dark navy outline, glossy, centred, plain white background,`
- Worlds (8): snowflake crystal, volcano, sun over dunes, round tree, cloud with island, cog, skull-and-crossbones
  flag, circus tent with neon.
- Actions (14): jump arrow, dash wind, fist punch, ball throw, catching glove, dodge roll, running shoe, gift box,
  speed flag, torch, chair, watermelon, football boot smash, goal net.
- Meta (7): gold / silver / bronze medal, trophy, lightning bolt, heart, stopwatch.

**B9. Chase-camera panoramas (for games that currently have a flat colour sky).** The camera turns in these games,
so they need a wrap-around image, not a portrait backdrop.
Target: `public/maps/pano-forest.webp` (River Rush, Croc Raft), `pano-clouds.webp` (Roller Rush), `pano-stadium.webp`
(Olympic Sprint), 2048x1024, sky and far horizon only, horizon on the centre line, left and right edges matching.
Prompt: `360 degree equirectangular panorama, <bright forest valley with distant mountains / endless sea of clouds
at golden hour with far floating islands / evening stadium sky with floodlight glow>, horizon exactly in the middle,
seamless left-right wrap, nothing in the foreground` + STYLE.

**B10. VFX sprites.** `public/fx/<name>.webp`, 256x256, transparent: `pow` (comic impact starburst, yellow and
white), `smoke` (soft round dust puff), `splash` (water splash crown), `confetti` (4 paper shapes on one sheet).
Soft dots, rings and stars are drawn in code (A10); only these four need art.

**B11. Phase 2, only after section A ships: hero redesign.** New GLBs at `public/models/<key>.glb`.
Brief per hero: same identity and colour as today, but 3 heads tall, oversized head and hands, mid-to-bright
saturated outfit (no black leather: Vex becomes violet with a lilac jacket, Rolo teal, Pix hot pink and white),
at most 8k triangles, 1024 px texture, A-pose, and the **same 24 bone names** (Hips, Spine, Spine01, Spine02, neck,
Head, Left/Right UpLeg, Leg, Foot, ToeBase, Shoulder, Arm, ForeArm, Hand) so `charanim.ts` keeps working.
Prompt template: `full body character turnaround sheet, front and back, A-pose, <hero description>, chibi
proportions three heads tall, huge expressive head, chunky hands and feet, bright saturated outfit` + STYLE.
Effort L, risk medium (rigging). A3 + A6 give most of the benefit first.

### (C) Things to avoid (they would hurt phone FPS or the look)

- Ambient occlusion passes (GTAO/SSAO), depth of field, motion blur, SSR, film grain.
- `OutlinePass` or inverted-hull outlines on the current 31k-triangle heroes (doubles or triples skinned work).
  Use the fresnel rim (A3) instead; hull outlines only after the LOD in A18.
- More shadow-casting lights, or any per-player dynamic point light. One directional shadow, blob shadows for the rest.
- Real-time water reflection/refraction, planar mirrors on ice. Use a scrolling texture and the env map.
- Full-resolution bloom on Low/Medium; bloom threshold under 0.9 once heroes are bright.
- Textures above 1024 px for anything in a match; PNG where WebP works; video backgrounds.
- High-poly generated props. Anything from image-to-3D must be decimated (B3 budget) before it enters `public/`.
- Large transparent particle quads stacked on screen (overdraw). Keep particles small and under ~150 live.
- A skinned or animated 3D crowd. The capsule crowd in Foot Brawl and Sprint is the right idea; instance it.
- Adding assets without disposal (A17): repeated matches will crash Safari tabs on older iPhones.

---

## 4. Per-game verdict (as captured today, High quality, portrait)

| Game | Shot | Verdict | Main reason |
|---|---|---|---|
| frost-1 Ice Hockey Brawl | `frost-1-2.png` | needs work | 50% fog haze over the rink, 40 px dark heroes. Fixed look: `fixC-frost-1.png` |
| frost-2 Slip & Slide | `frost-2-1.png` | needs work | best arena shape; dark heroes, foreground cone. Fixed look: `fixA-frost-2.png` |
| frost-3 Snowball Smash | `frost-3-2.png` | needs work | washed floor, square snow, cone blocks the bottom third |
| frost-4 Avalanche Run | `frost-4-2.png` | needs work | closest camera so heroes read; floor texture smeared 5:1, grey boulders |
| inferno-2 Floor Is Lava | `inferno-2-2.png` | needs work | strong identity, but heroes are black on red (luma 18) |
| dune-1 Race Kart | `dune-1-2.png` | needs work | 30 px karts, half the screen is empty sand, melted halo blobs |
| dune-2 Musical Chairs | `dune-2-2.png` | needs work | wireframe tumbleweed, overlapping banners, tiny heroes |
| dune-3 The Great Escape | `dune-3-2.png` | ugly | top-down view turns heroes into dark smudges; hex-prism rocks |
| dune-4 Night Heist | `dune-4-3.png` | ugly (unreadable) | screen is black in capture; verify on a device |
| wild-1 River Rush | `wild-1-2.png` | needs work | good camera and scale; white cube pickups, flat water, HUD overlap |
| wild-2 Rolling Logs | `wild-2-2.png` | needs work | foreground cone tree, haze, dark heroes |
| wild-3 Watermelon Bomb | `wild-3-2.png` | needs work | same as wild-2; the melons themselves look good |
| wild-4 Foot Brawl | `wild-4-2.png` | looks good | bright pitch, readable layout, charming crowd; heroes still dark, void around |
| sky-1 Croc River Raft | `sky-1-2.png` | needs work | heroes pure black from behind, dark untextured block, HUD overlap |
| sky-2 Dodge Brawl | `sky-2-2.png` | ugly | washed pastel court, top-down smudges, square "stars" everywhere |
| sky-4 Roller Rush Duo | `sky-4-2.png` | ugly | empty world (flat sea + gradient), black heroes, HUD overlap |
| mech-1 Gear Bash | `mech-1-2.png` | needs work | black heroes on dark floor, bottom 30% black. Fixed look: `fixC-mech-1.png` |
| mech-3 Robot Rumble | `mech-3-2.png` | needs work | cube robots, same darkness |
| pirate-2 Sinking Ship | `pirate-2-2.png` | needs work | grey tiles instead of a ship deck, white pyramid "sails" |
| pirate-3 Treasure Scramble | `pirate-3-2.png` | needs work | dull coins, black heroes. Fixed look: `fixC-pirate-3.png` |
| pirate-4 Olympic Sprint | `pirate-4-3.png` | looks good | saturated track, crowd, chase cam; mirrored decal, crowded HUD |
| classic-3 Paint Panic | `classic-3-2.png` | needs work | colour blocks read well; heroes invisible on them |
| classic-4 Crate Brawl | `classic-4-2.png` | needs work | flat brown boxes, dark heroes. Fixed look: `fixC-classic-4.png` |

Menus (`menu-1..8`): needs work. Clean and consistent, but dark, emoji-driven and without any brand art.

---

## 5. Summary

Top 8 proposals, in order:
1. **Fix lighting units and direction** (A1) with **sRGB floor textures** (A2). Light values in `world.ts:144-145`
   are ~3x too low for three r160 and the sun is behind the arena; floors only look bright because of a
   colour-space bug.
2. **Hero material pass** (A3): more self-light, lifted dark textures, player-colour rim, plus the missing hit /
   freeze / invulnerability feedback on 3D heroes (F9, A15).
3. **Bigger, big-headed heroes** (A6): visual scale 2.15 -> 2.7 and head x1.25, hitbox untouched.
4. **Fog and grade cleanup** (A4, A5): fog relative to camera (hockey is 50% fog today), grain off, vignette
   0.6 -> 0.2, MSAA on (A7).
5. **Remove camera-side props, add an arena skirt, new particle kit** (A11, A10).
6. **HUD and menu pass** (A13, A14) using a **logo, key art, icon set and 33 game thumbnails** (B4-B8).
7. **Tiling floors and prop sprites per family** (B1, B2), then small prop models (B3).
8. **Phone safety**: real quality tiers with auto-detect, hero LOD from 31k to ~7k triangles, dispose between
   matches (A8, A17, A18).

Items 1-4 were prototyped by patching the running bundle; see
`/tmp/claude-0/s/691903547355/scratchpad/agent3/before-after.png`. Sky and Dune families overexpose with one global
multiplier and need per-family values.

What Agent 3 should own in the upgrade rounds: `src/game/world.ts`, `textures.ts`, `char3d.ts`, the visual half of
`player.ts` (materials, scale, squash, status tint), `src/core/postfx.ts`, quality tiers in `engine.ts`, the
particle/VFX kit, `src/ui/styles.css` plus the HUD/menu markup, and writing/integrating the Higgsfield asset batch
(B1-B10) including decimation and WebP conversion. A re-capture of all 23 games after each step should be the
acceptance test.
