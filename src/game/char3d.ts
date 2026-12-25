import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as skeletonClone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { buildRig, type Rig } from './charanim';
import { keepAlive } from '../core/gpu';
import { heroModelDir } from '../core/quality';

// Real 3D hero models (Higgsfield/Meshy rigged GLBs in public/models/<key>.glb).
// Loaded once per hero and cloned per player (SkeletonUtils handles the rig).
// Heroes without a GLB fall back to the 2D billboard in player.ts.

const MODEL_KEYS = new Set(['zip', 'rax', 'luna', 'ollie', 'rolo', 'pix', 'brutus', 'slam']);
export function hasCharModel(key: string): boolean {
  return MODEL_KEYS.has(key);
}

interface Loaded {
  scene: THREE.Group;
  clips: THREE.AnimationClip[];
}
const cache: Record<string, Loaded | null> = {};
const waiters: Record<string, ((l: Loaded | null) => void)[]> = {};
// Models are compressed with EXT_meshopt_compression (geometry) + KHR webp
// textures; the meshopt decoder is a self-contained inline-WASM module, so no
// external decoder files need serving.
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

function base(): string {
  return (import.meta as any).env?.BASE_URL ?? './';
}

function loadGltf(key: string, cb: (l: Loaded | null) => void, light = false) {
  // Low / Medium quality and the hero-select preview use the light model (models/lod/).
  const dir = heroModelDir(light);
  const hero = key;
  key = dir + key; // cache per file, so a tier change picks up the other version
  // Always resolve asynchronously — even on a cache hit — so callers can finish
  // their synchronous setup first. buildRider() adds the player group to the
  // scene AFTER requesting the model; a synchronous cache callback would run
  // while grp.parent is still null and its !grp.parent guard would drop the
  // model (which happens now that the hero-select screen preloads every model).
  if (key in cache) {
    const l = cache[key];
    queueMicrotask(() => cb(l));
    return;
  }
  if (waiters[key]) {
    waiters[key].push(cb);
    return;
  }
  waiters[key] = [cb];
  const done = (l: Loaded | null) => {
    // Only a model that arrived is remembered. A failed download (flaky phone
    // network) used to be cached as "no model" for the whole session, so that
    // hero stayed a flat sprite until the page was reloaded; now the next match
    // simply asks again.
    if (l) cache[key] = l;
    for (const w of waiters[key] ?? []) w(l);
    delete waiters[key];
  };
  const ok = (gltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }) => {
    try { normalizeMaterials(gltf.scene); } catch (e) { console.warn('[char3d] normalize failed', e); }
    if ((globalThis as any).__CHAR3D_DEBUG) {
      let meshes = 0; const mats = new Set<string>();
      gltf.scene.traverse((o: any) => { if (o.isMesh) { meshes++; mats.add(o.material?.type); } });
      console.log(`[char3d] ${key} loaded: meshes=${meshes} mats=${[...mats].join(',')} clips=${gltf.animations.length}`);
    }
    // Cached master shared by every clone: must survive the per-match GPU sweep.
    keepAlive(gltf.scene);
    done({ scene: gltf.scene as unknown as THREE.Group, clips: gltf.animations });
  };
  const fail = (e: unknown) => {
    if ((globalThis as any).__CHAR3D_DEBUG) console.log(`[char3d] ${key} FAILED`, (e as any)?.message || e);
    done(null);
  };
  // A missing light model must never cost the player the 3D hero: fall back to the full one.
  loader.load(base() + key + '.glb', ok, undefined, dir === 'models/' ? fail : () => loader.load(base() + 'models/' + hero + '.glb', ok, undefined, fail));
}

/**
 * Meshy exports characters as metallic MeshPhysicalMaterial. Metals reflect the
 * environment, and our arenas have no environment map — so the model renders
 * pure BLACK (the "black box" bug). Force the material fully non-metallic and
 * moderately rough so the baked albedo texture shows under the arena's ambient
 * + directional lights, and drop the physical extras (transmission/clearcoat)
 * that darken it further. Runs once on the cached master; clones share it.
 */
function normalizeMaterials(root: THREE.Object3D) {
  root.traverse((o: THREE.Object3D) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      if (!mat) continue;
      const s = mat as THREE.MeshStandardMaterial & Partial<THREE.MeshPhysicalMaterial>;
      if ('metalness' in s) s.metalness = 0;
      if ('roughness' in s) s.roughness = Math.max(0.55, s.roughness ?? 1);
      if ('metalnessMap' in s) s.metalnessMap = null;
      if (s.transmission !== undefined) s.transmission = 0;
      if (s.clearcoat !== undefined) s.clearcoat = 0;
      if (s.sheen !== undefined) s.sheen = 0;
      if (s.map) s.map.colorSpace = THREE.SRGBColorSpace;
      // A touch of self-lit fill keeps the darker heroes from muddying out.
      if (s.emissive && s.map) { s.emissive.setRGB(1, 1, 1); s.emissiveMap = s.map; s.emissiveIntensity = 0.12; }
      s.side = THREE.DoubleSide;
      s.needsUpdate = true;
    }
  });
}

/** Start downloading a hero's model now (no-op if cached or already loading). */
export function preloadCharModel(key: string) {
  if (hasCharModel(key)) loadGltf(key, () => {});
}

// --- in-match hero presentation ---------------------------------------------
// The Meshy textures are dark (black leather, navy denim: mean albedo 0.03-0.1
// linear), so under any light rig that does not burn the floor the heroes end
// up the darkest thing on screen. In a match each rider therefore gets its own
// clone of the hero material with a small shader patch:
//   - dark albedo lifted (gamma) and a little extra saturation,
//   - self-light (albedo * self) so the back of a hero never goes black,
//   - a fresnel rim in the PLAYER colour so the silhouette pops from any floor,
//   - tint + flash uniforms for hit / freeze / zap / shield / invulnerable.
// It replaces the emissive-map lookup (one texture sample fewer than before).
// buildWorld() sets the numbers per world before the riders are built.
const HERO_LOOK_DEFAULT = { scale: 2.7, self: 0.3, rim: 0.6, lift: 0.8 };
export const heroLook = { ...HERO_LOOK_DEFAULT };
export function setHeroLook(l: Partial<typeof HERO_LOOK_DEFAULT> = {}) {
  Object.assign(heroLook, HERO_LOOK_DEFAULT, l);
}

/** Live per-rider uniforms: multiply tint and additive flash (linear RGB). */
export interface HeroFx {
  tint: THREE.Color;
  flash: THREE.Color;
}

export function applyHeroLook(model: THREE.Object3D, playerColor: string | number): HeroFx {
  const fx: HeroFx = { tint: new THREE.Color(1, 1, 1), flash: new THREE.Color(0, 0, 0) };
  const uniforms = {
    uHeroTint: { value: fx.tint },
    uHeroFlash: { value: fx.flash },
    uHeroRim: { value: new THREE.Color(playerColor).multiplyScalar(heroLook.rim) },
    uHeroSelf: { value: heroLook.self },
    uHeroLift: { value: heroLook.lift },
  };
  const patch = (src: THREE.Material): THREE.Material => {
    const m = src.clone() as THREE.MeshStandardMaterial;
    // clone() copies userData, including the keepAlive tag of the cached model
    // material: this per-rider clone must be freed with the match (its textures
    // stay shared and tagged).
    m.userData = {};
    if (!m.isMeshStandardMaterial) return m;
    m.emissiveMap = null;
    m.emissive.setRGB(0, 0, 0);
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform vec3 uHeroTint, uHeroFlash, uHeroRim;
          uniform float uHeroSelf, uHeroLift;`)
        .replace('#include <map_fragment>', `#include <map_fragment>
          diffuseColor.rgb = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(uHeroLift));
          float heroLum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          diffuseColor.rgb = max(mix(vec3(heroLum), diffuseColor.rgb, 1.2), vec3(0.0)) * uHeroTint;`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          float heroDist = length(vViewPosition);
          float heroRim = pow(1.0 - clamp(dot(vViewPosition / heroDist, normal), 0.0, 1.0), 2.4);
          // Full strength at arena-camera distance, eased off in close-ups (chase
          // cameras, the climb) where a rim that wide would read as a glow.
          heroRim *= clamp(heroDist / 85.0, 0.25, 1.0);
          totalEmissiveRadiance += diffuseColor.rgb * uHeroSelf + uHeroRim * heroRim + uHeroFlash;`);
    };
    // One shared program for every rider (the uniforms above stay per rider).
    m.customProgramCacheKey = () => 'hero-look-2';
    return m;
  };
  model.traverse((o: THREE.Object3D) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(patch) : patch(mesh.material);
  });
  return fx;
}

export interface CharInstance {
  model: THREE.Group;
  mixer: THREE.AnimationMixer | null;
  clips: THREE.AnimationClip[];
  rig: Rig | null; // procedural skeletal animation (null if the rig is missing)
}

/**
 * Clone a hero's 3D model, scaled to `height` world units with feet at y=0 and
 * centred on x/z. onReady(null) if the model is missing (caller keeps the 2D art).
 */
export function makeCharInstance(key: string, height: number, onReady: (inst: CharInstance | null) => void, light = false) {
  loadGltf(key, (l) => {
    if (!l) return onReady(null);
    const model = skeletonClone(l.scene) as THREE.Group;
    model.position.set(0, 0, 0);
    model.rotation.set(0, 0, 0);
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    model.scale.setScalar(height / (size.y || 1));
    model.updateMatrixWorld(true);
    const b2 = new THREE.Box3().setFromObject(model);
    model.position.set(-(b2.min.x + b2.max.x) / 2, -b2.min.y, -(b2.min.z + b2.max.z) / 2);
    model.traverse((o: THREE.Object3D) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.frustumCulled = false;
      }
    });
    // Skip the baked clip (Meshy ships only a static rest pose) — we animate
    // the skeleton procedurally instead, so a mixer would just fight the pose.
    const rig = buildRig(model);
    onReady({ model, mixer: null, clips: l.clips, rig });
  }, light);
}
