// Minimal secret scanner for tracked files (CI gate). Fails on likely credentials.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const PATTERNS = [
  ['GitHub token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
  ['OpenAI-style key', /\bsk-[A-Za-z0-9]{32,}\b/],
  ['Cloudflare API token assignment', /CLOUDFLARE_API_TOKEN\s*[=:]\s*['"]?[A-Za-z0-9_-]{30,}/],
  ['Private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Slack token', /\bxox[abpors]-[A-Za-z0-9-]{10,}\b/],
];

let files;
try {
  files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(Boolean);
} catch {
  console.error('git ls-files failed'); process.exit(2);
}
const hits = [];
for (const f of files) {
  if (f.startsWith('node_modules/') || f === 'package-lock.json') continue;
  let st; try { st = statSync(f); } catch { continue; }
  if (!st.isFile() || st.size > 5_000_000) continue;
  const text = readFileSync(f, 'utf8');
  if (text.includes('\u0000')) continue;
  for (const [name, re] of PATTERNS) if (re.test(text)) hits.push(`${f}: ${name}`);
}
if (hits.length) { console.error('Possible secrets found:\n' + hits.join('\n')); process.exit(1); }
console.log(`secret scan: ${files.length} files, no findings`);
