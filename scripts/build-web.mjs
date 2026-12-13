// Bundles the dashboard into dist/web (static assets for Workers Static Assets / dev server).
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const out = 'dist/web';
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/icons`, { recursive: true });
await build({ entryPoints: ['src/web/app.ts'], bundle: true, format: 'esm', target: 'es2022', minify: true, sourcemap: false, outfile: `${out}/app.js`, legalComments: 'none' });
const STATIC = ['index.html', 'offline.html', 'styles.css', 'manifest.webmanifest', 'icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'];
for (const f of STATIC) cpSync(`src/web/${f}`, `${out}/${f}`);
// service-worker version = hash of everything it caches, so a deploy that changes the shell installs a new worker
const hash = createHash('sha256');
for (const f of ['app.js', ...STATIC]) hash.update(readFileSync(`${out}/${f}`));
hash.update(readFileSync('src/web/sw.js'));
const version = hash.digest('hex').slice(0, 12);
writeFileSync(`${out}/sw.js`, readFileSync('src/web/sw.js', 'utf8').replace("const VERSION = '__BUILD__';", `const VERSION = '${version}';`));
console.log('built', out, 'sw', version);
