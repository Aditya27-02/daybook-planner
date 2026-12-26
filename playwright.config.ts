import { defineConfig, devices } from '@playwright/test'

// Cloud computers run on UTC; the user and the tests live in Germany.
if (process.platform !== 'win32') process.env.TZ ??= 'Europe/Berlin'

const { defaultBrowserType: _webkit, ...iphone } = devices['iPhone 15 Pro Max']

/** On Windows uses the installed Edge, or another one with E2E_BROWSER=chrome; elsewhere Playwright's Chromium (tools/setup.sh). The iPhone project checks
 *  size, touch and user agent only: the engine is Chromium, not Safari. */
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  globalSetup: './e2e/server.ts',
  timeout: 20_000,
  workers: 2,
  reporter: 'line',
  use: { ...(process.platform === 'win32' ? { channel: process.env.E2E_BROWSER ?? 'msedge' } : {}), baseURL: 'http://127.0.0.1:4179', locale: 'en-GB', screenshot: 'only-on-failure' },
  projects: [
    { name: 'iphone-size', use: { ...iphone } },
    { name: 's26-size', use: { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true } },
  ],
})
