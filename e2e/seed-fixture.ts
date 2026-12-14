// Builds the E2E database. GitHub data here is a TEST FIXTURE (owner "test-owner", description "TEST FIXTURE ...")
// and is written only to test-results/, never to data/. Seed files under data/seeds are real research records.
import { mkdirSync, rmSync } from 'node:fs';
import { openSqlite, migrate } from '../src/db/sqlite.ts';
import { bootstrap } from '../src/pipeline/bootstrap.ts';
import { collectGithub } from '../src/pipeline/collect-github.ts';
import { importSeeds } from '../src/pipeline/import-seeds.ts';
import { importVentures } from '../src/pipeline/ventures.ts';
import { evaluateAll } from '../src/pipeline/evaluate.ts';
import { domainRebirth } from '../src/pipeline/domain-rebirth.ts';
import { siteRebirth } from '../src/pipeline/site-rebirth.ts';
import { buildDailyReport, saveReport } from '../src/pipeline/report.ts';
import { applyEngine } from '../src/pipeline/apply.ts';
import { HttpClient } from '../src/collectors/http.ts';
import { fakeRepo, stubFetch, b64 } from '../tests/helpers.ts';

const file = process.argv[2] ?? '.e2e/atlas.db';
mkdirSync(".e2e", { recursive: true });
for (const s of ['', '-wal', '-shm']) rmSync(file + s, { force: true });
const db = openSqlite(file);
await migrate(db);
await bootstrap(db);
const s = stubFetch((url) => {
  if (url.includes('/search/repositories')) return { status: 200, body: { total_count: 3, items: [fakeRepo(1), fakeRepo(2, { archived: true, homepage: 'https://test-fixture-tool.example' }), fakeRepo(3, { pushed_at: '2026-11-01T00:00:00Z' })] } };
  if (url.endsWith('/license')) return { status: 200, body: { path: 'LICENSE', content: b64('MIT License'), license: { spdx_id: 'MIT' } } };
  if (url.endsWith('/readme')) return { status: 200, body: { content: b64('# TEST FIXTURE\nLooking for new maintainers.') } };
  if (url.includes('/commits')) return { status: 200, body: [{ commit: { committer: { date: '2023-01-01T00:00:00Z' } } }] };
  if (url.includes('/issues')) return { status: 200, body: [{}, {}, {}] };
  return { status: 200, body: [] };
});
const now = new Date();
await collectGithub(db, { queries: [{ id: 'fx', label: 'fixture', q: 'fixture', purpose: 'oss_rebirth' }], enrich: { maxRepos: 5, minStars: 100 } }, { http: new HttpClient({ fetchImpl: s.fn, sleepImpl: async () => {}, headers: {} }), now });
// DOMAIN REBIRTH: synthetic RDAP / Wayback / price answers for the fixture repository's (reserved .example) domain.
// Runs before the real seed records are imported, so no real domain ever gets a synthetic status.
await evaluateAll(db, { now });
const net = stubFetch((url) => {
  if (url.startsWith('https://data.iana.org/')) return { status: 200, body: { services: [[['example'], ['https://rdap.fixture/']]] } };
  if (url.startsWith('https://api.porkbun.com/')) return { status: 200, body: { status: 'SUCCESS', pricing: { example: { registration: '9.50', renewal: '10.50' } } } };
  if (url.includes('rdap.org/domain/')) return { status: 200, body: { status: ['pending delete'], events: [{ eventAction: 'expiration', eventDate: '2026-10-01T00:00:00Z' }], entities: [] } };
  if (url.includes('fl=timestamp,statuscode')) return { status: 200, body: [['timestamp', 'statuscode'], ['20160101000000', '200'], ['20190101000000', '200'], ['20220101000000', '200']] };
  if (url.includes('fl=timestamp,original')) return { status: 200, body: [['timestamp', 'original'], ['20160101000000', 'http://test-fixture-tool.example/'], ['20220101000000', 'http://test-fixture-tool.example/']] };
  if (url.includes('id_/')) return { status: 200, body: '<html lang="en"><title>TEST FIXTURE tool</title><a href="https://github.com/test-owner/repo-2">source</a></html>' };
  return { status: 404, body: {} };
});
const rc = () => new HttpClient({ fetchImpl: net.fn, sleepImpl: async () => {}, maxRetries: 0, headers: {} });
await domainRebirth(db, { http: { rdap: rc(), wayback: rc(), iana: rc(), price: rc() }, now });
await importSeeds(db, { dir: 'data/seeds', snippetOnly: true });
// FULL WEBSITE REBIRTH: researched seeds + cross-match; no archive requests (never write fake coverage for real sites)
await siteRebirth(db, { http: { wayback: rc(), commoncrawl: rc() }, now, archiveLimit: 0, crawlLimit: 0 });
await importVentures(db, 'config/ventures.json');
await evaluateAll(db, { now });
await applyEngine(db, { now });
const rep = await buildDailyReport(db, now);
await saveReport(db, 'daily', rep.period, rep.markdown, rep.data);
console.log('e2e db ready:', file);
