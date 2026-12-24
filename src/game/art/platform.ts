import * as THREE from 'three';
import type { FloorStyle } from '../../data/maps';
import { paletteFor, tone, type Palette } from './palette';
import { artMaterial, lathe, type Geo } from './geo';

// The arena body: a kerb round the floor, a banded side wall with a light
// strip, a chamfered base and a tapering underside, so the board reads as a
// designed, chunky platform instead of a flat sheet with four glowing bars.
// One merged, vertex-coloured mesh = one draw call (plus one in the shadow pass).

/** How far below the floor the body reaches; the ground / contact shadow sits just under it. */
export const BODY_DEPTH = 6.2;

// Cross-section, from the floor edge outward and down: [offset out from the
// edge, height, which palette slot paints the band BELOW this point].
type Slot = 'glow' | 'rimHi' | 'rim' | 'groove' | 'strip' | 'wall' | 'wallLo' | 'under';
const PROFILE: [number, number, Slot][] = [
  [-0.7, 0.03, 'glow'], // thin lit line round the play area: the edge must stay obvious
  [-0.42, 0.78, 'rimHi'], // kerb top
  [0.6, 0.78, 'rim'], // outer chamfer
  [1.1, 0.28, 'rim'], // top band
  [1.1, -0.55, 'groove'],
  [0.82, -0.8, 'strip'], // recessed light strip
  [0.82, -1.3, 'groove'],
  [1.1, -1.55, 'wall'],
  [1.1, -3.9, 'wallLo'], // base chamfer
  [0.45, -4.8, 'under'], // underside tapers in
  [-1.6, -BODY_DEPTH - 0.6, 'under'],
];

function slotColour(pal: Palette, s: Slot): [number, number] {
  switch (s) {
    case 'glow': return [pal.glow, 0.9];
    case 'rimHi': return [tone(pal.rim, 0.06), 0];
    case 'rim': return [tone(pal.rim, -0.1), 0];
    case 'groove': return [tone(pal.wallDark, -0.25), 0];
    case 'strip': return [pal.glow, 0.85];
    case 'wall': return [pal.wall, 0];
    case 'wallLo': return [pal.wallDark, 0];
    default: return [tone(pal.wallDark, -0.35), 0];
  }
}

const col = new THREE.Color();

/** Rectangular body: the profile swept round a w x l board with mitred corners. */
function rectBody(pal: Palette, halfW: number, halfL: number, style: FloorStyle): Geo {
  const P: number[] = [], C: number[] = [];
  // Kerb blocks: the kerb is cut into blocks of alternating tone (hazard
  // stripes in the factory), so it reads as built, not extruded.
  const blockLen = style === 'mech' ? 3 : 5;
  const push = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, dx: number, dy: number, dz: number, hex: number, glow: number) => {
    P.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
    col.setHex(hex);
    for (let i = 0; i < 6; i++) C.push(col.r, col.g, col.b, 1 - glow);
  };
  // Side k: 0 = +z (near), 1 = +x, 2 = -z, 3 = -x. Corner i of the rectangle at offset o.
  const corner = (i: number, o: number): [number, number] => {
    const sx = i === 0 || i === 3 ? -1 : 1, sz = i < 2 ? 1 : -1;
    return [sx * (halfW + o), sz * (halfL + o)];
  };
  for (let k = 0; k < 4; k++) {
    const len = (k % 2 === 0 ? halfW : halfL) * 2;
    const blocks = Math.max(2, Math.round(len / blockLen));
    for (let i = 0; i < PROFILE.length - 1; i++) {
      const [o0, y0, slot] = PROFILE[i], [o1, y1] = PROFILE[i + 1];
      const [a0x, a0z] = corner(k, o0), [b0x, b0z] = corner((k + 1) % 4, o0);
      const [a1x, a1z] = corner(k, o1), [b1x, b1z] = corner((k + 1) % 4, o1);
      const [hex, glow] = slotColour(pal, slot);
      const blocky = slot === 'rimHi' || slot === 'rim';
      const n = blocky ? blocks : 1;
      for (let b = 0; b < n; b++) {
        const t0 = b / n, t1 = (b + 1) / n;
        let c = hex;
        if (blocky) {
          if (style === 'mech') c = b % 2 ? 0x22262e : pal.prop2;
          else c = tone(hex, b % 2 ? -0.07 : 0.03);
        }
        const L = (ax: number, bx: number, t: number) => ax + (bx - ax) * t;
        push(
          L(a0x, b0x, t0), y0, L(a0z, b0z, t0),
          L(a1x, b1x, t0), y1, L(a1z, b1z, t0),
          L(a1x, b1x, t1), y1, L(a1z, b1z, t1),
          L(a0x, b0x, t1), y0, L(a0z, b0z, t1),
          c, glow,
        );
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 4));
  g.computeVertexNormals();
  return g;
}

/**
 * Round body: the same profile revolved. The lit line and kerb top are left to
 * the world's trim ring (a separate mesh the shrinking-ring games scale).
 */
function roundBody(pal: Palette, radius: number): Geo {
  const src: [number, number, Slot][] = [[0.15, 0.7, 'rimHi'], ...PROFILE.slice(2)];
  const prof: [number, number, number, number?][] = src.map(([o, y, slot]) => {
    const [hex, glow] = slotColour(pal, slot);
    return [radius + o, y, hex, glow];
  });
  return lathe(prof, 56);
}

export interface PlatformOpts {
  style: FloorStyle;
  halfW: number;
  halfL: number;
  circle: boolean;
}

/** Build the arena body mesh, centred on the board, top of the floor at y = 0. */
export function buildPlatform(o: PlatformOpts): THREE.Mesh {
  const pal = paletteFor(o.style);
  const geo = o.circle ? roundBody(pal, o.halfW) : rectBody(pal, o.halfW, o.halfL, o.style);
  const mesh = new THREE.Mesh(geo, artMaterial());
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Soft dark patch on the ground under the platform: grounds the board in the
 * world (a contact shadow without a second shadow map). One tiny canvas.
 */
export function buildContactShadow(o: PlatformOpts, margin: number): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const w = (o.halfW + margin) * 2, l = (o.halfL + margin) * 2;
  // Body footprint in canvas pixels, blurred out to the margin.
  const px = 64 / w, pz = 64 / l;
  const img = g.createImageData(64, 64);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const wx = Math.abs((x + 0.5) / px - w / 2), wz = Math.abs((y + 0.5) / pz - l / 2);
    let d: number; // distance outside the footprint, world units
    if (o.circle) d = Math.hypot(wx, wz) - o.halfW;
    else d = Math.hypot(Math.max(0, wx - o.halfW), Math.max(0, wz - o.halfL));
    const t = Math.max(0, 1 - d / margin);
    const a = t * t * (3 - 2 * t);
    const i = (y * 64 + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 0;
    img.data[i + 3] = a * 150;
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, l),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, color: 0x000000, fog: false }),
  );
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}
