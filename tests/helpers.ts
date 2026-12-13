// Test helpers. MOCK DATA IS TEST-ONLY: fixtures below are synthetic and are never written to data/.
import { openSqlite, migrate } from '../src/db/sqlite.ts';
import { bootstrap } from '../src/pipeline/bootstrap.ts';
import type { GhSearchItem } from '../src/collectors/github.ts';

export async function memDb() {
  const db = openSqlite(':memory:');
  await migrate(db);
  await bootstrap(db);
  return db;
}

export function fakeRepo(id: number, o: Partial<GhSearchItem> = {}): GhSearchItem {
  return {
    id, full_name: `test-owner/repo-${id}`, html_url: `https://github.com/test-owner/repo-${id}`, description: 'TEST FIXTURE self-hosted design palette tool',
    owner: { login: 'test-owner', type: 'User' }, stargazers_count: 1000 + id, forks_count: 50, watchers_count: 1000, open_issues_count: 40, language: 'TypeScript',
    topics: ['design', 'self-hosted'], created_at: '2018-01-01T00:00:00Z', pushed_at: '2023-01-01T00:00:00Z', updated_at: '2023-01-01T00:00:00Z',
    archived: false, disabled: false, fork: false, homepage: null, size: 2000, default_branch: 'main', license: { spdx_id: 'MIT', key: 'mit' }, ...o,
  };
}

type Handler = (url: string) => { status: number; body: unknown; headers?: Record<string, string> } | undefined;

/** fetch stub routing by URL substring; records calls. */
export function stubFetch(handler: Handler) {
  const calls: string[] = [];
  const fn = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    const r = handler(url) ?? { status: 404, body: { message: 'Not Found' } };
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } });
  }) as typeof fetch;
  return { fn, calls };
}

export const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
export const noSleep = async () => {};
