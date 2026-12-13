// Builds the E2E database. GitHub data here is a TEST FIXTURE (owner "test-owner", description "TEST FIXTURE ...")
// and is written only to test-results/, never to data/. Seed files under data/seeds are real research records.
import { mkdirSync, rmSync } from 'node:fs';
import { openSqlite, migrate } from '../src/db/sqlite.ts';
import { bootstrap } from '../src/pipeline/bootstrap.ts';
import { collectGithub } from '../src/pipeline/collect-github.ts';
import { importSeeds } from '../src/pipeline/import-seeds.ts';
import { importVentures } from '../src/pipeline/ventures.ts';
import { evaluateAll } from '../src/pipeline/evaluate.ts';
import { buildDailyReport, saveReport } from '../src/pipeline/report.ts';
import { HttpClient } from '../src/collectors/http.ts';
import { fakeRepo, stubFetch, b64 } from '../tests/helpers.ts';

const file = process.argv[2] ?? '.e2e/atlas.db';
mkdirSync(".e2e", { recursive: true });
for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true });
const db = openSqlite(file);
await migrate(db);
await bootstrap(db);
const s = stubFetch((url) => {
  if (url.includes('/search/repositories')) return { status: 200, body: { total_count: 3, items: [fakeRepo(1), fakeRepo(2, { archived: true }), fakeRepo(3, { pushed_at: '2026-11-01T00:00:00Z' })] } };
  if (url.endsWith('/license')) return { status: 200, body: { path: 'LICENSE', content: b64('MIT License'), license: { spdx_id: 'MIT' } } };
  if (url.endsWith('/readme')) return { status: 200, body: { content: b64('# TEST FIXTURE\nLooking for new maintainers.') } };
  if (url.includes('/commits')) return { status: 200, body: [{ commit: { committer: { date: '2023-01-01T00:00:00Z' } } }] };
  if (url.includes('/issues')) return { status: 200, body: [{}, {}, {}] };
  return { status: 200, body: [] };
});
const now = new Date();
await collectGithub(db, { queries: [{ id: 'fx', label: 'fixture', q: 'fixture', purpose: 'oss_rebirth' }], enrich: { maxRepos: 5, minStars: 100 } }, { http: new HttpClient({ fetchImpl: s.fn, sleepImpl: async () => {}, headers: {} }), now });
await importSeeds(db, { dir: 'data/seeds', snippetOnly: true });
await importVentures(db, 'config/ventures.json');
await evaluateAll(db, { now });
const rep = await buildDailyReport(db, now);
await saveReport(db, 'daily', rep.period, rep.markdown, rep.data);
console.log('e2e db ready:', file);
