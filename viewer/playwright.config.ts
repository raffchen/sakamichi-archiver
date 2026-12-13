import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './test/a11y',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  /* one retry on CI only: the deploy gate is now "the :<sha> image exists", so
     a single flaky axe scan would otherwise block a deploy of unrelated work.
     Traces are still uploaded on the final failure. */
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4187',
    viewport: { width: 430, height: 900 },
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 430, height: 900 } },
    },
  ],
  webServer: {
    /* build:static deliberately skips build-index.mjs: the fixture routes
       index.json/api/* in the tests, so CI/local runs don't need media/. */
    command: 'npm run build:static && npm run serve:static',
    url: 'http://127.0.0.1:4187',
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
