// Browser tests: guest mode, streaming, review analytics and visual
// regression. They run against the production build (`vite preview`) with
// every network call to Google, Cloudflare and our /api mocked in the page,
// so no keys or live services are needed.
//
//   npm run test:e2e                 all browser tests
//   npm run test:visual              screenshot tests only
//   npm run test:visual:update       re-record screenshot baselines
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT || 4173);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // One baseline per project, shared across operating systems.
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
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } }
  ],
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000
  }
});
