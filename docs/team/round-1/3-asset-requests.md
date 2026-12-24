# Agent 3 — Higgsfield asset requests (round 1)

Round 1 was code-only (lighting, hero material, fog, grade, particles). The remaining "amateur" tells are things code
cannot fix: every floor is one stretched 512 px canvas, the arena props are cones and cylinders, the menus have no
brand art. This is the list to generate, in the order it pays off. Nothing here is in the repo yet and no code expects
it yet; round 2 wires each file in behind a loader with a fallback to today's look, so a missing file never breaks a match.

## How to read this

- **Path** is the final location under `public/`. **Gen size** is what to ask Higgsfield for; **Ship size** is what goes
  in the repo after resize and WebP conversion (`cwebp -q 80`, or `-q 85 -alpha_q 90` when transparent).
- **Transparent** assets: generate on a plain white background, then run background removal. Check the cut-out on
  both a dark and a light backdrop before committing (white fringes show badly on the neon and lava arenas).
- **Budget**: a match loads one floor and two prop sprites, so the extra download per match stays under about 300 KB.
  Menus load the logo and key art once (about 350 KB together).
- Append the **STYLE** suffix to every prompt unless the row says otherwise.

**STYLE** = `stylized 3D mobile party game art, chunky rounded shapes, bold clean silhouettes, saturated candy
colours, soft even lighting, subtle painted gradients, in the style of Supercell and Fall Guys, no text, no logos, no
watermark`

Acceptance check for every image: readable at 390 px wide, no text or signature, no photo-realistic detail, palette
matches the family backdrop already in `public/maps/<family>-bg.webp`.

---

## Batch 1 — biggest visual gain (generate first)

### 1.1 Tiling floor textures, one per family (8 images)

The floor is 30 to 45% of every arena screenshot. Round 1 fixed its colour space and lighting; it is still a flat,
stretched canvas. Code will tile these (`repeat = arena size / 16 units`) and keep the existing centre emblem as a
decal on top.

- Path: `public/textures/floor-<family>.webp`
- Gen size: 1024 x 1024, seamless. Ship size: 1024 x 1024, about 120 to 160 KB each.
- Must tile: check by placing the image 2 x 2 in any editor; reject if a seam or a repeating "hero" detail is visible.
- Brightness target: mid-toned (average around 45 to 55% grey). Pale floors are what forced the Sky and Dune light
  rigs down in round 1, so do not accept a near-white marble or sand.
- Prompt prefix for all eight: `seamless tileable texture, top-down orthographic view, flat even lighting, no
  shadows, no perspective, no objects, edges wrap perfectly,`

| File | Prompt (prefix + this + STYLE) |
|---|---|
| `floor-frost.webp` | hand-painted glacier ice floor, medium cyan and deep blue, soft white frost cracks, a few skate scratches, glossy |
| `floor-inferno.webp` | dark basalt stone slabs with thin glowing orange lava seams between them, charcoal and ember orange |
| `floor-dune.webp` | warm sandstone paving tiles, honey yellow and terracotta, sand drifted in the joints, mid-toned not pale |
| `floor-wildwood.webp` | forest floor of rounded mossy stones and short bright grass, fresh saturated greens, tiny clover |
| `floor-sky.webp` | polished marble tiles in soft sky blue with white veins and thin gold inlay lines, mid-toned not white |
| `floor-mech.webp` | brushed steel deck plates with rivets and diamond tread, cool grey with thin cyan light strips |
| `floor-pirate.webp` | weathered ship deck planks running one direction, warm brown, iron nails, tar seams |
| `floor-classic.webp` | neon arcade dance floor, dark indigo glass tiles with glowing cyan and magenta grid lines |

### 1.2 Perimeter prop sprites, two per family (16 images)

Replaces the cones, cylinders and boxes around every arena (`buildProps` in `src/game/world.ts`). The arena camera
never turns, so a flat camera-facing cut-out costs two triangles and matches the painted backdrops.

- Path: `public/props/<family>-a.webp` and `public/props/<family>-b.webp`
- Gen size: 768 x 1152 on plain white, then remove background. Ship size: 512 x 768 transparent, about 40 to 70 KB each.
- The object must fill the frame top to bottom, stand on the bottom edge, and be lit from the upper left
  (the round-1 key light comes from the camera's upper left).
- Prompt prefix: `single game prop, isolated on plain white background, viewed from a high three-quarter angle about
  35 degrees above, soft contact shadow only,`

| Files | `-a` subject | `-b` subject |
|---|---|---|
| `frost-a/b` | cluster of tall blue ice crystals | snow-covered round pine tree |
| `inferno-a/b` | jagged black lava rock spire with glowing orange cracks | stone brazier with a big cartoon flame |
| `dune-a/b` | chunky cartoon palm tree | broken sandstone pillar with a gold cap |
| `wildwood-a/b` | fat round-canopy cartoon tree | giant red mushroom with white spots |
| `sky-a/b` | small floating grassy rock island | puffy cloud with a short marble column on it |
| `mech-a/b` | factory pylon with a glowing cyan lamp | big brass cog on a steel stand |
| `pirate-a/b` | ship mast with a furled striped sail and a lantern | stack of barrels with a treasure chest |
| `classic-a/b` | neon light tower, cyan and magenta tubes | giant arcade speaker stack |

### 1.3 Logo (1 image)

- Path: `public/ui/logo.webp`. Gen size: 1600 x 800 on plain white, then remove background. Ship size: 1200 x 600
  transparent, under 120 KB.
- Prompt (STYLE without "no text"): `game logo, the words "BASH ARENA" in huge chunky 3D cartoon letters, yellow to
  orange gradient face, thick dark navy outline and drop shadow, a cyan lightning bolt cracking through the letters,
  slightly tilted, isolated on plain white background`
- Check the spelling letter by letter. Regenerate until it reads exactly BASH ARENA with no extra glyphs.

### 1.4 Title key art (2 images)

- Paths: `public/ui/title-portrait.webp` (gen 1080 x 1920, ship 1080 x 1920, under 220 KB) and
  `public/ui/title-wide.webp` (gen 1920 x 1080, ship 1920 x 1080, under 220 KB). The wide one doubles as the idle
  screen for the big-screen spectator mode.
- Use `public/chars/hd/*.webp` as character references so the eight heroes match the in-game models.
- Prompt: `dynamic key art for a party brawler: a green lizard with a red mohawk and goggles, a purple wolf in a
  purple jacket, a blue-haired fox mage, a blond boy inventor with a backpack, a big bear in a blue number 7 jersey,
  a grey rabbit pilot, a black and pink punk bird, a bulldog in spiked armour, all leaping toward the camera in a
  chaotic mid-air brawl above a glowing arena, confetti, motion streaks, bright sky, lower third kept clear for
  buttons` + STYLE
- Portrait version: keep the top 15% and the bottom 35% calm (logo above, buttons below).

### 1.5 App icon (1 image, 3 exports)

- Paths: `public/icons/icon-512.png`, `public/icons/icon-192.png` (downscale), and
  `public/icons/icon-maskable-512.png` (same art scaled to 80% on a filled background, for Android masks).
- Gen size: 1024 x 1024. PNG, not WebP (PWA manifests and iOS want PNG). Under 150 KB at 512.
- Prompt: `mobile game app icon, close-up face of a grinning green cartoon lizard with a red mohawk and goggles,
  one fist raised, bright yellow sunburst background, thick dark outline, rounded square composition, no T-pose`
  + STYLE

---

## Batch 2 — menus and readability

### 2.1 Game-card thumbnails (33 images)

- Path: `public/thumbs/<gameId>.webp`. Gen size: 1280 x 720. Ship size: 640 x 360, about 25 KB each (about 800 KB
  for the set, lazy-loaded per world).
- Template: `mini-game thumbnail, wide shot, <SCENE>, two or three chunky cartoon animal heroes in action, big
  readable shapes, strong diagonal composition` + STYLE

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

### 2.2 UI icon set, replaces emoji (29 images)

Emoji render differently on Apple, Samsung and Windows, so the game has no consistent icons today.

- Path: `public/ui/icons/<name>.webp`. Gen size: 512 x 512 on plain white, then remove background.
  Ship size: 128 x 128 transparent, about 6 KB each.
- Prompt prefix: `single game UI icon, thick dark navy outline, glossy, centred, plain white background,`
- Worlds (8): `world-frost` snowflake crystal, `world-inferno` volcano, `world-dune` sun over dunes, `world-wildwood`
  round tree, `world-sky` cloud with a small island, `world-mech` cog, `world-pirate` skull-and-crossbones flag,
  `world-classic` circus tent with neon trim.
- Actions (14): `act-jump` up arrow with a spring, `act-dash` wind swoosh, `act-punch` fist, `act-throw` ball with
  motion lines, `act-catch` open glove, `act-dodge` rolling figure, `act-run` running shoe, `act-item` gift box,
  `act-speed` chequered flag, `act-torch` flashlight, `act-sit` chair, `act-pass` watermelon, `act-smash` football
  boot, `act-widen` goal net.
- Meta (7): `medal-gold`, `medal-silver`, `medal-bronze`, `trophy`, `bolt` lightning bolt, `heart`, `stopwatch`.

### 2.3 VFX sprites (4 images)

Round 1 draws sparks, glints and shock rings in code. Only these four need art.

- Path: `public/fx/<name>.webp`. Gen size: 512 x 512 on plain white, then remove background. Ship size: 256 x 256
  transparent, about 15 KB each.

| File | Prompt (+ STYLE) |
|---|---|
| `pow.webp` | comic-book impact starburst, yellow centre with white spikes and an orange rim, isolated on plain white background |
| `smoke.webp` | single soft round cartoon dust puff, light grey, isolated on plain white background |
| `splash.webp` | cartoon water splash crown seen from a high angle, bright cyan and white, isolated on plain white background |
| `confetti.webp` | sprite sheet of four paper confetti shapes in a 2 x 2 grid (rectangle, curl, star, circle), flat bright colours, isolated on plain white background |

---

## Batch 3 — after batches 1 and 2 are in

### 3.1 Chase-camera panoramas (3 images)

River Rush, Croc River Raft, Roller Rush and Olympic Sprint turn the camera, so they cannot use the portrait
backdrops and show a flat colour sky today.

- Paths: `public/maps/pano-forest.webp` (River Rush, Croc Raft), `public/maps/pano-clouds.webp` (Roller Rush),
  `public/maps/pano-stadium.webp` (Olympic Sprint).
- Gen size: 2048 x 1024, equirectangular. Ship size: 2048 x 1024, under 250 KB each.
- Prompt: `360 degree equirectangular panorama, <SUBJECT>, horizon exactly on the middle line, seamless left-right
  wrap, sky and far scenery only, nothing in the foreground` + STYLE
- SUBJECT: `bright forest valley with distant blue mountains` / `endless sea of clouds at golden hour with far
  floating islands` / `evening stadium sky with floodlight glow and distant city lights`
- Reject if the left and right edges do not match or the horizon bends.

### 3.2 Gameplay object models (12 small GLBs)

Replaces the cubes, spheres and dodecahedra used for pickups and projectiles. Generate an image, convert image to 3D,
then decimate. These are the only 3D requests; do not commit the raw output.

- Path: `public/models/props/<name>.glb`
- Budget per file: at most 1,500 triangles, one 512 px colour texture, meshopt + WebP compression like the hero GLBs,
  under 120 KB.
- Prompt prefix: `single object, centred, plain white background, three-quarter view,` + STYLE
- In priority order: `crate` (wooden crate with metal corners), `bomb` (round black cartoon bomb with a lit fuse),
  `coin` (thick gold doubloon with a skull stamp), `gem` (big faceted gem, plain white so code can tint it),
  `mysterybox` (glowing question-mark box), `boulder` (rounded cartoon boulder with cracks), `log` (fat tree log with
  bark and end rings), `barrel` (wooden barrel with iron hoops), `chair` (simple wooden chair with a red seat),
  `snowball` (lumpy snowball), `cannonball` (iron ball with a highlight), `robot` (small boxy repair robot, one eye).

### 3.3 Hero redesign (8 GLBs, largest item)

Round 1 made the current heroes readable with a shader (albedo lift, self-light, player-colour rim), but their
textures are still black leather and dark denim and they are 6 to 7 heads tall, so the face is about 8 px on a phone.

- Path: `public/models/<key>.glb` for `zip, rax, luna, ollie, slam, rolo, pix, brutus`.
- Brief: same identity and player colour as today, 3 heads tall, oversized head and hands, mid-to-bright saturated
  outfit (no black: Vex in violet with a lilac jacket, Rolo in teal, Pix in hot pink and white).
- Budget: at most 8,000 triangles (today about 31,000), one 1024 px texture, A-pose.
- Hard requirement: the same 24 bone names as today (Hips, Spine, Spine01, Spine02, neck, Head, and Left/Right
  UpLeg, Leg, Foot, ToeBase, Shoulder, Arm, ForeArm, Hand), or `src/game/charanim.ts` stops animating them.
- Prompt template: `full body character turnaround sheet, front and back, A-pose, <hero description>, chibi
  proportions three heads tall, huge expressive head, chunky hands and feet, bright saturated outfit` + STYLE
- Do this last. It needs rigging checks at the elbows and knees and a re-tune of the hero shader values.

---

## Count and order

| Batch | Images | 3D | Shipped size (approx.) |
|---|---|---|---|
| 1 | 28 (8 floors, 16 props, logo, 2 key art, icon) | 0 | 2.9 MB in repo, about 300 KB per match |
| 2 | 66 (33 thumbnails, 29 icons, 4 VFX) | 0 | 1.1 MB |
| 3 | 3 panoramas | 20 GLBs | 0.75 MB + GLBs |

If only one thing can be generated this week, make it **1.1 (floors)**; second is **1.2 (props)**.
