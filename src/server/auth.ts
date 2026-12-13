// Owner authentication = Cloudflare Access JWT (Cf-Access-Jwt-Assertion) verified server-side
// (RS256 via WebCrypto; issuer, audience, exp/nbf, owner allow-list). Ported from development-os COMMAND CENTER.
// Local bypass works ONLY on loopback hosts, so a mis-set ENVIRONMENT in production cannot open the door.

export interface AuthEnv {
  OWNER_EMAILS?: string;
  TEAM_DOMAIN?: string;
  POLICY_AUD?: string;
  ENVIRONMENT?: string;
}
export type AuthResult = { ok: true; owner: string; via: string } | { ok: false; status: number; code: string };

interface Jwk { kid: string; kty: string; n: string; e: string }
let jwksCache: { at: number; url: string; keys: Jwk[] | null } = { at: 0, url: '', keys: null };
export const resetJwksCache = () => {
  jwksCache = { at: 0, url: '', keys: null };
};

const b64urlToBytes = (s: string): Uint8Array<ArrayBuffer> => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const parseJson = (s: string): Record<string, unknown> => JSON.parse(new TextDecoder().decode(b64urlToBytes(s))) as Record<string, unknown>;

export class AuthError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

async function fetchJwks(teamDomain: string, fetchImpl: typeof fetch, now: number, force: boolean): Promise<Jwk[]> {
  const url = `${teamDomain}/cdn-cgi/access/certs`;
  const age = now - jwksCache.at;
  if (jwksCache.keys && jwksCache.url === url && (force ? age < 60_000 : age < 600_000)) return jwksCache.keys;
  const r = await fetchImpl(url);
  if (!r.ok) throw new AuthError('jwks_unavailable');
  const j = (await r.json()) as { keys?: Jwk[] };
  jwksCache = { at: now, url, keys: j.keys ?? [] };
  return jwksCache.keys ?? [];
}

export async function verifyAccessJwt(token: string, o: { teamDomain?: string; aud?: string; jwks?: Jwk[]; fetchImpl?: typeof fetch; now?: number }): Promise<Record<string, unknown>> {
  if (!o.teamDomain || !o.aud) throw new AuthError('server_misconfigured');
  const now = o.now ?? Date.now();
  const parts = token.split('.');
  if (parts.length !== 3) throw new AuthError('malformed');
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = parseJson(parts[0]!);
    payload = parseJson(parts[1]!);
  } catch {
    throw new AuthError('malformed');
  }
  if (header.alg !== 'RS256') throw new AuthError('bad_alg');
  const fetchImpl = o.fetchImpl ?? fetch;
  let keys = o.jwks ?? (await fetchJwks(o.teamDomain, fetchImpl, now, false));
  let jwk = keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
  if (!jwk && !o.jwks) {
    keys = await fetchJwks(o.teamDomain, fetchImpl, now, true);
    jwk = keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
  }
  if (!jwk) throw new AuthError('unknown_kid');
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]!), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new AuthError('bad_signature');
  const sec = Math.floor(now / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < sec - 30) throw new AuthError('expired');
  if (typeof payload.nbf === 'number' && payload.nbf > sec + 30) throw new AuthError('not_yet_valid');
  if (payload.iss !== o.teamDomain) throw new AuthError('bad_issuer');
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(o.aud)) throw new AuthError('bad_audience');
  return payload;
}

const isLoopback = (h: string) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h);

export async function authenticate(request: Request, env: AuthEnv, deps: { jwks?: Jwk[]; fetchImpl?: typeof fetch; now?: number } = {}): Promise<AuthResult> {
  const owners = String(env.OWNER_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!owners.length) return { ok: false, status: 503, code: 'owner_not_configured' };
  const host = new URL(request.url).host;
  if (env.ENVIRONMENT === 'local') {
    if (!isLoopback(host)) return { ok: false, status: 403, code: 'local_bypass_on_public_host' };
    return { ok: true, owner: owners[0]!, via: 'local-dev' };
  }
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return { ok: false, status: 401, code: 'no_access_token' };
  try {
    const p = await verifyAccessJwt(token, { teamDomain: env.TEAM_DOMAIN, aud: env.POLICY_AUD, ...deps });
    const email = String(p.email ?? '').toLowerCase();
    if (!email) return { ok: false, status: 403, code: 'not_a_user_token' };
    if (!owners.includes(email)) return { ok: false, status: 403, code: 'not_owner' };
    return { ok: true, owner: email, via: 'cloudflare-access' };
  } catch (e) {
    const code = e instanceof AuthError ? e.code : 'invalid_token';
    return { ok: false, status: code === 'server_misconfigured' ? 503 : 401, code };
  }
}

/** CSRF: state-changing calls need same-origin Origin AND a custom header (forces a CORS preflight). */
export function csrfOk(request: Request): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return true;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    if (new URL(origin).host !== new URL(request.url).host) return false;
  } catch {
    return false;
  }
  return request.headers.get('x-atlas-csrf') === '1';
}
