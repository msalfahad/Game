import * as THREE from 'three';
import type { FamilyDef, GameDef } from '../data/maps';
import type { SurfaceKind } from '../data/surfaces';
import { auroraSky, gradientSky, styledFloor } from './textures';
import { makeAmbientLife } from './ambientlife';
import { setHeroLook } from './char3d';

// Builds the themed arena for a game: sky, fog, lights, ground, floor (square
// or circle), neon trim, per-family decorative props, and ambient particles.

export interface World {
  floorMesh: THREE.Mesh;
  ringMesh: THREE.Mesh | null; // circle arenas expose their trim ring (pushout shrinks it)
  halfSize: number;
  surfaceAt: (x: number, z: number) => SurfaceKind;
  tick: (dt: number) => void;
}

// --- art direction per world ---------------------------------------------------
// three r160 lights are physical: a matte surface shows albedo * E / PI. The old
// rig (ambient 0.75 + sun 0.9, sun behind the arena) therefore lit everything at
// about half its albedo and left the camera-facing side of every hero in
// ambient only. The rig is now: a sky/ground hemisphere fill, a key light on the
// CAMERA side (it also casts the shadows, which now fall away from the viewer)
// and a back light in the family trim colour.
// One set of numbers does not fit every world: pale floors (sky marble, dune
// sand, ice) clip long before a dark neon or lava floor is readable, so every
// family — and the few mechanics that bring their own lights — gets its own row.
interface Look {
  hemi: number; // hemisphere fill intensity
  sun: number; // key light intensity
  rim: number; // back light intensity (trim colour)
  floor: number; // arena floor albedo tint (hex): pale floors are pulled down and toward their hue
  ground: number; // surrounding ground albedo multiplier (kept under the floor so the board stands out)
  // Fog start / end in arena half-sizes BEYOND the point the camera looks at, so
  // the board itself is always clear whatever the zoom or the portrait pull-back.
  fogNear: number;
  fogFar: number;
  heroScale: number; // visual hero height in hitbox radii (the hitbox never changes)
  heroSelf: number; // hero self-light (fraction of albedo)
  heroRim: number; // player-colour rim strength
}
const LOOK_BASE: Look = { hemi: 1.6, sun: 1.9, rim: 0.8, floor: 0xffffff, ground: 0.7, fogNear: 1.2, fogFar: 6, heroScale: 2.7, heroSelf: 0.3, heroRim: 0.6 };
const FAMILY_LOOK: Record<string, Partial<Look>> = {
  frost: { hemi: 1.35, sun: 1.6, floor: 0xc4d6ea },
  inferno: { hemi: 1.9, sun: 2.2 },
  dune: { hemi: 1.15, sun: 1.4, floor: 0xe8e0d2 },
  wildwood: { hemi: 1.5, sun: 1.8, floor: 0xb4c4ac },
  sky: { hemi: 1.1, sun: 1.3, floor: 0x8ea2c6 },
  mech: { hemi: 1.9, sun: 2.2 },
  pirate: { hemi: 1.5, sun: 1.8 },
  classic: { hemi: 1.9, sun: 2.2 },
};
const MECHANIC_LOOK: Partial<Record<GameDef['mechanic'], Partial<Look>>> = {
  // Night Heist: darkness IS the game (torches reveal, rivals hide), so the
  // rig stays at its old moonlight level and heroes get no self-light or rim
  // that would give them away. Only the fog moves: it used to start in front of
  // the top-down camera and swallowed the whole maze on portrait phones.
  maze: { hemi: 0.18, sun: 0.2, rim: 0, fogNear: 0.5, fogFar: 4, heroScale: 2.15, heroSelf: 0.04, heroRim: 0 },
  // Floor Is Lava adds its own warm fill + lava glow: keep the tiles where they
  // were (they blow out easily) and let the hero material do the lifting.
  lavafloor: { hemi: 0.8, sun: 1.0, rim: 0.4, fogNear: 0.5, fogFar: 6, heroSelf: 0.42 },
  // These build their own stadium + fill lights on top of the world rig.
  foosball: { hemi: 0.9, sun: 0.9, rim: 0.4 },
  sprint: { hemi: 1.0, sun: 1.0, rim: 0.4 },
  // The kart track and the chase-camera courses are built from their own
  // materials (emissive lifts, glossy water) tuned against the old rig: keep
  // their light level and skip the back light, which glares off the water.
  // Their heroes are seated, so they stay sized to the vehicle.
  kart: { hemi: 0.85, sun: 1.0, rim: 0, heroScale: 2.15 },
  boat: { hemi: 1.15, sun: 1.1, rim: 0, heroScale: 2.15, heroSelf: 0.36 },
  raft: { hemi: 1.15, sun: 1.1, rim: 0, heroScale: 2.15, heroSelf: 0.36 },
  coaster: { hemi: 1.15, sun: 1.1, rim: 0, heroScale: 2.15, heroSelf: 0.36 },
};

// Radial alpha for the ground: opaque around the arena, fading to transparent
// toward the rim so the plane blends into the scenic background.
function groundFade(halfSize: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const R = 128;
  const inner = Math.min(0.4, (halfSize * 2.4) / 250) * R; // solid out to here
  const outer = Math.min(0.98, (halfSize * 5.5) / 250) * R; // gone by here
  const grd = g.createRadialGradient(128, 128, inner, 128, 128, outer);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

// Once a scenic backdrop image is behind the arena, the ground only needs to
// be a soft halo around the board so the picture shows through everywhere else.
function groundHalo(radius: number, innerK: number, outerK: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const R = 128;
  const inner = Math.min(0.45, (radius * innerK) / 250) * R;
  const outer = Math.min(0.98, (radius * outerK) / 250) * R;
  const grd = g.createRadialGradient(128, 128, inner, 128, 128, outer);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

// scene.background textures are stretched to the viewport by three.js, which
// distorts art whose shape differs from the screen. Fit it "cover"-style
// instead (crop, never squash), aimed at the sky and distant scenery (the darker band behind the board,
// so the arena keeps contrast) rather than the bright foreground.
let refitBackground: (() => void) | null = null;
addEventListener('resize', () => refitBackground?.());

// Games that ship their own background picture, public/maps/<gameId>-bg.webp.
// Add the id here when you add the file (every family has <family>-bg.webp).
const GAME_BG = new Set(['frost-4', 'inferno-4', 'dune-4']);
// Bumped per world so a picture that finishes loading after its match was quit
// is not painted behind the next match (the scene is shared).
let bgGen = 0;
function coverFit(tex: THREE.Texture) {
  const img = tex.image as { width: number; height: number };
  const imgAspect = img.width / img.height;
  refitBackground = () => {
    const viewAspect = innerWidth / Math.max(1, innerHeight);
    tex.repeat.set(1, 1);
    tex.offset.set(0, 0);
    if (viewAspect > imgAspect) {
      const ry = imgAspect / viewAspect;
      tex.repeat.y = ry;
      tex.offset.y = Math.max(0, Math.min(1 - ry, 0.64 - ry / 2));
    } else {
      const rx = viewAspect / imgAspect;
      tex.repeat.x = rx;
      tex.offset.x = (1 - rx) / 2;
    }
  };
  refitBackground();
}

export function buildWorld(
  scene: THREE.Scene,
  family: FamilyDef,
  game: GameDef,
  halfSize: number,
  rect?: { w: number; l: number }, // rectangular arenas (the climb corridor)
): World {
  const t = family.theme;
  const style = family.style;
  // Night maze (Night Heist): a dark, moonlit theme where the map and the
  // background match — torch-lit robbers vs a cop who sees in the dark.
  const night = game.mechanic === 'maze';
  // Capture/measurement hook (headless art checks only — off unless a test
  // sets the flag before boot): exposes the scene, live camera and riders, and
  // lets a test override the look numbers without a rebuild.
  const dbg = globalThis as any;
  const gfx: any = dbg.__GFX_DEBUG ? (dbg.__gfx = { scene, cam: null, renderer: null, players: [] }) : null;
  const look: Look = { ...LOOK_BASE, ...FAMILY_LOOK[family.id], ...MECHANIC_LOOK[game.mechanic], ...(gfx ? dbg.__GFX_LOOK : null) };
  setHeroLook({ scale: look.heroScale, self: look.heroSelf, rim: look.heroRim });

  // The family's generated arena key art fills the whole background behind the
  // 3D arena (the immersive "sky behind the rink" look). Flat theme colour is
  // the fallback until the image loads, or if a family has no art.
  scene.background = new THREE.Color(night ? 0x070b18 : t.skyBot);
  const loader = new THREE.TextureLoader();
  const applyBg = (tex: THREE.Texture) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    scene.background = tex;
    coverFit(tex);
    // Brighten the dark card art so the scenery reads clearly through the tone
    // curve (less than before: the grade no longer crushes or vignettes it).
    scene.backgroundIntensity = 2.2;
    // Let the picture show through: shrink the ground to a soft halo.
    const gm = groundRef?.material as THREE.MeshStandardMaterial | undefined;
    if (gm) { gm.alphaMap?.dispose(); gm.alphaMap = haloFor(); gm.needsUpdate = true; }
  };
  let groundRef: THREE.Mesh | null = null;
  // Halo size depends on the camera: top-down boards fill the view, so the
  // ground must vanish right at their edge for the picture to show in the
  // margins; the climb corridor is narrow, so size by its width, not length.
  const topDown = game.mechanic === 'chase' || game.mechanic === 'maze' || game.mechanic === 'dodgeball';
  const haloFor = () => topDown ? groundHalo(halfSize, 1.03, 1.3)
    : rect ? groundHalo(rect.w, 1.1, 2.2)
    : groundHalo(halfSize, 1.2, 2.5);
  // The croc raft lives in the sky family but wants a clean forest-river look —
  // keep a flat sky-blue behind it instead of the bright cloud keyart (which
  // blows out the scene).
  const flatSky = game.mechanic === 'raft' || game.mechanic === 'coaster' || game.mechanic === 'sprint' || game.mechanic === 'foosball';
  if (flatSky) scene.background = new THREE.Color(
    game.mechanic === 'sprint' ? 0x8fc4ec : game.mechanic === 'foosball' ? 0x1a1c24 : 0x6fb0e6,
  );
  refitBackground = null;
  // Background art, most specific first: this game's own picture
  // (maps/<gameId>-bg.webp), then a portrait phone-composed family one
  // (maps/<family>-bg.webp), then the landscape card art. The night maze only
  // accepts its own picture and otherwise keeps the flat dark sky so map +
  // background read as one continuous night.
  // Only games listed in GAME_BG have their own picture; asking for the others
  // was a guaranteed 404 (console error + a wasted round trip) on every match.
  const ownBg = GAME_BG.has(game.id) ? [`maps/${game.id}-bg.webp`] : [];
  const bgCandidates = flatSky ? [] : night
    ? ownBg
    : [...ownBg, `maps/${family.id}-bg.webp`, `maps/${family.id}.webp`];
  const gen = ++bgGen;
  const tryBg = (i: number) => {
    if (i >= bgCandidates.length || gen !== bgGen) return;
    loader.load(bgCandidates[i], (tex) => {
      if (gen !== bgGen) { tex.dispose(); return; } // a newer world owns the scene now
      applyBg(tex);
      // The portrait -bg pictures are already well exposed; only the darker
      // card art needs the full boost to survive the cinematic grade.
      if (bgCandidates[i].includes('-bg.')) scene.backgroundIntensity = game.mechanic === 'lavafloor' ? 1.0 : 1.35;
    }, undefined, () => tryBg(i + 1));
  };
  tryBg(0);
  // Fog blends the far ground and props into the backdrop. Its range follows
  // the camera every frame (distance along the view ray to the ground + a
  // margin in arena sizes): tied to the arena size alone it put the whole Ice
  // Hockey rink at 50% fog and Night Heist at 90-100% on portrait phones.
  // Never denser than the old fixed range; games that install their own fog
  // (river, coaster, sprint) are left alone.
  const lava = game.mechanic === 'lavafloor';
  const fogMin = night ? [0, 0] : lava ? [3.5, 9] : [3.0, 7.5];
  const fog = new THREE.Fog(new THREE.Color(night ? 0x070b18 : lava ? 0xff7a2e : t.fog).getHex(), halfSize * 3, halfSize * 7.5);
  scene.fog = fog;
  const viewDir = new THREE.Vector3();
  scene.onBeforeRender = (r, _s, cam) => {
    if (scene.fog === fog) {
      cam.getWorldDirection(viewDir);
      const d = viewDir.y < -0.15 ? Math.min(600, cam.position.y / -viewDir.y) : halfSize * 2.7;
      fog.near = Math.max(halfSize * fogMin[0], d + halfSize * look.fogNear);
      fog.far = Math.max(halfSize * fogMin[1], d + halfSize * look.fogFar);
    }
    if (gfx) { gfx.cam = cam; gfx.renderer = r; }
  };
  void auroraSky; void gradientSky; // retained for the single-file/legacy path

  const skyCol = new THREE.Color(night ? 0x2a3450 : t.light);
  // Bounce colour for the underside of the fill: the ground tint, lifted so
  // the shaded side of a hero stays readable.
  const bounceCol = night ? skyCol.clone() : new THREE.Color(t.ground).lerp(skyCol, 0.4);
  scene.add(new THREE.HemisphereLight(skyCol, bounceCol, look.hemi));
  const sun = new THREE.DirectionalLight(night ? 0x5a6a9a : t.light, look.sun);
  // Camera side, so it lights the faces the player sees. The chase-camera
  // games turn all the way round their course, so they keep the old high sun.
  const orbiting = game.mechanic === 'boat' || game.mechanic === 'raft' || game.mechanic === 'coaster' || game.mechanic === 'sprint';
  if (orbiting) sun.position.set(24, 95, -12);
  else sun.position.set(-28, 80, 50);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048); // crisper contact shadows for the 3D heroes
  sun.shadow.camera.left = -halfSize * 1.6;
  sun.shadow.camera.right = halfSize * 1.6;
  sun.shadow.camera.top = halfSize * 1.6;
  sun.shadow.camera.bottom = -halfSize * 1.6;
  sun.shadow.normalBias = 0.04; // the lower sun angle would otherwise band on the heroes
  scene.add(sun);
  if (look.rim > 0) {
    const rim = new THREE.DirectionalLight(t.trim, look.rim);
    rim.position.set(0, 40, -60);
    scene.add(rim);
  }

  // Surrounding ground plane, radially FADED to transparent at the rim so the
  // arena dissolves into the scenic background instead of sitting on a hard
  // flat disc — keeps map + backdrop reading as one image.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(500, 500),
    new THREE.MeshStandardMaterial({
      color: night ? 0x0a0e1e : new THREE.Color(t.ground).multiplyScalar(look.ground),
      roughness: 1,
      emissive: style === 'lava' ? 0x2a0c04 : 0x000000,
      alphaMap: groundFade(halfSize),
      transparent: true,
      depthWrite: false,
    }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -2;
  ground.renderOrder = -1;
  ground.receiveShadow = true;
  groundRef = ground;
  scene.add(ground);

  // Arena floor. Night maze uses a plain dark ground so the torch beams read.
  const ftex = styledFloor(style);
  const shiny = style === 'ice' || style === 'sky';
  const fmat = new THREE.MeshStandardMaterial({
    map: night ? null : ftex,
    color: night ? 0x2c3550 : look.floor,
    roughness: night ? 1 : shiny ? 0.6 : 0.85,
    metalness: shiny && !night ? 0.1 : 0.05,
    emissive: style === 'lava' ? 0x3a1008 : 0x000000,
    emissiveIntensity: style === 'lava' ? 0.6 : 0,
  });

  // Real tiling ice PBR maps are not generated yet; when they land in
  // public/textures/, wire them here with an async loader + onLoad swap
  // (assigning a TextureLoader result that 404s renders the floor black).

  let floorMesh: THREE.Mesh;
  let ringMesh: THREE.Mesh | null = null;
  const trimMat = new THREE.MeshBasicMaterial({ color: t.trim });
  if (game.shape === 'circle') {
    floorMesh = new THREE.Mesh(new THREE.CircleGeometry(halfSize, 64), fmat);
    ringMesh = new THREE.Mesh(new THREE.TorusGeometry(halfSize, 0.7, 8, 80), trimMat);
    ringMesh.rotation.x = -Math.PI / 2;
    ringMesh.position.y = 0.4;
    scene.add(ringMesh);
  } else if (game.mechanic === 'boat' || game.mechanic === 'raft') {
    // Boat race / croc raft: a big forest floor covering the whole winding
    // river course (the module lays the river + banks on top). No perimeter
    // trim bars — the course isn't a bounded arena. The raft lives in the sky
    // family, so force a forest-green ground under it regardless of theme.
    // The boat race lays out a long winding course, so its floor must be big.
    const fw = halfSize * (game.mechanic === 'boat' ? 9 : 3.2);
    const rmat = game.mechanic === 'raft'
      ? new THREE.MeshStandardMaterial({ color: 0x3f7a34, roughness: 1 })
      : new THREE.MeshStandardMaterial({ color: 0x3f7a34, roughness: 1 });
    floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(fw * 2, fw * 2), rmat);
  } else if (game.mechanic === 'sprint') {
    // Olympic Sprint lays its own stadium (track + stands) on top — the world
    // floor is just a big grass base under everything, no perimeter trim bars.
    floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(320, 320),
      new THREE.MeshStandardMaterial({ color: 0x2f6a34, roughness: 1 }));
  } else if (game.mechanic === 'foosball') {
    // Foot Brawl lays its own pitch on top; this is the open grass field the
    // pitch + fans sit on (no forest props / trim bars).
    floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(420, 420),
      new THREE.MeshStandardMaterial({ color: 0x2a5e30, roughness: 1 }));
  } else {
    const fw = rect ? rect.w : halfSize;
    const fl = rect ? rect.l : halfSize;
    floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(fw * 2, fl * 2), fmat);
    ([[0, fl], [0, -fl], [fw, 0], [-fw, 0]] as const).forEach((p, i) => {
      const horiz = i < 2;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(horiz ? fw * 2 : 1.4, 1.4, horiz ? 1.4 : fl * 2), trimMat);
      bar.position.set(p[0], 0.5, p[1]);
      scene.add(bar);
    });
  }
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.receiveShadow = true;
  scene.add(floorMesh);

  // Goal games skip the tall perimeter props (they blocked the near wall);
  // rectangular corridors skip them too (the ring layout doesn't fit); Musical
  // Chairs wants a clean ring, and its tight framing put a prop in the
  // foreground.
  if (game.mechanic !== 'goal' && game.mechanic !== 'musicalchairs' && game.mechanic !== 'chase' && game.mechanic !== 'kart' && game.mechanic !== 'maze' && game.mechanic !== 'lavafloor' && game.mechanic !== 'boat' && game.mechanic !== 'raft' && game.mechanic !== 'sprint' && game.mechanic !== 'foosball' && !rect) buildProps(scene, family, halfSize, trimMat);
  // Floor Is Lava: a warm fill so the map + backdrop read as one glowing scene
  // (kept moderate — the emissive lava + bloom already light it strongly).
  if (lava) scene.add(new THREE.AmbientLight(0xffd8a8, 0.6));
  // The Sprint stadium has its own sky/crowd; skip the family ambient particles
  // (bubbles floating over an athletics track look out of place).
  const ambientPts = (game.mechanic === 'sprint' || game.mechanic === 'foosball') ? null : buildAmbient(scene, family, halfSize);

  const surfaceAt = (_x: number, _z: number): SurfaceKind => family.surface;

  const life = makeAmbientLife(scene, family, game, halfSize);
  return {
    floorMesh,
    ringMesh,
    halfSize,
    surfaceAt,
    tick(dt: number) {
      tickAmbient(ambientPts, family, dt);
      life?.tick(dt);
    },
  };
}

// --- props ------------------------------------------------------------------
function buildProps(scene: THREE.Scene, family: FamilyDef, half: number, trimMat: THREE.MeshBasicMaterial) {
  const style = family.style;
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5a3a22, roughness: 1 });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const rad = half * 1.5;
    const h = 14 + Math.sin(i * 3) * 5;
    const px = Math.cos(a) * rad, pz = Math.sin(a) * rad;
    // Nothing between the camera and the board: the three camera-side props
    // filled the bottom of a portrait screen, right over the thumb zone.
    if (pz > half * 0.9) continue;

    if (style === 'forest') {
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 2, h * 0.6, 7), trunkMat);
      trunk.position.set(px, h * 0.3 - 2, pz); trunk.castShadow = true; scene.add(trunk);
      const canopy = new THREE.Mesh(new THREE.ConeGeometry(6, h * 0.8, 8),
        new THREE.MeshStandardMaterial({ color: 0x3e8a44, roughness: 1 }));
      canopy.position.set(px, h * 0.75 - 2, pz); canopy.castShadow = true; scene.add(canopy);
    } else if (style === 'pirate') {
      // masts with sails
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.2, h, 7), trunkMat);
      mast.position.set(px, h / 2 - 2, pz); mast.castShadow = true; scene.add(mast);
      if (i % 2 === 0) {
        const sail = new THREE.Mesh(new THREE.ConeGeometry(4.5, h * 0.55, 4),
          new THREE.MeshStandardMaterial({ color: 0xf0ead8, roughness: 0.9 }));
        sail.position.set(px, h * 0.62 - 2, pz); scene.add(sail);
      }
    } else if (style === 'sky') {
      // floating cloud puffs
      const cloud = new THREE.Mesh(new THREE.SphereGeometry(4 + (i % 3), 10, 10),
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, transparent: true, opacity: 0.85 }));
      cloud.position.set(px, 4 + Math.sin(i * 2) * 6, pz); scene.add(cloud);
    } else if (style === 'desert') {
      if (i % 3 === 0) {
        // palm: trunk + fan of cones
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.3, h * 0.7, 7), trunkMat);
        trunk.position.set(px, h * 0.35 - 2, pz); trunk.castShadow = true; scene.add(trunk);
        const fronds = new THREE.Mesh(new THREE.ConeGeometry(5, 3, 6),
          new THREE.MeshStandardMaterial({ color: 0x4e9a4a, roughness: 1 }));
        fronds.position.set(px, h * 0.7 - 1, pz); scene.add(fronds);
      } else {
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(2, 2.6, h, 8),
          new THREE.MeshStandardMaterial({ color: 0xc49a5a, roughness: 0.9 }));
        pillar.position.set(px, h / 2 - 2, pz); pillar.castShadow = true; scene.add(pillar);
        const cap = new THREE.Mesh(new THREE.SphereGeometry(1.4, 10, 10), trimMat);
        cap.position.set(px, h - 2, pz); scene.add(cap);
      }
    } else if (style === 'mech') {
      const pylon = new THREE.Mesh(new THREE.BoxGeometry(3, h, 3),
        new THREE.MeshStandardMaterial({ color: 0x2a323e, roughness: 0.6, metalness: 0.6 }));
      pylon.position.set(px, h / 2 - 2, pz); pylon.castShadow = true; scene.add(pylon);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(1.2, 10, 10), trimMat);
      cap.position.set(px, h - 2, pz); scene.add(cap);
    } else {
      // ice / lava / neon: crystal or rock spires
      const isIce = style === 'ice';
      const mat = new THREE.MeshStandardMaterial({
        color: isIce ? 0x6ab8e8 : style === 'lava' ? 0x2a1512 : 0x2a3050,
        roughness: isIce ? 0.2 : 0.9,
        metalness: isIce ? 0.3 : 0,
        transparent: isIce,
        opacity: isIce ? 0.85 : 1,
        emissive: isIce ? 0x1a4a7a : style === 'lava' ? 0x3a1206 : 0x000000,
      });
      const spire = new THREE.Mesh(
        isIce || style === 'lava' ? new THREE.ConeGeometry(2.4, h, 5) : new THREE.CylinderGeometry(2, 2.6, h, 8),
        mat,
      );
      spire.position.set(px, h / 2 - 2, pz); spire.castShadow = true; scene.add(spire);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(1.4, 10, 10), trimMat);
      cap.position.set(px, h - 2, pz); scene.add(cap);
    }
  }
}

// --- ambient particles ------------------------------------------------------
// Soft round sprite for snow / embers / stars (untextured points are hard
// squares up to 8 px across). One shared 32 px canvas for every match.
let softDot: THREE.CanvasTexture | null = null;
function softDotTexture(): THREE.CanvasTexture {
  if (softDot) return softDot;
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.45, 'rgba(255,255,255,0.85)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 32, 32);
  softDot = new THREE.CanvasTexture(c);
  softDot.colorSpace = THREE.SRGBColorSpace;
  return softDot;
}

function buildAmbient(scene: THREE.Scene, family: FamilyDef, half: number): THREE.Points | null {
  const amb = family.theme.ambient;
  if (amb === 'none') return null;
  const n = amb === 'stars' ? 120 : 70;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = (Math.random() - 0.5) * half * 3;
    pos[i * 3 + 1] = Math.random() * 60 + (amb === 'stars' ? 20 : 2);
    pos[i * 3 + 2] = (Math.random() - 0.5) * half * 3;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const conf: Record<string, [number, number]> = {
    snow: [0xffffff, 1.2], embers: [0xff7a2e, 1.0], sand: [0xffd79a, 0.8],
    leaves: [0x9ad85a, 1.4], stars: [0xffffff, 1.2], bubbles: [0xbfefff, 1.0],
  };
  const [col, size] = conf[amb] ?? [0xffffff, 1.2];
  const mat = new THREE.PointsMaterial({ color: col, size: size * 1.3, map: softDotTexture(), transparent: true, opacity: 0.85, depthWrite: false });
  const pts = new THREE.Points(geo, mat);
  scene.add(pts);
  return pts;
}

function tickAmbient(pts: THREE.Points | null, family: FamilyDef, dt: number) {
  if (!pts) return;
  const amb = family.theme.ambient;
  if (amb === 'stars') return;
  const arr = pts.geometry.attributes.position.array as Float32Array;
  for (let i = 0; i < arr.length; i += 3) {
    if (amb === 'embers' || amb === 'bubbles') {
      arr[i + 1] += dt * (amb === 'embers' ? 5 : 6);
      if (amb === 'embers') arr[i] += Math.sin(arr[i + 1]) * dt;
      if (arr[i + 1] > 60) arr[i + 1] = 2;
    } else {
      arr[i + 1] -= dt * 6;
      arr[i] += Math.sin(arr[i + 1] * 0.1) * dt * 2;
      if (arr[i + 1] < 2) arr[i + 1] = 60;
    }
  }
  pts.geometry.attributes.position.needsUpdate = true;
}
