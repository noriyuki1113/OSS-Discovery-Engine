// Polite HTTP client: identifies itself, honours rate limits (429 / GitHub secondary limits / Retry-After),
// retries transient errors with exponential backoff, enforces a per-run request budget, and never follows
// instructions from response bodies (bodies are returned as data only).
import { backoffMs, sleep } from '../core/util.ts';

export const USER_AGENT = 'web-opportunity-atlas/0.1 (private research; respects robots & rate limits)';

export class HttpError extends Error {
  readonly status: number;
  readonly url: string;
  constructor(status: number, url: string, msg: string) {
    super(msg);
    this.status = status;
    this.url = url;
  }
}
export class RequestBudgetError extends Error {}

export interface HttpClientOptions {
  maxRequests?: number; // per-run budget
  maxRetries?: number;
  minIntervalMs?: number; // per-client politeness delay
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** base delay for retrying network errors (default 1000 ms, exponential) */
  retryBaseMs?: number;
}

export class HttpClient {
  requests = 0;
  private last = 0;
  private readonly opts: Required<Omit<HttpClientOptions, 'headers'>> & { headers: Record<string, string> };

  constructor(opts: HttpClientOptions = {}) {
    this.opts = {
      maxRequests: opts.maxRequests ?? 500,
      maxRetries: opts.maxRetries ?? 4,
      minIntervalMs: opts.minIntervalMs ?? 0,
      headers: opts.headers ?? {},
      fetchImpl: opts.fetchImpl ?? ((...a) => fetch(...a)),
      sleepImpl: opts.sleepImpl ?? sleep,
      timeoutMs: opts.timeoutMs ?? 20_000,
      retryBaseMs: opts.retryBaseMs ?? 1000,
    };
  }

  async request(url: string, init: { headers?: Record<string, string>; accept404?: boolean; method?: 'GET' | 'POST'; body?: string } = {}): Promise<{ status: number; headers: Headers; body: string }> {
    for (let attempt = 0; ; attempt++) {
      if (this.requests >= this.opts.maxRequests) throw new RequestBudgetError(`request budget exhausted (${this.opts.maxRequests})`);
      const wait = this.last + this.opts.minIntervalMs - Date.now();
      if (wait > 0) await this.opts.sleepImpl(wait);
      this.last = Date.now();
      this.requests++;
      let res: Response;
      try {
        res = await this.opts.fetchImpl(url, {
          headers: { 'user-agent': USER_AGENT, ...this.opts.headers, ...init.headers },
          ...(init.method === 'POST' ? { method: 'POST', body: init.body ?? '' } : {}),
          signal: AbortSignal.timeout(this.opts.timeoutMs),
          redirect: 'follow',
        });
      } catch (e) {
        if (attempt >= this.opts.maxRetries) throw new HttpError(0, url, `network error: ${String(e)}`);
        await this.opts.sleepImpl(backoffMs(attempt, this.opts.retryBaseMs));
        continue;
      }
      const body = await res.text();
      if (res.ok || (init.accept404 && res.status === 404)) return { status: res.status, headers: res.headers, body };

      const remaining = res.headers.get('x-ratelimit-remaining');
      const retryAfter = Number(res.headers.get('retry-after'));
      const isRateLimited = res.status === 429 || (res.status === 403 && (remaining === '0' || /rate limit/i.test(body)));
      const transient = isRateLimited || res.status >= 500;
      if (!transient || attempt >= this.opts.maxRetries) throw new HttpError(res.status, url, `HTTP ${res.status} ${url}: ${body.slice(0, 200)}`);
      let delay = backoffMs(attempt, 2000);
      if (Number.isFinite(retryAfter) && retryAfter > 0) delay = retryAfter * 1000;
      else if (remaining === '0') {
        const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
        if (reset) delay = Math.max(1000, reset - Date.now() + 1000);
      }
      if (delay > 15 * 60_000) throw new HttpError(res.status, url, `rate limited until ${new Date(Date.now() + delay).toISOString()} (not waiting)`);
      await this.opts.sleepImpl(delay);
    }
  }

  async json<T>(url: string, init: { headers?: Record<string, string>; accept404?: boolean } = {}): Promise<{ status: number; headers: Headers; data: T | null }> {
    const r = await this.request(url, init);
    if (r.status === 404) return { status: 404, headers: r.headers, data: null };
    return { status: r.status, headers: r.headers, data: JSON.parse(r.body) as T };
  }
}
