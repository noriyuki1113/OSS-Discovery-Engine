// Web Push crypto checked against an independent implementation (node:crypto), not against itself.
import { describe, expect, it } from 'vitest';
import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from 'node:crypto';
import { b64url, encryptPayload, fromB64url, generateVapidKeys, validateSubscription, vapidAuthorization } from '../../src/core/webpush.ts';
import { dailyMessage } from '../../src/core/notify.ts';

const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, len: number) => {
  const prk = createHmac('sha256', salt).update(ikm).digest();
  return createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len);
};

function browserSide() {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  return { ua, auth, sub: { endpoint: 'https://web.push.apple.com/QXYZ-test', p256dh: b64url(ua.getPublicKey()), auth: b64url(auth) } };
}

/** RFC 8291 decryption as a user agent would do it */
function decrypt(body: Uint8Array, ua: ReturnType<typeof createECDH>, auth: Buffer): string {
  const b = Buffer.from(body);
  const salt = b.subarray(0, 16);
  expect(b.readUInt32BE(16)).toBe(4096);
  const idlen = b[20]!;
  const asPublic = b.subarray(21, 21 + idlen);
  const ct = b.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  expect(pt[pt.length - 1]).toBe(2); // last-record delimiter
  return pt.subarray(0, pt.length - 1).toString('utf8');
}

describe('Web Push (RFC 8291 / RFC 8292)', () => {
  it('encrypts a payload that a user agent can decrypt', async () => {
    const { ua, auth, sub } = browserSide();
    const msg = JSON.stringify({ title: 'ATLAS 朝のまとめ', body: '検討候補以上 9件' });
    const body = await encryptPayload(sub, new TextEncoder().encode(msg));
    expect(decrypt(body, ua, auth)).toBe(msg);
  });

  it('signs a VAPID JWT for the push service origin that verifies with the public key', async () => {
    const keys = await generateVapidKeys();
    const now = Date.UTC(2026, 11, 13);
    const h = await vapidAuthorization('https://web.push.apple.com/QXYZ-test', keys, 'https://atlas.example', now);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
    expect(m[4]).toBe(keys.publicKey);
    const claims = JSON.parse(Buffer.from(fromB64url(m[2]!)).toString());
    expect(claims).toEqual({ aud: 'https://web.push.apple.com', exp: now / 1000 + 12 * 3600, sub: 'https://atlas.example' });
    const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: keys.privateJwk.x!, y: keys.privateJwk.y! }, format: 'jwk' });
    expect(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(fromB64url(m[3]!)))).toBe(true);
    expect(fromB64url(keys.publicKey)).toHaveLength(65);
  });

  it('accepts only official push services and well-formed keys', () => {
    const { sub } = browserSide();
    const keys = { p256dh: sub.p256dh, auth: sub.auth };
    expect(validateSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }).endpoint).toBe('https://fcm.googleapis.com/fcm/send/abc');
    expect(validateSubscription({ endpoint: 'https://wns2-par02p.notify.windows.com/w/?token=x', keys }).endpoint).toMatch(/notify\.windows\.com/);
    for (const endpoint of ['http://web.push.apple.com/x', 'https://evil.example/x', 'https://web.push.apple.com.evil.example/x', 'https://web.push.apple.com:8443/x', 'https://user@web.push.apple.com/x', 'https://169.254.169.254/latest']) {
      expect(() => validateSubscription({ endpoint, keys }), endpoint).toThrow();
    }
    expect(() => validateSubscription({ endpoint: sub.endpoint, keys: { ...keys, auth: 'short' } })).toThrow(/auth/);
    expect(() => validateSubscription({ endpoint: sub.endpoint, keys: { ...keys, p256dh: b64url(new Uint8Array(65)) } })).toThrow(/p256dh/);
  });

  it('morning message reports measured counts only', () => {
    const m = dailyMessage({ ranked: 140, candidates: 9, newlyRanked: 2, topName: 'louislam/uptime-kuma', topScore: 85, pendingApprovals: 1, failedSources: ['rdap'], deepDivesDone: 1, killed: false });
    expect(m.title).toBe('ATLAS 朝のまとめ');
    expect(m.body).toBe('検討候補以上 9件・新たに上位入り 2件・承認待ち 1件・優先再調査 完了1件・取得失敗: rdap\n1位: louislam/uptime-kuma（85点）');
    expect(m.url).toBe('/candidates');
    expect(m.badge).toBe(1);
    expect(dailyMessage({ ranked: 0, candidates: 0, newlyRanked: 0, topName: null, topScore: null, pendingApprovals: 0, failedSources: [], deepDivesDone: 0, killed: true }).title).toBe('ATLAS 停止中');
  });
});
