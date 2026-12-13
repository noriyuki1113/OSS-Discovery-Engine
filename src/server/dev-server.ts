// Local server (Node 22+): serves the built dashboard (dist/web) and the API over node:sqlite.
// Auth: ENVIRONMENT=local bypass works only on loopback hosts (see auth.ts).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { openSqlite, migrate } from '../db/sqlite.ts';
import { bootstrap } from '../pipeline/bootstrap.ts';
import { handleApi, withSecurityHeaders } from './app.ts';

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '127.0.0.1';
const DB = process.env.ATLAS_DB ?? 'data/atlas.db';
const WEB = new URL('../../dist/web/', import.meta.url).pathname;
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };

const db = openSqlite(DB);
await migrate(db);
await bootstrap(db);
const env = { db, ENVIRONMENT: process.env.ENVIRONMENT ?? 'local', OWNER_EMAILS: process.env.OWNER_EMAILS ?? 'owner@localhost', TEAM_DOMAIN: process.env.TEAM_DOMAIN, POLICY_AUD: process.env.POLICY_AUD, GITHUB_DISPATCH_TOKEN: process.env.GITHUB_DISPATCH_TOKEN, GITHUB_REPO: process.env.GITHUB_REPO };

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${HOST}:${PORT}`}`);
  let response: Response;
  if (url.pathname.startsWith('/api/')) {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : Buffer.concat(chunks);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    response = await handleApi(new Request(url, { method: req.method, headers, body }), env);
  } else {
    // mimic Workers Static Assets html_handling "auto-trailing-slash": /page.html -> 307 /page, /page serves page.html
    if (/\/[^/]+\.html$/.test(url.pathname) && !url.pathname.endsWith('/index.html')) {
      res.writeHead(307, { location: url.pathname.slice(0, -5) + url.search });
      res.end();
      return;
    }
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    let file = join(WEB, rel === '/' ? 'index.html' : rel);
    if (!extname(file) && existsSync(`${file}.html`)) file = `${file}.html`;
    if (!file.startsWith(WEB) || !extname(file)) file = join(WEB, 'index.html');
    try {
      const data = await readFile(file);
      response = withSecurityHeaders(new Response(data, { headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=300' } }));
    } catch {
      response = new Response('not found', { status: 404 });
    }
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(PORT, HOST, () => console.log(`ATLAS dashboard: http://${HOST}:${PORT}  (db: ${DB})`));
