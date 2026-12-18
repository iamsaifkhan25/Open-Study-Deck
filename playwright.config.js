// Browser tests: guest mode, streaming, review analytics and visual
// regression. They run against the production build (`vite preview`) with
// every network call to Google, Cloudflare and our /api mocked in the page,
// so no keys or live services are needed.
//
//   npm run test:e2e                 functional browser tests (any machine)
//   npm run test:visual              screenshot tests
//   npm run test:visual:update       re-record screenshot baselines
//
// Screenshot baselines are recorded on CI's Ubuntu runner, because text
// anti-aliasing differs slightly between machines. On another OS the
// visual projects will report small diffs; re-record baselines with the
// "Update screenshots" workflow (.github/workflows/update-screenshots.yml).
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT || 4173);
const DESKTOP = { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 };
const MOBILE = { ...devices['Pixel 7'] };

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // One baseline per project, with no OS suffix: CI's render is the reference.
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFileName}/{arg}-{projectName}{ext}',
  expect: {
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      // Small anti-aliasing differences between machines are fine.
      maxDiffPixelRatio: 0.01,
      threshold: 0.2
    }
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
    // The production build registers a service worker; it would answer
    // requests before page.route() could mock them.
    serviceWorkers: 'block',
    locale: 'en-US',
    timezoneId: 'UTC'
  },
  projects: [
    { name: 'desktop', testIgnore: /visual\.spec/, use: DESKTOP },
    { name: 'mobile', testIgnore: /visual\.spec/, use: MOBILE },
    { name: 'visual-desktop', testMatch: /visual\.spec/, use: DESKTOP },
    { name: 'visual-mobile', testMatch: /visual\.spec/, use: MOBILE }
  ],
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000
  }
});
