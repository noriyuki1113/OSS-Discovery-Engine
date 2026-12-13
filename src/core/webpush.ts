// Web Push without dependencies (WebCrypto only, so the same code runs in Node 22 and in the Cloudflare Worker).
//  * payload encryption: RFC 8291 (aes128gcm, RFC 8188 single record)
//  * sender authentication: RFC 8292 VAPID (ES256 JWT)
// Subscriptions are only accepted for the browsers' official push services (no arbitrary URLs: no SSRF).

const enc = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;

export const b64url = (b: ArrayBuffer | Uint8Array): string => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const fromB64url = (s: string): Uint8Array<ArrayBuffer> => {
  const t = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const u = new Uint8Array(t.length);
  for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i);
  return u;
};
const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const k = await subtle().importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', k, data));
}

// ------------------------------------------------------------------ subscriptions
/** Official push services of Safari/iOS, Chrome/Android/Edge, Firefox and Windows. */
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];

export interface PushSubscriptionInput { endpoint: string; p256dh: string; auth: string }

export function validateSubscription(v: unknown): PushSubscriptionInput {
  const o = (v ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof o.endpoint !== 'string' || o.endpoint.length > 1000) throw new Error('bad endpoint');
  const u = new URL(o.endpoint);
  if (u.protocol !== 'https:' || u.port || u.username || u.password || !PUSH_HOSTS.some((re) => re.test(u.hostname))) throw new Error('endpoint is not a known push service');
  const p256dh = o.keys?.p256dh;
  const auth = o.keys?.auth;
  if (typeof p256dh !== 'string' || !/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || fromB64url(p256dh).length !== 65 || fromB64url(p256dh)[0] !== 4) throw new Error('bad p256dh');
  if (typeof auth !== 'string' || !/^[A-Za-z0-9_-]{16,32}$/.test(auth) || fromB64url(auth).length !== 16) throw new Error('bad auth');
  return { endpoint: u.href, p256dh, auth };
}

// ------------------------------------------------------------------ VAPID
export interface VapidKeys { publicKey: string; privateJwk: JsonWebKey }

export async function generateVapidKeys(): Promise<VapidKeys> {
  const kp = (await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { publicKey: b64url(await subtle().exportKey('raw', kp.publicKey)), privateJwk: await subtle().exportKey('jwk', kp.privateKey) };
}

export function parseVapid(json: string | null | undefined): VapidKeys | null {
  try {
    const v = JSON.parse(json ?? '') as Partial<VapidKeys>;
    return typeof v.publicKey === 'string' && v.privateJwk && typeof v.privateJwk === 'object' && v.privateJwk.kty === 'EC' && typeof v.privateJwk.d === 'string' ? (v as VapidKeys) : null;
  } catch {
    return null;
  }
}

/** `Authorization: vapid t=<jwt>, k=<public key>` for one push service origin. */
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): Promise<string> {
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const key = await subtle().importKey('jwk', keys.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${claims}`)); // raw r||s (JOSE format)
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${keys.publicKey}`;
}

// ------------------------------------------------------------------ RFC 8291 encryption
export async function encryptPayload(sub: PushSubscriptionInput, plaintext: Uint8Array<ArrayBuffer>, opts: { salt?: Uint8Array<ArrayBuffer>; asKeys?: CryptoKeyPair } = {}): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublic = fromB64url(sub.p256dh);
  const authSecret = fromB64url(sub.auth);
  const as = opts.asKeys ?? ((await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair);
  const asPublic = new Uint8Array(await subtle().exportKey('raw', as.publicKey));
  const uaKey = await subtle().importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  // IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" || 0x00 || ua_public || as_public, 32)
  const prkKey = await hmac(authSecret, shared);
  const ikm = (await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])))).slice(0, 32);
  const salt = opts.salt ?? globalThis.crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await subtle().importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const record = concat(plaintext, new Uint8Array([2])); // last record, no padding
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce }, key, record));
  const rs = new Uint8Array([0, 0, 0x10, 0]); // 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

// ------------------------------------------------------------------ send
export interface PushMessage { title: string; body: string; url?: string; tag?: string; badge?: number }
export type SendOutcome = { ok: true; status: number } | { ok: false; status: number; gone: boolean; error: string };

export async function sendPush(sub: PushSubscriptionInput, msg: PushMessage, keys: VapidKeys, opts: { subject: string; fetchImpl?: typeof fetch; ttl?: number; now?: number }): Promise<SendOutcome> {
  validateSubscription({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }); // re-check stored rows
  const body = await encryptPayload(sub, enc.encode(JSON.stringify(msg)));
  try {
    const r = await (opts.fetchImpl ?? fetch)(sub.endpoint, {
      method: 'POST',
      headers: { authorization: await vapidAuthorization(sub.endpoint, keys, opts.subject, opts.now), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(opts.ttl ?? 86400), urgency: 'normal', topic: (msg.tag ?? 'atlas').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'atlas' },
      body,
      // never follow a redirect with the VAPID token ('error' is not supported by the Workers runtime)
      redirect: 'manual',
    });
    if (r.status >= 200 && r.status < 300) return { ok: true, status: r.status };
    if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400)) return { ok: false, status: r.status, gone: false, error: `redirect refused (HTTP ${r.status})` };
    const text = (await r.text().catch(() => '')).slice(0, 200);
    return { ok: false, status: r.status, gone: r.status === 404 || r.status === 410, error: `HTTP ${r.status} ${text}`.trim() };
  } catch (e) {
    return { ok: false, status: 0, gone: false, error: String(e).slice(0, 200) };
  }
}
