// Cloudflare Worker entry: static dashboard (Workers Static Assets) + /api over D1.
// Deployed only from the manual "Deploy dashboard" workflow (docs/OPERATIONS.md).
import { d1Db } from '../db/db.ts';
import { handleApi, withSecurityHeaders } from '../server/app.ts';

interface Env {
  DB: Parameters<typeof d1Db>[0];
  ASSETS: { fetch(req: Request): Promise<Response> };
  OWNER_EMAILS?: string;
  TEAM_DOMAIN?: string;
  POLICY_AUD?: string;
  ENVIRONMENT?: string;
  GITHUB_DISPATCH_TOKEN?: string;
  GITHUB_REPO?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, { ...env, db: d1Db(env.DB) });
    return withSecurityHeaders(await env.ASSETS.fetch(request));
  },
};
