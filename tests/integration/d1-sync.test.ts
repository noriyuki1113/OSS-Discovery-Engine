// D1 sync against a second SQLite database standing in for D1 (same migrations, same SQL dialect).
// MOCK DATA IS TEST-ONLY.
import { describe, expect, it } from 'vitest';
import { memDb } from '../helpers.ts';
import type { Db } from '../../src/db/db.ts';
import { pullFromD1, pushToD1, sqlLiteral, PUSH_TABLES, type D1Client } from '../../src/sync/d1.ts';
import { upsertAsset, addEvidence } from '../../src/db/store.ts';

function fakeD1(remote: Db): D1Client & { execCalls: number } {
  const c = {
    execCalls: 0,
    query: (sql: string, params: (string | number | null)[] = []) => remote.all(sql, params),
    async exec(statements: string[]) {
      c.execCalls++;
      await remote.exec(statements.join(';\n'));
    },
  };
  return c as D1Client & { execCalls: number };
}

async function seed(db: Db) {
  const a = await upsertAsset(db, { type: 'website', canonicalKey: 'https://fx.example/', name: "O'Brien <b>site</b>", url: 'https://fx.example/', tags: ['x'] }, '2026-12-01T00:00:00Z');
  await addEvidence(db, a.id, { evidence_type: 'official_page', period: 'current', claim: 'fixture', value: null, url: 'https://fx.example/', retrieved_at: '2026-12-01T00:00:00Z', confidence: 'high', claim_type: 'measured' });
  return a.id;
}

describe('D1 sync', () => {
  it('orders the small run-state tables immediately after sources, ahead of every bulk table', () => {
    const names = PUSH_TABLES.map((t) => t.name);
    // source_runs references sources(id), so sources must stay first; reports / cost_logs have no FK.
    // The three small tables must precede the bulk tables so the daily statement cap can only ever
    // defer bulk history, never the run state the dashboard's freshness labels depend on.
    expect(names.slice(0, 4)).toEqual(['sources', 'reports', 'source_runs', 'cost_logs']);
    for (const bulk of ['historical_evidence', 'license_records', 'evaluations', 'rights_records']) {
      expect(names.indexOf('cost_logs')).toBeLessThan(names.indexOf(bulk));
    }
  });

  it('escapes literals', () => {
    expect(sqlLiteral("a'b")).toBe("'a''b'");
    expect(sqlLiteral(null)).toBe('NULL');
    expect(sqlLiteral(3.5)).toBe('3.5');
    expect(sqlLiteral(Number.NaN)).toBe('NULL');
  });

  it('pushes only changed rows, never overwrites owner decisions, and propagates deletes', async () => {
    const local = await memDb();
    const remote = await memDb();
    const id = await seed(local);
    const d1 = fakeD1(remote);

    const r1 = await pushToD1(local, d1);
    expect(r1.byTable.assets).toBe(1);
    expect(r1.byTable.historical_evidence).toBe(1);
    expect((await remote.get<{ name: string }>('SELECT name FROM assets WHERE id=?', [id]))!.name).toBe("O'Brien <b>site</b>");

    // nothing changed -> nothing sent
    const before = d1.execCalls;
    const r2 = await pushToD1(local, d1);
    expect(r2.upserts).toBe(0);
    expect(d1.execCalls).toBe(before);

    // owner decides in the dashboard (D1); pipeline later changes the same asset locally
    await remote.run("UPDATE assets SET status='ON_HOLD', favorite=1 WHERE id=?", [id]);
    await local.run("UPDATE assets SET summary='new summary', status='EVALUATED' WHERE id=?", [id]);
    const r3 = await pushToD1(local, d1);
    expect(r3.byTable.assets).toBe(1);
    const a = await remote.get<{ status: string; favorite: number; summary: string }>('SELECT status, favorite, summary FROM assets WHERE id=?', [id]);
    expect(a).toEqual({ status: 'ON_HOLD', favorite: 1, summary: 'new summary' });

    // a row removed locally is removed remotely
    await local.run('DELETE FROM historical_evidence WHERE asset_id=?', [id]);
    const r4 = await pushToD1(local, d1);
    expect(r4.deletes).toBe(1);
    expect((await remote.get<{ n: number }>('SELECT COUNT(*) n FROM historical_evidence'))!.n).toBe(0);
  });

  it('never pushes dashboard-owned tables', async () => {
    const local = await memDb();
    const remote = await memDb();
    await local.run("INSERT INTO approvals(action,target,payload_hash,payload,necessity,cost,effect,risk,alternatives,status,requested_by,requested_at) VALUES ('merge_main','x','h','{}','n','c','e','r','a','pending','system','2026-12-01')");
    await remote.run("DELETE FROM settings WHERE key='kill_switch'");
    await pushToD1(local, fakeD1(remote));
    expect((await remote.get<{ n: number }>('SELECT COUNT(*) n FROM approvals'))!.n).toBe(0);
    expect(await remote.get("SELECT value FROM settings WHERE key='kill_switch'")).toBeNull();
  });

  it('skips tables the dashboard D1 does not have yet (migration not deployed) instead of failing the push', async () => {
    const local = await memDb();
    const remote = await memDb();
    const id = await seed(local);
    await local.run("INSERT INTO domain_rebirth(asset_id, domain) VALUES (?, 'fx.example')", [id]);
    await remote.exec('DROP TABLE domain_rebirth');
    const r = await pushToD1(local, fakeD1(remote));
    expect(r.skippedTables).toEqual(['domain_rebirth']);
    expect(r.byTable.assets).toBe(1);
  });

  it('skips a table whose remote copy lacks a column added by a newer migration', async () => {
    const local = await memDb();
    const remote = await memDb();
    await seed(local);
    await remote.exec('ALTER TABLE venture_proposals DROP COLUMN rights');
    const r = await pushToD1(local, fakeD1(remote));
    expect(r.skippedTables).toEqual(['venture_proposals']);
    expect(r.byTable.assets).toBe(1);
  });

  it('owner decisions on proposals win in D1 and come back to the local DB; engine states follow local', async () => {
    const local = await memDb();
    const remote = await memDb();
    const ins = (title: string) => local.run("INSERT INTO project_improvements(project_id,title,feature,priority,status,created_at,origin) VALUES ('katachi',?,'f',1,'proposed','2026-12-10','apply:v1')", [title]);
    const a = (await ins('TEST FIXTURE a')).lastId!;
    const b = (await ins('TEST FIXTURE b')).lastId!;
    await pushToD1(local, fakeD1(remote));
    await remote.run("UPDATE project_improvements SET status='rejected' WHERE id=?", [a]);
    await local.run("UPDATE project_improvements SET status='superseded', feature='g' WHERE id IN (?,?)", [a, b]);
    await pushToD1(local, fakeD1(remote));
    expect((await remote.all<{ status: string }>('SELECT status FROM project_improvements ORDER BY id')).map((r) => r.status)).toEqual(['rejected', 'superseded']);
    const r = await pullFromD1(local, fakeD1(remote));
    expect(r.proposalDecisions).toBe(1);
    expect((await local.get<{ status: string }>('SELECT status FROM project_improvements WHERE id=?', [a]))!.status).toBe('rejected');
  });

  it('a change only in a bookkeeping timestamp is not pushed; a real change carries the current timestamp', async () => {
    const local = await memDb();
    const remote = await memDb();
    const id = await seed(local);
    await pushToD1(local, fakeD1(remote));
    await local.run("UPDATE assets SET last_checked_at='2026-12-20T00:00:00Z' WHERE id=?", [id]);
    await local.run("UPDATE historical_evidence SET retrieved_at='2026-12-20T00:00:00Z' WHERE asset_id=?", [id]);
    expect((await pushToD1(local, fakeD1(remote))).upserts).toBe(0);
    await local.run("UPDATE assets SET summary='changed' WHERE id=?", [id]);
    expect((await pushToD1(local, fakeD1(remote))).byTable.assets).toBe(1);
    expect((await remote.get<{ last_checked_at: string }>('SELECT last_checked_at FROM assets WHERE id=?', [id]))!.last_checked_at).toBe('2026-12-20T00:00:00Z');
  });

  it('rows recorded with the old full-row hash are re-recorded without being pushed again', async () => {
    const local = await memDb();
    const remote = await memDb();
    const id = await seed(local);
    await pushToD1(local, fakeD1(remote));
    const { createHash } = await import('node:crypto');
    const { stableJson } = await import('../../src/core/util.ts');
    const row = (await local.get<Record<string, unknown>>('SELECT * FROM assets WHERE id=?', [id]))!;
    await local.run("UPDATE sync_state SET hash=? WHERE tbl='assets'", [createHash('sha256').update(stableJson(row)).digest('hex').slice(0, 32)]);
    expect((await pushToD1(local, fakeD1(remote))).upserts).toBe(0);
    expect((await pushToD1(local, fakeD1(remote))).upserts).toBe(0);
  });

  it('caps statements per UTC day across runs and defers the rest to the next day', async () => {
    const local = await memDb();
    const remote = await memDb();
    await seed(local);
    const day1 = new Date('2026-12-14T01:00:00Z');
    const r1 = await pushToD1(local, fakeD1(remote), { dailyCap: 4, now: day1 });
    expect(r1.upserts).toBe(4);
    expect(r1.deferred).toBeGreaterThan(0);
    const r2 = await pushToD1(local, fakeD1(remote), { dailyCap: 4, now: new Date('2026-12-14T20:00:00Z') }); // a second run the same day
    expect(r2.upserts).toBe(0);
    expect(r2.budget).toMatchObject({ day: '2026-12-14', used: 4 });
    const r3 = await pushToD1(local, fakeD1(remote), { dailyCap: 1000, now: new Date('2026-12-15T01:00:00Z') });
    expect(r3.upserts).toBeGreaterThan(0);
    expect(r3.deferred).toBe(0);
  });

  it('respects the row budget and continues on the next run', async () => {
    const local = await memDb();
    const remote = await memDb();
    await seed(local);
    const d1 = fakeD1(remote);
    const r1 = await pushToD1(local, d1, { maxRows: 5 });
    expect(r1.upserts).toBe(5);
    const r2 = await pushToD1(local, d1);
    expect(r2.upserts).toBeGreaterThan(0);
    const r3 = await pushToD1(local, d1);
    expect(r3.upserts).toBe(0);
  });

  it('pulls validated owner decisions and settings (newer side wins for settings)', async () => {
    const local = await memDb();
    const remote = await memDb();
    const id = await seed(local);
    await pushToD1(local, fakeD1(remote));
    await remote.run("UPDATE assets SET status='REJECTED', approval_state='rejected' WHERE id=?", [id]);
    await remote.run("INSERT INTO settings(key,value,updated_at) VALUES ('kill_switch','on','2999-01-01T00:00:00Z') ON CONFLICT(key) DO UPDATE SET value='on', updated_at='2999-01-01T00:00:00Z'");
    await remote.run("INSERT INTO settings(key,value,updated_at) VALUES ('budget_usd_month','DROP TABLE x','2999-01-01T00:00:00Z') ON CONFLICT(key) DO UPDATE SET value='DROP TABLE x', updated_at='2999-01-01T00:00:00Z'");
    const r = await pullFromD1(local, fakeD1(remote));
    expect(r.assetDecisions).toBe(1);
    expect((await local.get<{ status: string }>('SELECT status FROM assets WHERE id=?', [id]))!.status).toBe('REJECTED');
    expect((await local.get<{ value: string }>("SELECT value FROM settings WHERE key='kill_switch'"))!.value).toBe('on');
    expect((await local.get<{ value: string }>("SELECT value FROM settings WHERE key='budget_usd_month'"))?.value).not.toBe('DROP TABLE x');
  });
});

describe('morning notification from the daily run (D1 holds devices and the VAPID key)', () => {
  it('builds facts from the local DB and delivers through the D1 adapter', async () => {
    const { d1AsDb } = await import('../../src/sync/d1.ts');
    const { ensureVapid, broadcast, dailyMessage } = await import('../../src/core/notify.ts');
    const { dailyFacts } = await import('../../src/pipeline/run-summary.ts');
    const { createECDH } = await import('node:crypto');
    const { b64url } = await import('../../src/core/webpush.ts');
    const local = await memDb();
    const remote = await memDb();
    const d1 = d1AsDb(fakeD1(remote));
    await ensureVapid(remote); // created by the Worker when the owner subscribed
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    await remote.run("INSERT INTO push_subscriptions(endpoint,p256dh,auth,created_at) VALUES ('https://web.push.apple.com/dev-1',?,?,'2026-12-13T00:00:00Z')", [b64url(ua.getPublicKey()), b64url(crypto.getRandomValues(new Uint8Array(16)))]);
    await remote.run("INSERT INTO approvals(action,target,payload,payload_hash,necessity,cost,effect,risk,alternatives,requested_by,requested_at,status) VALUES ('send_email','x','{}','h','n','c','e','r','a','owner','2026-12-13T00:00:00Z','pending')");

    const id = await seed(local);
    await local.run("INSERT INTO evaluations(asset_id,rubric,score,breakdown,evidence_confidence,band,hard_gates,gate_status,evaluator,evaluated_at) VALUES (?,'web_v1',86,'{}','high','candidate','[]','unknown','rules:v1','2026-12-13T21:30:00Z')", [id]);
    const pending = (await d1.get<{ n: number }>("SELECT COUNT(*) n FROM approvals WHERE status='pending'"))!.n;
    const facts = await dailyFacts(local, '2026-12-13T21:05:00Z', pending);
    expect(facts).toMatchObject({ candidates: 1, newlyRanked: 1, pendingApprovals: 1, topScore: 86, killed: false });

    const urls: string[] = [];
    const r = await broadcast(d1, dailyMessage(facts), { fetchImpl: (async (u: string) => { urls.push(u); return new Response(null, { status: 201 }); }) as unknown as typeof fetch });
    expect(r).toMatchObject({ sent: 1, failed: 0, removed: 0 });
    expect(urls).toEqual(['https://web.push.apple.com/dev-1']);
    expect((await remote.get<{ last_success_at: string | null }>('SELECT last_success_at FROM push_subscriptions'))!.last_success_at).not.toBeNull();
  });
});
