// Cloudflare Worker entry: static dashboard (Workers Static Assets) + /api over D1.
// NOT DEPLOYED. Deployment, D1 creation and Access setup are owner-approval-gated (docs/OPERATIONS.md).
import { d1Db } from '../db/db.ts';
import { handleApi, withSecurityHeaders } from '../server/app.ts';

interface Env {
  DB: Parameters<typeof d1Db>[0];
  ASSETS: { fetch(req: Request): Promise<Response> };
  OWNER_EMAILS?: string;
  TEAM_DOMAIN?: string;
  POLICY_AUD?: string;
  ENVIRONMENT?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, { ...env, db: d1Db(env.DB) });
    return withSecurityHeaders(await env.ASSETS.fetch(request));
  },
};
