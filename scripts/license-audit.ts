// Dependency license audit: walks node_modules/*/package.json of installed packages and rejects
// licenses outside the allowlist (see docs/LICENSE_POLICY.md). Dev-only tools are reported separately.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ALLOW = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'CC0-1.0', 'Unlicense', 'BlueOak-1.0.0', 'Python-2.0', 'CC-BY-4.0', 'MIT-0', 'WTFPL']);
const REVIEW_OK: Record<string, string> = {
  // packages with license expressions that we've reviewed; keep this list short and justified
};

function licOf(pkg: { license?: unknown; licenses?: unknown }): string {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license && typeof pkg.license === 'object' && 'type' in pkg.license) return String((pkg.license as { type: unknown }).type);
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l: { type?: string }) => l.type ?? '?').join(' OR ');
  return 'UNKNOWN';
}
function ok(expr: string): boolean {
  const e = expr.replace(/[()]/g, '').trim();
  if (ALLOW.has(e)) return true;
  if (/ OR /.test(e)) return e.split(/ OR /).some((x) => ALLOW.has(x.trim()));
  if (/ AND /.test(e)) return e.split(/ AND /).every((x) => ALLOW.has(x.trim()));
  return false;
}

const root = 'node_modules';
const seen = new Map<string, string>();
function walk(dir: string): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const p = join(dir, name);
    if (name.startsWith('@')) { walk(p); continue; }
    const pj = join(p, 'package.json');
    if (existsSync(pj)) {
      try {
        const pkg = JSON.parse(readFileSync(pj, 'utf8'));
        if (pkg.name && pkg.version) seen.set(`${pkg.name}@${pkg.version}`, licOf(pkg));
      } catch { /* ignore */ }
    }
    walk(join(p, 'node_modules'));
  }
}
walk(root);
const prodDeps = Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).dependencies ?? {});
const bad: string[] = [];
for (const [id, lic] of seen) {
  const name = id.slice(0, id.lastIndexOf('@'));
  if (ok(lic) || REVIEW_OK[name]) continue;
  bad.push(`${id}: ${lic}${prodDeps.includes(name) ? ' (RUNTIME)' : ' (dev)'}`);
}
const runtimeBad = bad.filter((b) => b.includes('RUNTIME'));
console.log(`license audit: ${seen.size} packages scanned, ${bad.length} need review (${runtimeBad.length} runtime)`);
for (const b of bad) console.log('  review:', b);
if (runtimeBad.length) process.exit(1);
