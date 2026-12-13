// Bundles the dashboard into dist/web (static assets for Workers Static Assets / dev server).
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
const out = 'dist/web';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({ entryPoints: ['src/web/app.ts'], bundle: true, format: 'esm', target: 'es2022', minify: true, sourcemap: false, outfile: `${out}/app.js`, legalComments: 'none' });
for (const f of ['index.html', 'styles.css', 'sw.js', 'manifest.webmanifest', 'icon.svg']) cpSync(`src/web/${f}`, `${out}/${f}`);
console.log('built', out);
