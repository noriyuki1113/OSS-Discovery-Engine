import { defineConfig, devices } from '@playwright/test';

const PORT = 8788;
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.ts',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: 'off' },
  projects: [
    // iPhone-first: WebKit-based iPhone emulation would need WebKit; Chromium with iPhone viewport is used in CI.
    { name: 'iphone-width', use: { ...devices['iPhone 13'], browserName: 'chromium', defaultBrowserType: 'chromium', colorScheme: 'dark' } },
    { name: 'desktop-light', use: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' } },
  ],
  webServer: {
    command: `node scripts/build-web.mjs && node --no-warnings --experimental-strip-types e2e/seed-fixture.ts .e2e/atlas.db && ATLAS_DB=.e2e/atlas.db PORT=${PORT} node --no-warnings --experimental-strip-types src/server/dev-server.ts`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { GITHUB_TOKEN: '' },
  },
});
