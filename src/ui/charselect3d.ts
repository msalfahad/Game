import * as THREE from 'three';
import { makeCharInstance } from '../game/char3d';
import { poseRig, type Rig, type AnimState } from '../game/charanim';
import { poseDance, reducedMotion } from '../game/dance';
import { DANCES } from '../data/dances';
import { disposeTree } from '../core/gpu';
import { DEBUG } from '../core/storage';

// Live animated 3D heroes on the "Choose your hero" screen. One shared WebGL
// renderer draws every hero into its own tile rectangle (scissor viewports),
// so the whole roster animates from a single context. Each hero idles (breathe,
// weight-shift, look around); the SELECTED one waves/shows off. The canvas is a
// click-through overlay, so the tiles underneath still receive taps.

interface Tile {
  key: string;
  imgEl: HTMLElement;
  scene: THREE.Scene;
  cam: THREE.OrthographicCamera;
  model: THREE.Group | null;
  rig: Rig | null;
  center: THREE.Vector3;
  size: THREE.Vector3;
  /** Where the model stands when it is not dancing. */
  home: THREE.Vector3;
  seed: number;
  ready: boolean;
  requested: boolean; // model download started
}

let renderer: THREE.WebGLRenderer | null = null;
let canvasEl: HTMLCanvasElement | null = null;
let tiles: Tile[] = [];
let raf = 0;
let running = false;
let selectedKey = '';
let lastFrame = 0;
// The (light) hero models are ~250 KB each, so nothing is downloaded at boot: the
// renderer is created the first time the hero screen opens, and the models
// then load one at a time — the selected hero first — only while the screen is
// showing. Tiles keep their static portrait until their model arrives.
let pendingEntries: { key: string; imgEl: HTMLElement }[] | null = null;
let loading = false;
// True while this screen's WebGL context holds models and a full-size canvas.
let holdsGpu = false;

// The results podium borrows the same renderer and the same hero instances:
// each podium "view" draws one hero tile into another element's rectangle
// with its own pose. While a podium is up the hero-select tiles are not drawn.
// A view with a `dance` plays that dance (from its first beat when the view is
// mounted) instead of the pose; a dancer is drawn past the edges of its element
// so a hop or a wide step is not cut off.
export interface HeroView { key: string; el: HTMLElement; pose: AnimState; pad?: number; dance?: string; /** Test strips: freeze the dance at this second, seen from this angle. */ at?: number; turn?: number }
interface View { tile: Tile; el: HTMLElement; pose: AnimState; pad: number; shown: boolean; dance: string; t0: number; at?: number; turn: number }
let podium: View[] | null = null;

function loadNextModel() {
  if (loading || !running) return;
  const tile = podium
    ? podium.find((v) => !v.tile.requested)?.tile
    : tiles.find((t) => !t.requested && t.key === selectedKey) ?? tiles.find((t) => !t.requested);
  if (!tile) return;
  tile.requested = true;
  loading = true;
  makeCharInstance(tile.key, 2, (inst) => {
    loading = false;
    if (inst) {
      tile.scene.add(inst.model);
      tile.model = inst.model;
      tile.rig = inst.rig;
      inst.model.updateMatrixWorld(true);
      const bb = new THREE.Box3().setFromObject(inst.model);
      bb.getCenter(tile.center);
      bb.getSize(tile.size);
      tile.home.copy(inst.model.position);
      tile.cam.position.set(tile.center.x, tile.center.y, tile.center.z + 10);
      tile.cam.lookAt(tile.center.x, tile.center.y, tile.center.z);
      tile.ready = true;
      tile.imgEl.style.visibility = 'hidden'; // swap the static portrait for the live 3D
    }
    loadNextModel();
  }, true); // light model: a tile is ~100 px wide
}

export function setCharSelectSelected(key: string) {
  selectedKey = key;
}

function onResize() {
  if (!renderer) return;
  // A 4K TV shows the podium too: its drawing buffer stays at most 2560 px wide.
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2, 2560 / Math.max(1, innerWidth)));
  renderer.setSize(innerWidth, innerHeight, false);
}

/** Register the hero tiles. Cheap: the renderer and the models wait until the screen is first shown. */
export function initCharSelect3d(entries: { key: string; imgEl: HTMLElement }[]) {
  if (renderer || pendingEntries) return; // one-time
  pendingEntries = entries;
  selectedKey ||= entries[0]?.key ?? '';
}

/** Build the shared renderer + one scene/camera per hero tile (models stream in afterwards). */
function buildCharSelect3d(entries: { key: string; imgEl: HTMLElement }[]) {
  if (renderer) return; // one-time
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
  } catch {
    renderer = null;
    return; // no WebGL → tiles keep their static portraits
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setScissorTest(true);
  renderer.autoClear = false; // the frame loop clears the canvas once, then every hero is drawn into its rectangle
  const canvas = renderer.domElement;
  // Above the menu screen (z-index 20) so the 3D shows on the tiles, but the
  // canvas is transparent + click-through + scissored to the tile rects, so the
  // rest of the screen shows through and still receives taps.
  canvas.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:21;display:none;';
  canvasEl = canvas;
  document.body.appendChild(canvas);
  addEventListener('resize', onResize);

  selectedKey ||= entries[0]?.key ?? '';
  tiles = entries.map((e) => {
    const scene = new THREE.Scene();
    // Bright toy-like studio light: strong key, soft fill and a cool rim from
    // behind so dark heroes (Vex, Pix) still read against the dark tiles.
    scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa6c8, 1.9));
    const key = new THREE.DirectionalLight(0xfff4e0, 2.6);
    key.position.set(2.5, 4, 5);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xdfe8ff, 1.1);
    fill.position.set(-3, 2, 4);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0x9fd8ff, 2.4);
    rim.position.set(-2.5, 3.5, -5);
    scene.add(rim);
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
    const tile: Tile = {
      key: e.key, imgEl: e.imgEl, scene, cam, model: null, rig: null,
      center: new THREE.Vector3(), size: new THREE.Vector3(1, 2, 1), home: new THREE.Vector3(), seed: e.key.charCodeAt(0) * 0.7, ready: false, requested: false,
    };
    return tile;
  });
}

// How far a dancer is drawn outside its element: sideways (each side) and upward, as a share of the element.
const SPILL_X = 0.45, SPILL_UP = 0.4;

/**
 * Pose one hero and draw it into `el`'s on-screen rectangle. `pad` > 1 leaves
 * headroom (raised arms). With `dance`, second `dt` of that dance is shown.
 */
function drawTile(tile: Tile, el: HTMLElement, pose: AnimState, t: number, pad: number, dance = '', dt = 0, turn = 0) {
  if (!renderer || !tile.model) return;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.bottom < 0 || r.top > innerHeight) return;
  const root = tile.rig && dance ? poseDance(tile.rig, dance, dt) : null;
  if (tile.rig && !root) poseRig(tile.rig, pose, 0, t + tile.seed);
  tile.model.position.copy(tile.home);
  tile.model.rotation.y = (root ? root.yaw : 0) + turn;
  if (root) { tile.model.position.x += root.x; tile.model.position.y += root.y; tile.model.position.z += root.z; }
  // Frame the model to the rectangle's current aspect (handles show/resize).
  const aspect = r.width / r.height;
  let hh = (tile.size.y / 2) * pad;
  let hw = (tile.size.x / 2) * pad;
  if (hw / hh > aspect) hh = hw / aspect;
  else hw = hh * aspect;
  const cam = tile.cam;
  // Feet stay on the bottom edge when there is headroom above.
  const lift = (hh - (tile.size.y / 2) * 1.08);
  const sx = root ? SPILL_X : 0, sy = root ? SPILL_UP : 0;
  cam.left = -hw * (1 + 2 * sx); cam.right = hw * (1 + 2 * sx);
  cam.top = hh * (1 + 2 * sy) + Math.max(0, lift); cam.bottom = -hh + Math.max(0, lift);
  cam.updateProjectionMatrix();
  const x = r.left - r.width * sx, y = innerHeight - r.bottom, w = r.width * (1 + 2 * sx), h = r.height * (1 + sy);
  renderer.setViewport(x, y, w, h);
  renderer.setScissor(x, y, w, h);
  renderer.clearDepth();
  renderer.render(tile.scene, tile.cam);
}

/**
 * Results podium: draw live posed heroes over the given elements (normally the
 * podium's still portraits, which are hidden once their model is ready).
 * Call AFTER the results screen is shown; stopCharSelect3d() ends it.
 */
export function startPodium3d(views: HeroView[]) {
  if (!renderer && pendingEntries) {
    const entries = pendingEntries;
    pendingEntries = null;
    buildCharSelect3d(entries);
  }
  if (!renderer) return; // no WebGL: the still portraits stay
  stopCharSelect3d();
  const list: View[] = [];
  for (const v of views) {
    const tile = tiles.find((t) => t.key === v.key);
    const dance = (!reducedMotion() && v.dance) || '';
    if (dance) v.el.dataset.dance = dance; // (tests read which dance a podium shows)
    if (tile) list.push({ tile, el: v.el, pose: v.pose, pad: v.pad ?? 1.14, shown: false, dance, t0: -1, at: v.at, turn: v.turn ?? 0 });
  }
  podium = list;
  startCharSelect3d();
}
if (DEBUG) Object.assign(globalThis, { __podium3d: startPodium3d, __dances: DANCES });

/**
 * Hero select, DANCE picker: show one hero dancing in `el` instead of the tiles
 * (null = back to the tiles). The screen's renderer keeps running.
 */
export function previewDance(el: HTMLElement | null, key = '', dance = '') {
  const tile = el && tiles.find((t) => t.key === key);
  podium = tile ? [{ tile, el: el!, pose: 'cheer', pad: 1.14, shown: true, dance: reducedMotion() ? '' : dance, t0: -1, turn: 0 }] : null;
  loadNextModel();
}

export function startCharSelect3d() {
  if (!renderer && pendingEntries) {
    const entries = pendingEntries;
    pendingEntries = null;
    buildCharSelect3d(entries);
  }
  if (running || !renderer) return;
  running = true;
  holdsGpu = true;
  onResize(); // the canvas was shrunk to 1x1 when the screen closed
  loadNextModel();
  if (canvasEl) canvasEl.style.display = 'block';
  const loop = (now: number) => {
    if (!running || !renderer) return;
    raf = requestAnimationFrame(loop);
    // ~30fps is plenty for a menu and halves the GPU/battery cost.
    if (now - lastFrame < 32) return;
    lastFrame = now;
    const t = now / 1000;
    // One clear for the whole canvas: a dancer is drawn past its own rectangle,
    // over its neighbours' — a clear per rectangle would cut pieces out of them.
    renderer.setScissorTest(false);
    renderer.clear();
    renderer.setScissorTest(true);
    if (podium) {
      for (const v of podium) {
        if (!v.tile.ready) continue;
        if (!v.shown) { v.shown = true; v.el.style.visibility = 'hidden'; } // live 3D replaces the still portrait
        if (v.t0 < 0) v.t0 = t; // the dance starts on its first beat
        drawTile(v.tile, v.el, v.pose, t, v.pad, v.dance, v.at ?? t - v.t0, v.turn);
      }
    } else {
      for (const tile of tiles) {
        if (tile.ready) drawTile(tile, tile.imgEl, tile.key === selectedKey ? 'wave' : 'idle', t, 1.14);
      }
    }
  };
  raf = requestAnimationFrame(loop);
}

export function stopCharSelect3d() {
  podium = null;
  running = false;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  if (canvasEl) canvasEl.style.display = 'none';
  // This screen has its own WebGL context. Left alone it kept eight hero
  // models, their textures and a full-screen (2x, antialiased) drawing buffer
  // alive through every match. Give all of it back the moment the screen
  // closes; three.js uploads it again if the player returns.
  if (holdsGpu && renderer) {
    holdsGpu = false;
    disposeTree(tiles.map((t) => t.scene), undefined, true);
    renderer.renderLists.dispose();
    renderer.setSize(1, 1, false);
  }
}
