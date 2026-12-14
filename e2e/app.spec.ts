import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const PAGES = ['/dashboard', '/radar', '/websites', '/businesses', '/acquisitions', '/domains', '/repositories', '/oss-rebirth', '/domain-rebirth', '/site-rebirth', '/datasets', '/portfolio', '/evolution', '/reports', '/approvals', '/sources', '/audit', '/settings', '/compare', '/menu', '/automation', '/candidates', '/new?since=2026-01-01T00:00:00Z'];

async function noHorizontalScroll(page: Page) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(sw, 'page must not scroll horizontally').toBeLessThanOrEqual(cw + 1);
}

test('every route renders a heading without errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  for (const p of PAGES) {
    await page.goto(p);
    await expect(page.locator('main h1').first()).toBeVisible();
    await expect(page.locator('main h1').first()).not.toHaveText('読み込みに失敗しました');
    await noHorizontalScroll(page);
  }
  expect(errors).toEqual([]);
});

test('dashboard distinguishes held evaluations and has no padding', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: '全体状況' })).toBeVisible();
  await expect(page.locator('body')).toContainText('保留');
});

test('repository list: search, filter, open passport, favourite', async ({ page }) => {
  await page.goto('/repositories');
  const search = page.getByRole('searchbox', { name: '検索' });
  await search.fill('repo-2');
  await search.press('Enter');
  const first = page.locator('main a[href^="/asset/"]').first();
  await expect(first).toContainText('repo-2');
  await first.click();
  await expect(page.locator('main h1')).toContainText('test-owner/repo-2');
  await expect(page.locator('main')).toContainText('証拠');
  const fav = page.getByRole('button', { name: /保存/ }).first();
  await fav.click();
  await expect(page.locator('.toast[role="status"]').first()).toBeVisible();
});

test('approvals page states that AI cannot approve', async ({ page }) => {
  await page.goto('/approvals');
  await expect(page.locator('main')).toContainText('AIは承認できません');
});

test('API refuses state changes without CSRF header', async ({ request }) => {
  const r = await request.post('/api/settings', { data: { key: 'kill_switch', value: 'on' } });
  expect(r.status()).toBe(403);
});

test('API refuses non-allowlisted settings and accepts kill switch with CSRF', async ({ request, baseURL }) => {
  const h = { 'x-atlas-csrf': '1', origin: baseURL!, 'content-type': 'application/json' };
  const bad = await request.post('/api/settings', { headers: h, data: { key: 'owner_emails', value: 'evil@example.com' } });
  expect(bad.status()).toBe(400);
  const ok = await request.post('/api/settings', { headers: h, data: { key: 'kill_switch', value: 'on' } });
  expect(ok.status()).toBe(200);
  const st = await (await request.get('/api/settings')).json();
  expect(st.settings.find((x: { key: string }) => x.key === 'kill_switch').value).toBe('on');
  await request.post('/api/settings', { headers: h, data: { key: 'kill_switch', value: 'off' } });
});

test('accessibility: no serious/critical axe violations on key pages', async ({ page }) => {
  // the workflow-run list comes from GitHub; mock it so the populated state is always audited
  await page.route('**/api/automation/runs', (r) => r.fulfill({ json: { items: [{ id: 1, status: 'completed', conclusion: 'success', event: 'schedule', created_at: '2026-12-12T21:05:00Z', html_url: 'https://github.com/x/y/actions/runs/1' }] } }));
  for (const p of ['/dashboard', '/evolution', '/businesses', '/repositories', '/oss-rebirth', '/domain-rebirth', '/site-rebirth', '/approvals', '/settings', '/menu', '/automation']) {
    await page.goto(p);
    if (p === '/automation') await expect(page.getByRole('link', { name: 'GitHubで開く' })).toBeVisible();
    await expect(page.locator('main h1').first()).toBeVisible();
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
    const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => `${p}: ${v.id} (${v.nodes.length})`)).toEqual([]);
  }
});

test('export endpoints return JSON and CSV', async ({ request }) => {
  const j = await request.get('/api/export.json?type=repository');
  expect(j.ok()).toBeTruthy();
  const c = await request.get('/api/export.csv?type=repository');
  expect(c.headers()['content-type']).toContain('text/csv');
});

test('OSS rebirth list shows tagged candidates; "more" hidden when everything is shown', async ({ page }) => {
  await page.goto('/oss-rebirth');
  await expect(page.locator('main a[href^="/asset/"]').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'さらに表示' })).toBeHidden();
});

test('PWA: manifest, PNG icons, versioned service worker, offline page', async ({ page, request }) => {
  const m = await (await request.get('/manifest.webmanifest')).json();
  expect(m.display).toBe('standalone');
  expect(m.id).toBe('/dashboard');
  const pngs = m.icons.filter((i: { type: string }) => i.type === 'image/png');
  expect(pngs.map((i: { sizes: string }) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
  expect(m.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
  for (const i of [...m.icons, { src: '/icons/apple-touch-icon.png' }]) {
    const r = await request.get(i.src);
    expect(r.status(), i.src).toBe(200);
  }
  for (const sc of m.shortcuts) expect(sc.url.startsWith('/')).toBe(true);
  const sw = await (await request.get('/sw.js')).text();
  expect(sw).not.toContain('__BUILD__');
  expect(sw).toMatch(/atlas-shell-/);
  expect((await request.get('/offline.html')).status()).toBe(200);

  await page.goto('/dashboard');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/icons/apple-touch-icon.png');
  // the worker installs and controls the page without forcing a reload
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(scope).toMatch(/\/$/);
  await expect(page.locator('main h1').first()).toHaveText('全体状況');
  // offline: the cached shell opens and says so (no data is served from cache)
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.locator('main h1').first()).toHaveText('オフラインです');
  await page.context().setOffline(false);
});

test('automation page shows schedule and the deep-dive queue; passport offers 優先再調査', async ({ page }) => {
  await page.goto('/automation');
  await expect(page.getByRole('heading', { name: '自動化の状況' })).toBeVisible();
  await expect(page.locator('main')).toContainText('毎日 06:05');
  await expect(page.locator('main')).toContainText('未設定'); // run-now hidden without a token
  await expect(page.getByRole('heading', { name: '通知' })).toBeVisible();
  await expect(page.locator('main')).toContainText(/通知を有効にする|ホーム画面に追加したアプリ|対応していません/);
  await page.goto('/repositories');
  await page.locator('main .list a[data-link]').first().click();
  await page.getByRole('button', { name: '優先再調査' }).click();
  await expect(page.locator('main')).toContainText(/優先再調査を登録しました|すでに優先再調査の待機中/);
  await page.goto('/automation');
  await expect(page.locator('main')).toContainText('待機中');
});

test('PWA: a new worker replaces the legacy cache-first worker cache', async ({ page }) => {
  await page.goto('/offline.html'); // no service worker registration on this page
  await page.evaluate(async () => { await (await caches.open('atlas-shell-v1')).put('/app.js', new Response('// stale')); });
  await page.goto('/dashboard');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(() => page.evaluate(() => caches.has('atlas-shell-v1'))).toBe(false);
  await expect(page.locator('main h1').first()).toHaveText('全体状況');
});

test('OSS再生 page ranks dormant repos by 再生スコア and the passport explains it', async ({ page }) => {
  await page.goto('/oss-rebirth');
  await expect(page.getByRole('combobox', { name: '並び替え' })).toHaveValue('revival');
  const first = page.locator('main li.item').first();
  await expect(first).toContainText(/再生 \d+|再生不可/);
  await first.locator('a[href^="/asset/"]').click();
  await expect(page.getByRole('heading', { name: /再生スコア/ })).toBeVisible();
  await expect(page.locator('main')).toContainText('本スコア・評価区分とは別の推定値');
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
});

test('data tables become labelled cards on a phone-width screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/automation');
  const row = page.locator('table.stack tbody tr').first();
  await expect(row).toBeVisible();
  await expect(row.locator('td').nth(1)).toHaveAttribute('data-label', '開始');
  expect(await row.evaluate((tr) => getComputedStyle(tr).display)).toBe('grid');
  // the start-time cell is one line, not wrapped character by character
  const box = await row.locator('td').nth(1).boundingBox();
  expect(box!.height).toBeLessThan(40);
  await noHorizontalScroll(page);
});

test('asset page shows 技術・事業情報 with Japanese labels, label above value on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/repositories');
  await page.locator('main a[href^="/asset/"]').first().click();
  const table = page.locator('table.kv-table');
  await expect(table).toContainText('スター');
  await expect(table).not.toContainText('github_id');
  const th = table.locator('th').first();
  expect((await th.boundingBox())!.height).toBeLessThan(30); // label on one line, not broken per character
  await noHorizontalScroll(page);
});

test('passport status chips show Japanese labels, not raw codes', async ({ page }) => {
  await page.goto('/repositories');
  await page.locator('main a[href^="/asset/"]').first().click();
  const chips = page.locator('main').getByText(/^(状態|進行|承認):/);
  await expect(chips.first()).toBeVisible();
  for (const t of await chips.allInnerTexts()) expect(t).not.toMatch(/[A-Z_]{4,}|: (none|reference|pending)$/);
});

test('outreach draft is generated on the passport and is never sent', async ({ page }) => {
  await page.goto('/repositories');
  await page.locator('main a[href^="/asset/"]').first().click();
  await page.getByText('連絡文の下書きを作る').click();
  await page.getByRole('button', { name: '下書きを作成' }).click();
  await expect(page.getByText(/この下書きは送信されません/)).toBeVisible();
  await expect(page.locator('section.letter[lang=en] pre').first()).not.toBeEmpty();
  await expect(page.locator('section.letter[lang=en]')).toContainText('[Your name]');
  await expect(page.locator('section.letter[lang=ja]')).toContainText('［お名前］');
  await noHorizontalScroll(page);
});

test('DOMAIN REBIRTH: list, four separate rights, rebirth plan and an approval request that executes nothing', async ({ page }) => {
  await page.goto('/domain-rebirth');
  await expect(page.getByRole('heading', { name: 'ドメイン再生' })).toBeVisible();
  await expect(page.getByText(/検索順位操作を目的とした期限切れドメインの利用は禁止/)).toBeVisible();
  await page.getByRole('link', { name: 'test-fixture-tool.example' }).click();
  const sec = page.locator('section.rebirth');
  await expect(sec.getByText('削除待ち').first()).toBeVisible();
  const rights = sec.locator('ul.rights > li');
  await expect(rights).toHaveCount(4);
  await expect(rights.nth(1)).toContainText('不可'); // site content: never transferred with the domain
  await expect(rights.nth(3)).toContainText('未確認'); // brand: trademark not checked automatically
  await sec.getByRole('button', { name: '再生計画を作る' }).click();
  await expect(page.locator('main pre').filter({ hasText: '再生計画ドラフト' })).toContainText('旧サービスを無断で復元すること');
  await sec.locator('#domain-request-kind').selectOption('backorder');
  await sec.getByRole('button', { name: '承認依頼を作成' }).click();
  await expect(page.locator('main pre').filter({ hasText: '承認依頼 #' })).toContainText('ATLAS は購入・予約・入札・連絡を実行しません');
  await page.goto('/approvals');
  await expect(page.locator('main .title', { hasText: 'ドメインの取得予約（バックオーダー）' }).first()).toBeVisible();
  await noHorizontalScroll(page);
});

test('DOMAIN REBIRTH passport has no accessibility violations', async ({ page }) => {
  await page.goto('/domain-rebirth');
  await page.getByRole('link', { name: 'test-fixture-tool.example' }).click();
  await expect(page.locator('section.rebirth')).toBeVisible();
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
});

test('FULL WEBSITE REBIRTH: real-count targets, per-component judgement, 12-section plan, approval request that executes nothing', async ({ page }) => {
  await page.goto('/site-rebirth');
  await expect(page.getByRole('heading', { name: 'サイト再生' })).toBeVisible();
  await expect(page.getByText('目標件数に対する実数（水増しなし）')).toBeVisible();
  await expect(page.getByText(/予算（0〜5万円）は検索条件で、購入の承認ではありません/)).toBeVisible();
  await page.getByRole('link', { name: /^すべて$/ }).click();
  await page.getByRole('link', { name: 'test-owner/repo-2' }).click();
  const sec = page.locator('section.site-rebirth');
  await expect(sec.locator('table.site-comps tbody tr')).toHaveCount(13);
  await expect(sec.getByText('法的な再利用可能性:')).toBeVisible();
  await sec.getByRole('button', { name: '再生計画を作る' }).click();
  const plan = page.locator('main pre').filter({ hasText: '再生計画ドラフト' });
  await expect(plan).toContainText('## 12. 将来的な売却戦略');
  await expect(plan).toContainText('期限切れドメインの利用');
  await sec.locator('#site-request-kind').selectOption('publish');
  await sec.getByRole('button', { name: '承認依頼を作成' }).click();
  await expect(page.locator('main pre').filter({ hasText: '承認依頼 #' })).toContainText('公開を行いません');
  await page.goto('/approvals');
  await expect(page.locator('main .title', { hasText: '復元・再生したサイトの公開' }).first()).toBeVisible();
  await noHorizontalScroll(page);
});

test('FULL WEBSITE REBIRTH passport has no accessibility violations', async ({ page }) => {
  await page.goto('/site-rebirth?tier=all');
  await page.getByRole('link', { name: 'test-owner/repo-2' }).click();
  await expect(page.locator('section.site-rebirth')).toBeVisible();
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)).toEqual([]);
});

test('APPLY: improvement proposals carry a rights ledger and a prompt; an implementation request only creates an approval', async ({ page }) => {
  await page.goto('/evolution');
  await expect(page.getByRole('heading', { name: '既存事業の改善提案' })).toBeVisible();
  const auto = page.locator('main details').filter({ has: page.locator('summary .chip', { hasText: '自動提案' }) }).first();
  await auto.locator('summary').click();
  await expect(auto.getByRole('heading', { name: '権利台帳' })).toBeVisible();
  await expect(auto.locator('pre')).toContainText('権利');
  await auto.getByRole('button', { name: '実装の承認依頼' }).click();
  await expect(auto.getByRole('status')).toContainText('コードを変更しません');
  await page.goto('/approvals');
  await expect(page.locator('main .title', { hasText: '既存事業へのコード反映' }).first()).toBeVisible();
  // the bottom tab leads to the proposals; acquisition research sits in the low-priority group of the menu
  await expect(page.locator('.tabbar a[href="/evolution"]')).toBeVisible();
  await page.goto('/menu');
  await expect(page.getByRole('heading', { name: '低優先度：買収・譲渡の調査' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '低優先度：買収・譲渡の調査' }).getByRole('link', { name: /買収・譲渡候補/ })).toBeVisible();
  await noHorizontalScroll(page);
});
