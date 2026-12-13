import { describe, expect, it } from 'vitest';
import { memDb } from '../helpers.ts';
import { candidateAnnotations, candidateDigest } from '../../src/pipeline/run-summary.ts';

// MOCK DATA IS TEST-ONLY.
async function addAsset(db: Awaited<ReturnType<typeof memDb>>, id: string, name: string) {
  await db.run("INSERT INTO assets(id,asset_type,canonical_key,name,url,tags,first_seen_at,last_checked_at) VALUES (?,'repository',?,?,?,'[\"oss_rebirth\"]','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')", [id, id, name, `https://github.com/test/${name}`]);
}
async function addEval(db: Awaited<ReturnType<typeof memDb>>, id: string, score: number, band: string, at: string) {
  const breakdown = { criteria: [{ label: '現在の需要', points: 18, max: 20, reason: 'fixture' }, { label: '収益化', points: null, max: 10, reason: '未確認' }] };
  await db.run("INSERT INTO evaluations(asset_id,rubric,score,breakdown,evidence_confidence,band,hard_gates,gate_status,evaluator,evaluated_at) VALUES (?,'oss_v1',?,?,'high',?,?,'unknown','rules:v1',?)",
    [id, score, JSON.stringify(breakdown), band, JSON.stringify([{ gate: 'trademark', status: 'unknown', reason: '' }, { gate: 'copyright', status: 'pass', reason: '' }]), at]);
}

describe('candidate digest', () => {
  it('lists ranked assets by score, marks newly ranked ones, and escapes annotation text', async () => {
    const db = await memDb();
    await addAsset(db, 'A', 'old-favourite');
    await addAsset(db, 'B', 'risen');
    await addAsset(db, 'C', 'low-one');
    await addEval(db, 'A', 80, 'candidate', '2026-12-10T00:00:00Z');
    await addEval(db, 'B', 40, 'low', '2026-12-10T00:00:00Z');
    await addEval(db, 'B', 72, 'watch', '2026-12-13T00:00:00Z');
    await addEval(db, 'C', 30, 'low', '2026-12-13T00:00:00Z');
    const c = await candidateDigest(db, '2026-12-12T00:00:00Z');
    expect(c.map((x) => [x.name, x.isNew, x.prevBand])).toEqual([['old-favourite', false, null], ['risen', true, 'low']]);
    expect(c[0]!.openGates).toEqual(['trademark:unknown']);
    expect(c[0]!.unknowns).toEqual(['収益化']);
    const a = candidateAnnotations(c);
    expect(a).toHaveLength(2);
    expect(a[1]).toMatch(/^::notice title=ATLAS candidate 2::2\. \[NEW\] risen/);
    expect(a.every((l) => !l.includes('\n'))).toBe(true);
  });

  it('says so when nothing is ranked', async () => {
    expect(candidateAnnotations([])).toEqual(['::notice title=ATLAS candidates::候補帯（watch以上）の資産なし']);
  });
});
