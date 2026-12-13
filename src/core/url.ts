// URL canonicalization for de-duplication.
const TRACKING = /^(utm_|ref$|ref_src$|fbclid$|gclid$|mc_|_hs|igshid$|source$)/i;

export function canonicalUrl(input: string): string {
  let u: URL;
  try {
    u = new URL(input.trim().includes('://') ? input.trim() : `https://${input.trim()}`);
  } catch {
    return input.trim().toLowerCase();
  }
  u.protocol = 'https:';
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  u.hash = '';
  u.port = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  let path = u.pathname.replace(/\/+/g, '/').replace(/\/(index\.html?)?$/i, '');
  if (u.hostname === 'github.com') path = path.toLowerCase();
  const qs = u.searchParams.toString();
  return `https://${u.hostname}${path}${qs ? `?${qs}` : ''}`;
}

export function registrableHost(input: string): string {
  try {
    return new URL(input.includes('://') ? input : `https://${input}`).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return input.toLowerCase();
  }
}

/** Only http(s) URLs are ever rendered as links in the dashboard (no javascript:, data: ...). */
export function isSafeHttpUrl(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}
