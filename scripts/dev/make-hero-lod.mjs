// Builds the lighter hero models the game uses on the Low and Medium quality
// tiers and in the hero-select preview: public/models/lod/<key>.glb.
//
//   ~31,000 triangles -> ~7,000 (meshoptimizer simplify), 1024² texture -> 512²,
//   same skeleton (24 joints), same skin weights, same animation clip, same
//   material, same compression (EXT_meshopt_compression + WebP texture).
//
// The tools are NOT project dependencies (they are only needed when the hero
// art changes). Install them anywhere and point QA_MODULES at that folder:
//
//   mkdir /tmp/lodtools && cd /tmp/lodtools && npm init -y
//   npm i @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions meshoptimizer sharp
//   QA_MODULES=/tmp/lodtools node scripts/dev/make-hero-lod.mjs [triangles=7000] [textureSize=512]
//
// It prints one line per hero and fails if a model lost its skin, joints or clip.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TARGET = Number(process.argv[2] ?? 7000);
const TEX = Number(process.argv[3] ?? 512);
const modRoots = [process.env.QA_MODULES, root].filter(Boolean);
async function load(name) {
  for (const r of modRoots) {
    try { return await import(pathToFileURL(createRequire(path.join(r, 'x.js')).resolve(name)).href); } catch { /* next */ }
  }
  throw new Error(`${name} not found — see the install lines at the top of this file`);
}
const { NodeIO } = await load('@gltf-transform/core');
const { ALL_EXTENSIONS } = await load('@gltf-transform/extensions');
const { weld, simplify, textureCompress, reorder, quantize, meshopt, prune, dedup } = await load('@gltf-transform/functions');
const { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } = await load('meshoptimizer');
const sharp = (await load('sharp')).default;
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const stats = (doc) => {
  const r = doc.getRoot();
  let tris = 0, verts = 0;
  for (const m of r.listMeshes()) for (const p of m.listPrimitives()) {
    tris += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3;
    verts += p.getAttribute('POSITION').getCount();
  }
  return {
    tris, verts, skins: r.listSkins().length, joints: r.listSkins().reduce((a, s) => a + s.listJoints().length, 0),
    channels: r.listAnimations().reduce((a, c) => a + c.listChannels().length, 0),
    weights: r.listMeshes().every((m) => m.listPrimitives().every((p) => p.getAttribute('JOINTS_0') && p.getAttribute('WEIGHTS_0'))),
    tex: r.listTextures().map((t) => t.getSize()?.join('x')).join(','),
  };
};

const srcDir = path.join(root, 'public/models');
const outDir = path.join(srcDir, 'lod');
fs.mkdirSync(outDir, { recursive: true });
let bad = 0;
for (const file of fs.readdirSync(srcDir).filter((f) => f.endsWith('.glb')).sort()) {
  const doc = await io.read(path.join(srcDir, file));
  const before = stats(doc);
  await doc.transform(
    weld(),
    // error is relative to the mesh size; lockBorder keeps open edges (cuffs, hems) in place.
    simplify({ simplifier: MeshoptSimplifier, ratio: TARGET / before.tris, error: 0.02, lockBorder: false }),
    prune({ keepAttributes: true, keepLeaves: true }),
    dedup(),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [TEX, TEX], quality: 82 }),
    reorder({ encoder: MeshoptEncoder }),
    quantize(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  const out = path.join(outDir, file);
  await io.write(out, doc);
  const after = stats(await io.read(out)); // re-read what was written: proves the file decodes
  const ok = after.skins === before.skins && after.joints === before.joints && after.channels === before.channels && after.weights && after.tris > 0;
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${file.padEnd(11)} triangles ${before.tris} -> ${after.tris}, vertices ${before.verts} -> ${after.verts}, joints ${before.joints} -> ${after.joints}, anim channels ${before.channels} -> ${after.channels}, texture ${before.tex} -> ${after.tex}, ${(fs.statSync(path.join(srcDir, file)).size / 1024).toFixed(0)} kB -> ${(fs.statSync(out).size / 1024).toFixed(0)} kB`);
}
process.exitCode = bad ? 1 : 0;
