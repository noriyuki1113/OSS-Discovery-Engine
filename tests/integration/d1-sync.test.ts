// D1 sync against a second SQLite database standing in for D1 (same migrations, same SQL dialect).
// MOCK DATA IS TEST-ONLY.
import { describe, expect, it } from 'vitest';
import { memDb } from '../helpers.ts';
import type { Db } from '../../src/db/db.ts';
import { pullFromD1, pushToD1, sqlLiteral, type D1Client } from '../../src/sync/d1.ts';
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
