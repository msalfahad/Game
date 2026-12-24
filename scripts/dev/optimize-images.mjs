// Shrinks the pictures the game ships to what a phone can actually show.
// Safe to run again: a file is rewritten only when the result is smaller and
// the picture is larger than its target size (or still a PNG sheet).
//
//   QA_MODULES=/path/with/node_modules node scripts/dev/optimize-images.mjs [--dry]
//   (needs `sharp`: npm i sharp — it is not a project dependency)
//
// What it does                                             why
//   chars/render/<hero>.webp  1024x1280 -> 640x800        menu portraits: at most ~200 CSS px wide on a phone
//   chars/anim/<hero>.png     -> .webp (same 3740x220)    2D fallback strips, only fetched when a 3D model fails
//   maps/<family>.webp        1920x1072 -> 1280 wide      world cards + title backdrop (never the in-match -bg art)
//   icons/icon-*.png          256-colour PNG              home-screen icons must stay PNG
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DRY = process.argv.includes('--dry');
let sharp;
for (const r of [process.env.QA_MODULES, root].filter(Boolean)) {
  try { sharp = (await import(pathToFileURL(createRequire(path.join(r, 'x.js')).resolve('sharp')).href)).default; break; } catch { /* next */ }
}
if (!sharp) throw new Error('sharp not found — npm i sharp somewhere and set QA_MODULES to that folder');

const pub = path.join(root, 'public');
const ls = (dir, re) => fs.readdirSync(path.join(pub, dir)).filter((f) => re.test(f)).map((f) => path.join(dir, f));
let before = 0, after = 0;
async function job(file, build, outFile = file) {
  const src = path.join(pub, file);
  const meta = await sharp(src).metadata();
  const pipeline = build(sharp(src), meta);
  if (!pipeline) return;
  const buf = await pipeline.toBuffer();
  const old = fs.statSync(src).size;
  if (buf.length >= old * 0.97 && outFile === file) return; // nothing to gain
  before += old; after += buf.length;
  console.log(`${file.padEnd(28)} ${meta.width}x${meta.height}  ${(old / 1024).toFixed(0).padStart(5)} kB -> ${(buf.length / 1024).toFixed(0).padStart(4)} kB  ${outFile !== file ? '-> ' + outFile : ''}`);
  if (DRY) return;
  fs.writeFileSync(path.join(pub, outFile), buf);
  if (outFile !== file) fs.unlinkSync(src);
}
for (const f of ls('chars/render', /\.webp$/)) await job(f, (s, m) => (m.width > 640 ? s.resize(640, 800, { fit: 'inside' }).webp({ quality: 82, alphaQuality: 90, effort: 6 }) : null));
for (const f of ls('chars/anim', /\.png$/)) await job(f, (s) => s.webp({ quality: 88, alphaQuality: 95, effort: 6 }), f.replace(/\.png$/, '.webp'));
for (const f of ls('maps', /^[a-z]+\.webp$/)) await job(f, (s, m) => (m.width > 1280 ? s.resize(1280).webp({ quality: 78, effort: 6 }) : null));
for (const f of ls('icons', /\.png$/)) await job(f, (s, m) => (fs.statSync(path.join(pub, f)).size / (m.width * m.height) < 0.6 ? null : s.png({ palette: true, quality: 90, compressionLevel: 9, effort: 10 })));
console.log(`total: ${(before / 1024).toFixed(0)} kB -> ${(after / 1024).toFixed(0)} kB${DRY ? ' (dry run, nothing written)' : ''}`);
