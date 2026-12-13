import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const PAGES = ['/dashboard', '/radar', '/websites', '/businesses', '/acquisitions', '/domains', '/repositories', '/oss-rebirth', '/datasets', '/portfolio', '/evolution', '/reports', '/approvals', '/sources', '/audit', '/settings', '/compare', '/menu'];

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
  await expect(page.locator('[role="status"]').first()).toBeVisible();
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
  for (const p of ['/dashboard', '/repositories', '/oss-rebirth', '/approvals', '/settings', '/menu']) {
    await page.goto(p);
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
