// Lists source files that nothing imports (dead code that still sits in the
// repo), and checks that developer-only folders did not end up in dist/.
// No browser needed.   node scripts/qa/unused.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = path.join(root, 'src');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk(src).filter((f) => /\.ts$/.test(f) && !/\.d\.ts$/.test(f));
const seen = new Set();
const visit = (f) => {
  if (seen.has(f) || !fs.existsSync(f)) return;
  seen.add(f);
  const code = fs.readFileSync(f, 'utf8');
  for (const m of code.matchAll(/(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]\s*\)|import\s*['"](\.[^'"]+)['"]/g)) {
    const spec = m[1] ?? m[2] ?? m[3];
    const base = path.resolve(path.dirname(f), spec);
    for (const cand of [base, base + '.ts', path.join(base, 'index.ts')]) if (fs.existsSync(cand) && fs.statSync(cand).isFile()) { visit(cand); break; }
  }
};
visit(path.join(src, 'main.ts'));
const dead = files.filter((f) => !seen.has(f)).map((f) => path.relative(root, f));
console.log(`${files.length} source files, ${seen.size} reachable from src/main.ts`);
console.log(dead.length ? 'NOT imported by the game:\n  ' + dead.join('\n  ') : 'no unused source files');

let bad = 0;
const dist = path.join(root, 'dist');
if (fs.existsSync(dist)) {
  const shipped = walk(dist).map((f) => path.relative(dist, f));
  const leaks = shipped.filter((f) => /^(assets-staging|scripts|docs|server|models-src)\//.test(f) || /shoot\./.test(f));
  console.log(leaks.length ? 'FAIL  developer files inside dist/:\n  ' + leaks.join('\n  ') : `PASS  dist/ contains no developer files (${shipped.length} files, ${(shipped.reduce((a, f) => a + fs.statSync(path.join(dist, f)).size, 0) / 1048576).toFixed(1)} MB)`);
  bad += leaks.length;
} else console.log('(dist/ not built — run `npm run build` to check what ships)');
process.exitCode = bad ? 1 : 0;
