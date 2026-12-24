import * as THREE from 'three';

// GPU memory housekeeping. three.js never frees a geometry, material, texture
// or shadow map by itself — detaching a mesh from the scene leaves its buffers
// on the GPU for the life of the page. Each match builds a whole new arena, so
// without an explicit sweep every match leaked a 2048² shadow map, the
// background image and hundreds of vertex buffers.
//
// Disposing is always SAFE in three.js: a disposed resource that is used again
// is simply uploaded again. So the only thing to protect is long-lived shared
// assets (the cached hero models), purely to avoid re-uploading them every
// match: tag them once with keepAlive().

type Tagged = { userData?: Record<string, unknown> };
const KEEP = 'keepAlive';

const kept = (r: Tagged | null | undefined): boolean => !!r?.userData?.[KEEP];
const tag = (r: Tagged | null | undefined) => { if (r) (r.userData ??= {})[KEEP] = true; };

function materialTextures(mat: THREE.Material): THREE.Texture[] {
  const out: THREE.Texture[] = [];
  for (const v of Object.values(mat as unknown as Record<string, unknown>)) {
    if (v && (v as THREE.Texture).isTexture) out.push(v as THREE.Texture);
  }
  const uniforms = (mat as THREE.ShaderMaterial).uniforms;
  if (uniforms) {
    for (const u of Object.values(uniforms)) {
      const v = u?.value;
      if (v && (v as THREE.Texture).isTexture) out.push(v as THREE.Texture);
    }
  }
  return out;
}

/**
 * Mark everything under `root` (or a single geometry / material / texture) as
 * a shared, cached asset that outlives matches. disposeTree() skips it.
 */
export function keepAlive<T extends THREE.Object3D | THREE.BufferGeometry | THREE.Material | THREE.Texture>(root: T): T {
  if ((root as THREE.Object3D).isObject3D) {
    (root as THREE.Object3D).traverse((o) => {
      const m = o as THREE.Mesh;
      tag(m.geometry);
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) {
        tag(mat);
        for (const t of materialTextures(mat)) tag(t);
      }
    });
  } else {
    tag(root as Tagged);
    if ((root as THREE.Material).isMaterial) for (const t of materialTextures(root as THREE.Material)) tag(t);
  }
  return root;
}

export interface DisposeStats { geometries: number; materials: number; textures: number; shadowMaps: number; skeletons: number }

/**
 * Free the GPU resources of every object under the given roots: geometries,
 * materials and their textures, skeleton bone textures, shadow maps and
 * instanced-mesh buffers. Resources tagged with keepAlive() are left alone.
 * The objects themselves are not modified, so a tree that is rendered again
 * later just re-uploads what it needs. `force` also frees keepAlive() assets
 * (used by the hero-select preview when its screen closes).
 */
export function disposeTree(roots: Iterable<THREE.Object3D>, stats: DisposeStats = { geometries: 0, materials: 0, textures: 0, shadowMaps: 0, skeletons: 0 }, force = false): DisposeStats {
  const seen = new Set<unknown>();
  const once = (r: unknown): boolean => {
    if (!r || seen.has(r)) return false;
    seen.add(r);
    return true;
  };
  const visit = (o: THREE.Object3D) => {
    const mesh = o as THREE.Mesh;
    // Sprites all share one module-level quad inside three.js — never free it.
    const geo = (o as THREE.Sprite).isSprite ? null : mesh.geometry;
    if (geo && once(geo) && (force || !kept(geo))) { geo.dispose(); stats.geometries++; }
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const mat of mats) {
      if (!once(mat)) continue;
      for (const t of materialTextures(mat)) {
        if (once(t) && (force || !kept(t))) { t.dispose(); stats.textures++; }
      }
      if (force || !kept(mat)) { mat.dispose(); stats.materials++; }
    }
    // Each skinned clone owns its own bone texture, even when the mesh data is shared.
    const skeleton = (o as THREE.SkinnedMesh).skeleton;
    if (skeleton && once(skeleton)) { skeleton.dispose(); stats.skeletons++; }
    const light = o as THREE.DirectionalLight;
    if (light.isLight && light.shadow) {
      if (light.shadow.map) stats.shadowMaps++;
      light.shadow.dispose();
    }
    if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
  };
  for (const root of roots) root.traverse(visit);
  return stats;
}
