import { defineConfig, type Plugin } from 'vite';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

// After the build, write a brotli (.br) and gzip (.gz) twin next to every text
// asset. The Node server (server/src/static.ts) sends the twin when the
// browser accepts it, so the 1 MB script travels as ~250 KB with no CPU cost
// per request. Static hosts that compress by themselves (GitHub Pages) simply
// ignore the extra files.
function precompress(): Plugin {
  const TEXT = new Set(['.js', '.css', '.html', '.svg', '.json', '.webmanifest', '.txt']);
  let outDir = 'dist';
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  return {
    name: 'bash-arena-precompress',
    apply: 'build',
    configResolved(cfg) { outDir = cfg.build.outDir; },
    closeBundle() {
      let n = 0, before = 0, after = 0;
      for (const file of walk(outDir)) {
        if (!TEXT.has(extname(file))) continue;
        const raw = readFileSync(file);
        if (raw.length < 1024) continue;
        const br = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
        const gz = gzipSync(raw, { level: 9 });
        writeFileSync(file + '.br', br);
        writeFileSync(file + '.gz', gz);
        n++; before += raw.length; after += br.length;
      }
      console.log(`precompressed ${n} text assets: ${(before / 1024).toFixed(0)} kB -> ${(after / 1024).toFixed(0)} kB brotli`);
    },
  };
}

export default defineConfig({
  base: './',
  server: { host: true, port: 5173 },
  // No source map in the published build: it was 4 MB of full source next to a
  // 1 MB script. `npm run build:debug` writes one for chasing a production bug.
  build: { target: 'es2021', outDir: 'dist', sourcemap: process.env.BA_SOURCEMAP === '1' },
  plugins: [precompress()],
});
