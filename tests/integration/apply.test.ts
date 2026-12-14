// APPLY engine + rights ledger. MOCK DATA IS TEST-ONLY: every asset below is a synthetic fixture.
import { describe, expect, it } from 'vitest';
import { memDb } from '../helpers.ts';
import type { Db } from '../../src/db/db.ts';
import { upsertAsset } from '../../src/db/store.ts';
import { datasetRights, repoRights, siteRights, useModeOf } from '../../src/core/rights.ts';
import { applyScore, keywordHits, ventureDraft, type Candidate } from '../../src/core/apply.ts';
import { applyEngine } from '../../src/pipeline/apply.ts';

const AT = '2026-12-10T00:00:00Z';

async function dataset(db: Db, key: string, name: string, commercialUse: string, o: { license?: string; domain?: string } = {}) {
  const a = await upsertAsset(db, { type: 'dataset', canonicalKey: `https://data.test/${key}`, name, url: `https://data.test/${key}`, tags: [] }, AT);
  await db.run('INSERT INTO datasets(asset_id, domain, license, license_url, commercial_use, attribution_required, has_api) VALUES (?,?,?,?,?,?,1)',
    [a.id, o.domain ?? 'design', o.license ?? 'CC-BY-4.0', `https://data.test/${key}/license`, commercialUse, 1]);
  return a.id;
}

async function website(db: Db, key: string, name: string, summary: string) {
  const a = await upsertAsset(db, { type: 'website', canonicalKey: `https://site.test/${key}`, name, url: `https://site.test/${key}`, tags: [], summary }, AT);
  await db.run("INSERT INTO websites(asset_id, features, revenue_model) VALUES (?, ?, '[\"subscription\",\"unknown\"]')", [a.id, JSON.stringify(['palette export'])]);
  return a.id;
}

describe('rights rules', () => {
  const repo = { url: 'https://github.com/t/r', spdx: 'MIT', category: 'permissive' as const, licensePath: 'LICENSE', hasFullText: true, checkedAt: AT, scopeNote: null };
  it('records code, image and trademark separately; permissive code is usable only with the full text', () => {
    const r = repoRights(repo);
    expect(r.map((x) => x.kind)).toEqual(['code', 'image', 'trademark']);
    expect(r[0]).toMatchObject({ status: 'allowed', sourceUrl: 'https://github.com/t/r/blob/HEAD/LICENSE', checkedAt: AT });
    expect(r[1]!.status).toBe('unknown'); // images are never assumed to share the code licence
    expect(repoRights({ ...repo, hasFullText: false })[0]!.status).toBe('conditional');
  });
  it('maps licences to use modes; unknown or prohibited rights are excluded', () => {
    expect(useModeOf(repoRights(repo), 'repository')).toBe('reuse');
    expect(useModeOf(repoRights({ ...repo, category: 'network_copyleft', spdx: 'AGPL-3.0' }), 'repository')).toBe('reuse_with_conditions');
    expect(useModeOf(repoRights({ ...repo, category: 'source_available', spdx: 'BUSL-1.1' }), 'repository')).toBe('reference_only');
    expect(useModeOf(repoRights({ ...repo, category: 'none', spdx: null }), 'repository')).toBe('excluded');
    const ds = { url: 'https://d.test', license: 'CC-BY-SA-4.0', licenseUrl: null, redistribution: null, attributionRequired: true, checkedAt: AT };
    expect(useModeOf(datasetRights({ ...ds, commercialUse: 'allowed_with_conditions' }), 'dataset')).toBe('reuse_with_conditions');
    expect(datasetRights({ ...ds, commercialUse: 'allowed_with_conditions' })[0]!.conditions).toMatch(/出典表示.*継承/);
    expect(useModeOf(datasetRights({ ...ds, commercialUse: 'unclear' }), 'dataset')).toBe('excluded');
    expect(useModeOf(datasetRights({ ...ds, commercialUse: 'prohibited' }), 'dataset')).toBe('excluded');
    // another company's site is studied, never copied
    expect(useModeOf(siteRights('https://x.test'), 'website')).toBe('reference_only');
    expect(useModeOf([], 'dataset')).toBe('excluded');
  });
});

describe('apply rules', () => {
  const cand = (o: Partial<Candidate>): Candidate => ({ id: 'ATL-DAT-0000000000', type: 'dataset', name: 'x', url: null, summary: null, text: 'color palette data', score: null, measured: null, band: 'unrated', confidence: 'insufficient', useMode: 'reuse', rights: [], license: 'CC0', stars: null, features: [], revenueModel: [], lesson: null, domain: 'design', hasApi: true, ...o });
  const katachi = { id: 'katachi', name: 'KATACHI', url: null, repo: null, priority: 1, keywords: ['color', 'palette', 'art'] };
  it('matches whole words only and never uses excluded assets', () => {
    expect(keywordHits('start a smart chart', ['art'])).toEqual([]);
    expect(applyScore(katachi, cand({ useMode: 'excluded' }))).toBeNull();
    const m = applyScore(katachi, cand({}))!;
    expect(m.parts.map((p) => p.points)).toEqual([28, 8, 20]);
  });
  it('drafts a venture only from commercially usable data, marked unverified', () => {
    expect(ventureDraft(cand({ useMode: 'reference_only' }), null)).toBeNull();
    const v = ventureDraft(cand({}), null)!;
    expect(v.customer).toMatch(/^未検証/);
    expect(Object.values(v.checklist).filter((c) => c.ok === null).length).toBeGreaterThan(4);
  });
});

describe('APPLY engine', () => {
  it('writes proposals with rights and a Claude Code prompt, skips rights-unknown assets, keeps owner decisions, supersedes stale ones', async () => {
    const db = await memDb();
    const ok = await dataset(db, 'pal', 'Open Color Palette Archive', 'allowed');
    const unclear = await dataset(db, 'unc', 'Mystery Color Palette Dump', 'unclear');
    const site = await website(db, 'cool', 'Palette Studio', 'color palette generator with subscription');
    await dataset(db, 'wx', 'Weather Station Records', 'allowed', { domain: 'science' });

    const r = await applyEngine(db, { now: new Date(AT) });
    expect(r.rights).toBeGreaterThan(0);
    // an unchanged rights record is not rewritten (no new timestamp = nothing to send to the dashboard D1)
    await applyEngine(db, { now: new Date('2026-12-10T12:00:00Z') });
    expect((await db.get<{ n: number }>("SELECT COUNT(*) n FROM rights_records WHERE updated_at <> ?", [AT]))!.n).toBe(0);
    const props = await db.all<{ id: number; title: string; source_assets: string; status: string; claude_code_prompt: string; rights: string; origin: string }>("SELECT * FROM project_improvements WHERE project_id='katachi' AND origin='apply:v1'");
    const used = props.flatMap((p) => JSON.parse(p.source_assets) as string[]);
    expect(used).toContain(ok);
    expect(used).toContain(site);
    expect(used).not.toContain(unclear); // 権利不明の資産は利用しない
    const sp = props.find((p) => JSON.parse(p.source_assets)[0] === site)!;
    expect(sp.title).toMatch(/^事業モデル研究/);
    expect(sp.claude_code_prompt).toMatch(/複製/);
    expect(sp.claude_code_prompt).not.toMatch(/unknown/);
    const dp = props.find((p) => JSON.parse(p.source_assets)[0] === ok)!;
    expect(JSON.parse(dp.rights).useMode).toBe('reuse');
    expect(dp.claude_code_prompt).toContain('https://data.test/pal/license');

    // the unused, commercially usable dataset becomes an unverified draft
    const v = await db.all<{ title: string; status: string; based_on_assets: string }>("SELECT * FROM venture_proposals WHERE origin='apply:v1'");
    expect(v.some((x) => x.title.includes('Weather Station Records') && x.status === 'draft')).toBe(true);
    expect(v.some((x) => x.title.includes('Mystery'))).toBe(false);

    // owner decisions survive a rerun; an asset the owner rejected is no longer proposed
    await db.run("UPDATE project_improvements SET status='rejected', feature='owner kept' WHERE id=?", [sp.id]);
    await db.run("UPDATE assets SET status='REJECTED' WHERE id=?", [ok]);
    await applyEngine(db, { now: new Date('2026-12-11T00:00:00Z') });
    expect(await db.get("SELECT status, feature FROM project_improvements WHERE id=?", [sp.id])).toEqual({ status: 'rejected', feature: 'owner kept' });
    expect((await db.get<{ status: string }>('SELECT status FROM project_improvements WHERE id=?', [dp.id]))!.status).toBe('superseded');
  });
});
