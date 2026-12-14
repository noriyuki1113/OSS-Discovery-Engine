// WEB OPPORTUNITY ATLAS CLI
//   node --experimental-strip-types src/cli.ts <command> [--db data/atlas.db]
// commands: init | collect github|seeds|ventures|datasets|all | verify web | rebirth domains|sites | apply | evaluate | report | export | ventures | status | kill on|off
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openSqlite, migrate } from './db/sqlite.ts';
import { bootstrap, loadGithubConfig } from './pipeline/bootstrap.ts';
import { collectGithub } from './pipeline/collect-github.ts';
import { importSeeds } from './pipeline/import-seeds.ts';
import { evaluateAll } from './pipeline/evaluate.ts';
import { buildDailyReport, saveReport } from './pipeline/report.ts';
import { importVentures } from './pipeline/ventures.ts';
import { verifyWeb } from './pipeline/verify-web.ts';
import { domainRebirth } from './pipeline/domain-rebirth.ts';
import { siteRebirth } from './pipeline/site-rebirth.ts';
import { applyEngine } from './pipeline/apply.ts';
import { DAILY_STATEMENT_CAP, d1AsDb, d1Http, pullFromD1, pushToD1, settleDeepDives } from './sync/d1.ts';
import { broadcast, dailyMessage } from './core/notify.ts';
import { candidateAnnotations, candidateDigest, candidateMarkdown, dailyFacts, runSummary, summaryAnnotations, summaryMarkdown } from './pipeline/run-summary.ts';
import { appendFileSync } from 'node:fs';
import { collectDatasets, loadDatasetQueries } from './pipeline/collect-datasets.ts';
import { getSetting, runJob, setSetting } from './core/jobs.ts';
import { appendAudit } from './core/audit.ts';
import { dashboardSummary, listAssets, assetPassport, listSources, listImprovements, listVentures, toCsv } from './server/queries.ts';

const args = process.argv.slice(2);
const flag = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : def;
};
const dbPath = flag('db', process.env.ATLAS_DB ?? 'data/atlas.db');
const ROOT = new URL('..', import.meta.url).pathname;
const D1_DATABASE_ID = '0e51377c-eecb-48a2-9aec-0558f547ad95'; // web-opportunity-atlas (not a secret)

async function main() {
  const [cmd, sub] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1]?.startsWith('--')));
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = openSqlite(dbPath);
  await migrate(db);
  await bootstrap(db);
  const out = (o: unknown) => console.log(JSON.stringify(o, null, 2));

  switch (cmd) {
    case 'init':
      out({ ok: true, db: dbPath });
      break;
    case 'collect': {
      if (sub === 'github' || sub === 'all') {
        const cfg = loadGithubConfig();
        const max = Number(flag('max-enrich', String(cfg.enrich.maxRepos)));
        const status = await runJob(db, 'collect:github', async (ctx) => {
          const m = flag('mode', 'auto');
          const mode = m === 'git' || m === 'api' ? m : undefined;
          const r = await collectGithub(db, { ...cfg, enrich: { ...cfg.enrich, maxRepos: max } }, { token: process.env.GITHUB_TOKEN || undefined, log: (msg) => console.error(msg), mode });
          await ctx.log('info', JSON.stringify({ ...r, errors: r.errors.length }));
          out({ github: { ...r, errors: r.errors.slice(0, 20), errorCount: r.errors.length } });
        });
        console.error(`job collect:github -> ${status}`);
        if (status === 'failed' || status === 'dead') process.exitCode = 1;
      }
      if (sub === 'seeds' || sub === 'all') {
        const r = await importSeeds(db, { dir: join(ROOT, 'data/seeds'), snippetOnly: flag('snippet-only', 'true') !== 'false' });
        await appendAudit(db, 'pipeline', 'seeds.imported', null, { ...r, rejected: r.rejected.length });
        out({ seeds: r });
      }
      if (sub === 'ventures' || sub === 'all') out({ ventures: await importVentures(db, join(ROOT, 'config/ventures.json')) });
      if (sub === 'datasets') {
        const cfg = loadDatasetQueries(join(ROOT, 'config/dataset-queries.json'));
        const status = await runJob(db, 'collect:datasets', async (ctx) => {
          const r = await collectDatasets(db, cfg, { log: (m) => console.error(m) });
          await ctx.log('info', JSON.stringify({ ...r, errors: r.errors.length }));
          out({ datasets: { ...r, errors: r.errors.slice(0, 20), errorCount: r.errors.length } });
        });
        console.error(`job collect:datasets -> ${status}`);
        if (status === 'failed' || status === 'dead') process.exitCode = 1;
      }
      break;
    }
    case 'verify': {
      if (sub !== 'web') throw new Error('usage: verify web [--limit n]');
      const status = await runJob(db, 'verify:web', async (ctx) => {
        const r = await verifyWeb(db, { limit: Number(flag('limit', '120')), log: (m) => console.error(m) });
        await ctx.log('info', JSON.stringify({ ...r, errors: r.errors.length }));
        out({ verify: { ...r, errors: r.errors.slice(0, 20), errorCount: r.errors.length } });
      });
      console.error(`job verify:web -> ${status}`);
      if (status === 'failed' || status === 'dead') process.exitCode = 1;
      break;
    }
    case 'rebirth': {
      if (sub === 'sites') {
        const status = await runJob(db, 'rebirth:sites', async (ctx) => {
          const r = await siteRebirth(db, { archiveLimit: Number(flag('archive-limit', '40')), crawlLimit: Number(flag('crawl-limit', '10')), log: (m) => console.error(m) });
          await ctx.log('info', JSON.stringify({ ...r, errors: r.errors.length }));
          out({ sites: { ...r, errors: r.errors.slice(0, 20), errorCount: r.errors.length } });
          for (const x of r.rejected) console.log(`::warning title=SITE REBIRTH seed rejected::#${x.index} ${x.error}`);
        });
        console.error(`job rebirth:sites -> ${status}`);
        if (status === 'failed' || status === 'dead') process.exitCode = 1;
        break;
      }
      if (sub !== 'domains') throw new Error('usage: rebirth domains [--limit n] [--spam-limit n] | rebirth sites [--archive-limit n] [--crawl-limit n]');
      const status = await runJob(db, 'rebirth:domains', async (ctx) => {
        const r = await domainRebirth(db, { limit: Number(flag('limit', '150')), spamLimit: Number(flag('spam-limit', '15')), log: (m) => console.error(m) });
        await ctx.log('info', JSON.stringify({ ...r, errors: r.errors.length }));
        out({ rebirth: { ...r, errors: r.errors.slice(0, 20), errorCount: r.errors.length } });
        for (const c of r.changes) console.log(`::notice title=DOMAIN REBIRTH::${c.domain}: ${c.from} -> ${c.to}`);
      });
      console.error(`job rebirth:domains -> ${status}`);
      if (status === 'failed' || status === 'dead') process.exitCode = 1;
      break;
    }
    case 'evaluate':
      out(await evaluateAll(db, { reviewTop: Number(flag('review-top', '60')) }));
      break;
    case 'apply': {
      // APPLY ENGINE: rights ledger → improvement proposals / new-business drafts / Claude Code prompts (nothing is implemented)
      const status = await runJob(db, 'apply', async (ctx) => {
        const r = await applyEngine(db, { perProject: Number(flag('per-project', '10')) });
        await ctx.log('info', JSON.stringify(r));
        out({ apply: r });
      });
      console.error(`job apply -> ${status}`);
      if (status === 'failed' || status === 'dead') process.exitCode = 1;
      break;
    }
    case 'report': {
      const r = await buildDailyReport(db);
      await saveReport(db, 'daily', r.period, r.markdown, r.data);
      const file = join(ROOT, `data/reports/daily-${r.period}.md`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, r.markdown);
      console.log(r.markdown);
      break;
    }
    case 'export': {
      const dir = join(ROOT, flag('out', 'data/export'));
      mkdirSync(dir, { recursive: true });
      const summary = await dashboardSummary(db);
      const files: string[] = [];
      for (const t of ['website', 'business', 'repository', 'domain', 'dataset', 'acquisition']) {
        const items: Array<Record<string, unknown>> = [];
        for (let offset = 0; ; offset += 500) {
          const page = (await listAssets(db, { type: t, limit: 500, offset, status: undefined })).items;
          items.push(...page);
          if (page.length < 500) break;
        }
        const base = t === 'repository' ? 'repositories' : t === 'business' ? 'businesses' : `${t}s`;
        writeFileSync(join(dir, `${base}.json`), JSON.stringify(items, null, 1));
        writeFileSync(join(dir, `${base}.csv`), toCsv(items));
        files.push(`${base}.json`, `${base}.csv`);
      }
      // full passports of top candidates (evidence included) for review without the dashboard
      const top = (await listAssets(db, { sort: 'score', limit: 40 })).items;
      const passports = [];
      for (const a of top) passports.push(await assetPassport(db, String(a.id)));
      writeFileSync(join(dir, 'top-passports.json'), JSON.stringify(passports, (k, v) => (k === 'license_text' ? undefined : v), 1));
      writeFileSync(join(dir, 'sources.json'), JSON.stringify(await listSources(db), null, 1));
      writeFileSync(join(dir, 'improvements.json'), JSON.stringify(await listImprovements(db), null, 1));
      writeFileSync(join(dir, 'ventures.json'), JSON.stringify(await listVentures(db), null, 1));
      writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 1));
      out({ dir, files: [...files, 'top-passports.json', 'sources.json', 'improvements.json', 'ventures.json', 'summary.json'] });
      break;
    }
    case 'status':
      out({ kill_switch: (await getSetting(db, 'kill_switch')) ?? 'off', ...(await dashboardSummary(db)) });
      break;
    case 'summary': {
      // GitHub annotations + step summary for the daily workflow (measured DB counts only)
      const s = await runSummary(db, flag('since', new Date(Date.now() - 6 * 3600_000).toISOString()), process.env.ATLAS_DB_SOURCE ?? 'unknown');
      for (const l of summaryAnnotations(s)) console.log(l);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(s));
      break;
    }
    case 'candidates': {
      // top-ranked assets as annotations (max 10 notices per workflow step)
      const c = await candidateDigest(db, flag('since', new Date(Date.now() - 6 * 3600_000).toISOString()), Math.min(10, Number(flag('limit', '10'))));
      for (const l of candidateAnnotations(c)) console.log(l);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, candidateMarkdown(c));
      break;
    }
    case 'sync': {
      // Cloudflare D1 (dashboard) sync. Without credentials this is a no-op, so local runs and forks are unaffected.
      if (sub !== 'pull' && sub !== 'push') throw new Error('usage: sync pull|push');
      const token = process.env.CLOUDFLARE_API_TOKEN;
      const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
      const databaseId = process.env.ATLAS_D1_DATABASE_ID ?? D1_DATABASE_ID;
      if (!token || !accountId) {
        console.log('::notice title=ATLAS d1 sync::skipped (CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID not set)');
        break;
      }
      const d1 = d1Http({ accountId, databaseId, token });
      if (sub === 'pull') {
        const r = await pullFromD1(db, d1);
        await appendAudit(db, 'pipeline', 'd1.pulled', null, r);
        console.log(`::notice title=ATLAS d1 pull::settings=${r.settings} asset_decisions=${r.assetDecisions} deep_dives=${r.deepDives}`);
      } else {
        try {
          const dd = await settleDeepDives(db, d1);
          if (dd.ok + dd.failed + dd.waiting + dd.d1Updated > 0) console.log(`::notice title=ATLAS deep dives::done=${dd.ok} failed=${dd.failed} waiting=${dd.waiting} d1_updated=${dd.d1Updated}`);
        } catch (e) {
          console.log(`::warning title=ATLAS deep dives::${String(e).slice(0, 300)}`);
        }
        const r = await pushToD1(db, d1, { maxRows: Number(flag('max-rows', '10000')), dailyCap: Number(flag('daily-cap', String(DAILY_STATEMENT_CAP))) });
        await appendAudit(db, 'pipeline', 'd1.pushed', null, { upserts: r.upserts, deletes: r.deletes, requests: r.requests });
        const top = Object.entries(r.byTable).filter(([, n]) => n > 0).map(([t, n]) => `${t}=${n}`).join(' ');
        console.log(`::notice title=ATLAS d1 push::upserts=${r.upserts} deletes=${r.deletes} requests=${r.requests} today=${r.budget.used}/${r.budget.limit} ${top}`);
        if (r.deferred) console.log(`::warning title=ATLAS d1 budget::${r.deferred} rows deferred to a later day (daily cap ${r.budget.limit} statements, ~3 D1 rows written each; the free plan allows 100,000 rows/day shared by the whole account)`);
        if (r.skippedTables.length) console.log(`::warning title=ATLAS d1 push::not in D1 yet (run Deploy dashboard to apply migrations): ${r.skippedTables.join(', ')}`);
      }
      break;
    }
    case 'notify': {
      // Morning summary to the owner's subscribed devices (Web Push). Subscriptions and the VAPID key live in D1.
      if (sub !== 'daily') throw new Error('usage: notify daily --since <iso>');
      const token = process.env.CLOUDFLARE_API_TOKEN;
      const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
      if (!token || !accountId) {
        console.log('::notice title=ATLAS notify::skipped (CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID not set)');
        break;
      }
      const remote = d1AsDb(d1Http({ accountId, databaseId: process.env.ATLAS_D1_DATABASE_ID ?? D1_DATABASE_ID, token }));
      const pending = (await remote.get<{ n: number }>("SELECT COUNT(*) n FROM approvals WHERE status='pending'"))?.n ?? 0;
      const since = flag('since', new Date(Date.now() - 6 * 3600_000).toISOString());
      const msg = dailyMessage(await dailyFacts(db, since, pending));
      const r = await broadcast(remote, msg);
      await appendAudit(db, 'pipeline', 'notify.daily', null, { sent: r.sent, failed: r.failed, removed: r.removed });
      console.log(`::notice title=ATLAS notify::sent=${r.sent} failed=${r.failed} removed=${r.removed}${r.errors.length ? ` errors=${r.errors.slice(0, 3).join(' | ').replace(/[\r\n]/g, ' ')}` : ''}`);
      break;
    }
    case 'kill':
      if (sub !== 'on' && sub !== 'off') throw new Error('usage: kill on|off');
      await setSetting(db, 'kill_switch', sub, 'owner-cli');
      out({ kill_switch: sub });
      break;
    default:
      console.log('usage: atlas <init|collect github|collect seeds|collect ventures|collect datasets|collect all|verify web|evaluate|report|export|status|summary|candidates|sync pull|sync push|notify daily|kill on|off> [--db path]');
  }
  db.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
