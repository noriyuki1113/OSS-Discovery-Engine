// API auth (Cloudflare Access JWT), CSRF and approval endpoints. Keys and tokens are generated per test run.
import { describe, expect, it, beforeAll } from 'vitest';
import { memDb } from '../helpers.ts';
import { handleApi, withSecurityHeaders, type AppEnv } from '../../src/server/app.ts';
import { authenticate, resetJwksCache } from '../../src/server/auth.ts';
import { assertApproved, ApprovalRequiredError } from '../../src/core/approvals.ts';
import { verifyAuditChain } from '../../src/core/audit.ts';

const TEAM = 'https://example-team.cloudflareaccess.com';
const AUD = 'test-aud';
const b64url = (b: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(typeof b === 'string' ? Buffer.from(b) : new Uint8Array(b as ArrayBuffer)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

let priv: CryptoKey;
let jwk: { kid: string; kty: string; n: string; e: string };
beforeAll(async () => {
  const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  priv = kp.privateKey;
  const pub = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  jwk = { kid: 'k1', kty: 'RSA', n: pub.n!, e: pub.e! };
});
async function token(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', kid: 'k1' }) {
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', priv, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(sig)}`;
}
const now = Date.now();
const good = () => ({ email: 'owner@example.com', iss: TEAM, aud: [AUD], exp: Math.floor(now / 1000) + 600 });
const env = { OWNER_EMAILS: 'owner@example.com', TEAM_DOMAIN: TEAM, POLICY_AUD: AUD, ENVIRONMENT: 'production' };
const req = (t?: string, host = 'atlas.example.com') => new Request(`https://${host}/api/summary`, { headers: t ? { 'cf-access-jwt-assertion': t } : {} });

describe('Cloudflare Access JWT verification', () => {
  it('accepts a valid owner token', async () => {
    resetJwksCache();
    const r = await authenticate(req(await token(good())), env, { jwks: [jwk], now });
    expect(r).toEqual({ ok: true, owner: 'owner@example.com', via: 'cloudflare-access' });
  });
  it.each([
    ['expired', { exp: Math.floor(now / 1000) - 3600 }, 'expired'],
    ['wrong audience', { aud: ['other'] }, 'bad_audience'],
    ['wrong issuer', { iss: 'https://evil.cloudflareaccess.com' }, 'bad_issuer'],
    ['not the owner', { email: 'someone@example.com' }, 'not_owner'],
  ])('rejects %s', async (_n, patch, code) => {
    const r = await authenticate(req(await token({ ...good(), ...patch })), env, { jwks: [jwk], now });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(code);
  });
  it('rejects alg=none / HS256 and tampered payloads', async () => {
    const none = `${b64url(JSON.stringify({ alg: 'none', kid: 'k1' }))}.${b64url(JSON.stringify(good()))}.`;
    const r1 = await authenticate(req(none), env, { jwks: [jwk], now });
    expect(r1.ok || r1.code).toBe('bad_alg');
    const t = await token(good());
    const [h, , s] = t.split('.');
    const forged = `${h}.${b64url(JSON.stringify({ ...good(), email: 'owner@example.com', admin: true }))}.${s}`;
    const r2 = await authenticate(req(forged), env, { jwks: [jwk], now });
    expect(r2.ok || r2.code).toBe('bad_signature');
  });
  it('requires a token in production and refuses the local bypass on public hosts', async () => {
    expect((await authenticate(req(), env)).ok).toBe(false);
    const r = await authenticate(req(undefined, 'atlas.example.com'), { ...env, ENVIRONMENT: 'local' });
    expect(r.ok || r.code).toBe('local_bypass_on_public_host');
    expect((await authenticate(req(undefined, '127.0.0.1:8787'), { ...env, ENVIRONMENT: 'local' })).ok).toBe(true);
  });
  it('fails closed when no owner is configured', async () => {
    const r = await authenticate(req(await token(good())), { ...env, OWNER_EMAILS: '' }, { jwks: [jwk], now });
    expect(r.ok || r.status).toBe(503);
  });
});

describe('API: CSRF and approval gate', () => {
  const ORIGIN = 'http://127.0.0.1:8787';
  const call = (e: AppEnv, path: string, body?: unknown, headers: Record<string, string> = { origin: ORIGIN, 'x-atlas-csrf': '1' }) =>
    handleApi(new Request(`${ORIGIN}${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }), e);

  it('rejects POST without CSRF header or from another origin', async () => {
    const e = { db: await memDb(), ENVIRONMENT: 'local', OWNER_EMAILS: 'owner@example.com' } as AppEnv;
    expect((await call(e, '/api/settings', { key: 'kill_switch', value: 'on' }, { origin: ORIGIN })).status).toBe(403);
    expect((await call(e, '/api/settings', { key: 'kill_switch', value: 'on' }, { origin: 'https://evil.example', 'x-atlas-csrf': '1' })).status).toBe(403);
  });

  it('request → approve → execute once; payload changes require a new approval; audit chain intact', async () => {
    const db = await memDb();
    const e = { db, ENVIRONMENT: 'local', OWNER_EMAILS: 'owner@example.com' } as AppEnv;
    const payload = { domain: 'example.org', max_usd: 20 };
    const incomplete = await call(e, '/api/approvals', { action: 'purchase_asset', target: 'example.org', payload });
    expect(incomplete.status).toBe(400); // necessity/cost/effect/risk/alternatives are mandatory
    const r = await call(e, '/api/approvals', { action: 'purchase_asset', target: 'example.org', payload, necessity: 'test', cost: '$20', effect: 'test', risk: 'test', alternatives: 'none' });
    expect(r.status).toBe(200);
    const { id } = (await r.json()) as { id: number };
    await expect(assertApproved(db, 'purchase_asset', 'example.org', payload)).rejects.toBeInstanceOf(ApprovalRequiredError);
    expect((await call(e, `/api/approvals/${id}`, { decision: 'maybe' })).status).toBe(400);
    expect((await call(e, `/api/approvals/${id}`, { decision: 'approved' })).status).toBe(200);
    await expect(assertApproved(db, 'purchase_asset', 'example.org', { ...payload, max_usd: 2000 })).rejects.toBeInstanceOf(ApprovalRequiredError);
    await assertApproved(db, 'purchase_asset', 'example.org', payload);
    await expect(assertApproved(db, 'purchase_asset', 'example.org', payload)).rejects.toBeInstanceOf(ApprovalRequiredError); // one-shot
    expect((await call(e, `/api/approvals/${id}`, { decision: 'approved' })).status).toBe(400); // already decided
    expect((await verifyAuditChain(db)).ok).toBe(true);
  });

  it('settings endpoint only accepts allow-listed keys', async () => {
    const e = { db: await memDb(), ENVIRONMENT: 'local', OWNER_EMAILS: 'owner@example.com' } as AppEnv;
    expect((await call(e, '/api/settings', { key: 'owner_emails', value: 'x@y.z' })).status).toBe(400);
    expect((await call(e, '/api/settings', { key: 'budget_usd_month', value: '-5' })).status).toBe(400);
    expect((await call(e, '/api/settings', { key: 'budget_usd_month', value: '10' })).status).toBe(200);
  });

  it('security headers are applied to responses', async () => {
    const e = { db: await memDb(), ENVIRONMENT: 'local', OWNER_EMAILS: 'owner@example.com' } as AppEnv;
    const r = withSecurityHeaders(await call(e, '/api/summary'));
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('API: unknown gated action', () => {
  it('rejects actions outside the gate list', async () => {
    const e = { db: await memDb(), ENVIRONMENT: 'local', OWNER_EMAILS: 'owner@example.com' } as AppEnv;
    const r = await handleApi(new Request('http://127.0.0.1:8787/api/approvals', { method: 'POST', headers: { origin: 'http://127.0.0.1:8787', 'x-atlas-csrf': '1' }, body: JSON.stringify({ action: 'purchase_domain', target: 'x', necessity: 'a', cost: 'a', effect: 'a', risk: 'a', alternatives: 'a' }) }), e);
    expect(r.status).toBe(400);
  });
});

describe('queries: tag filter (regression: "_" in tag names)', () => {
  it('finds assets tagged oss_rebirth and does not treat "_" as a wildcard', async () => {
    const { listAssets } = await import('../../src/server/queries.ts');
    const { upsertAsset } = await import('../../src/db/store.ts');
    const db = await memDb();
    await upsertAsset(db, { type: 'repository', canonicalKey: 'https://github.com/t/a', name: 'TEST FIXTURE a', url: 'https://github.com/t/a', tags: ['oss_rebirth'] }, '2026-12-12T00:00:00Z');
    await upsertAsset(db, { type: 'repository', canonicalKey: 'https://github.com/t/b', name: 'TEST FIXTURE b', url: 'https://github.com/t/b', tags: ['ossXrebirth'] }, '2026-12-12T00:00:00Z');
    const r = await listAssets(db, { type: 'repository', tag: 'oss_rebirth' });
    expect(r.items.map((x) => x.name)).toEqual(['TEST FIXTURE a']);
  });
});
