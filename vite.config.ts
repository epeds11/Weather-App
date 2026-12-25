import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Writes sw.js with the exact list of built files, so the app opens offline after one visit. */
function serviceWorker(): Plugin {
  return {
    name: 'service-worker', apply: 'build',
    closeBundle() {
      const dist = join(import.meta.dirname, 'dist');
      const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name !== 'sw.js' && !f.name.endsWith('.map') && !/(zips|stations|normals)$/.test(f.parentPath))
        .map((f) => relative(dist, join(f.parentPath, f.name)).split(sep).join('/')).sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(join(dist, f)));
      const urls = files.map((f) => './' + f.replace(/(^|\/)index\.html$/, '$1'));
      writeFileSync(join(dist, 'sw.js'), readFileSync(join(import.meta.dirname, 'sw-template.js'), 'utf8')
        .replace('__VERSION__', hash.digest('hex').slice(0, 12)).replace('__FILES__', JSON.stringify(urls)));
    },
  };
}

export default defineConfig({
  base: './', // works whatever the repository is called
  build: { target: 'es2022', chunkSizeWarningLimit: 1500, rollupOptions: { input: ['index.html', 'android/index.html', 'iphone/index.html'] } },
  worker: { format: 'es' },
  plugins: [serviceWorker()],
});
