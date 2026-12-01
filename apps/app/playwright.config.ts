import { defineConfig } from '@playwright/test';

/**
 * The app in a real browser: `pnpm --filter @tamal/app test:e2e`.
 *
 * What a unit test cannot see is checked here: the frame at each size, the keyboard, the
 * contrast in both themes, and each demo role signing in against the real mock API.
 *
 * It tests the production build (with its content security policy), served by `vite preview`,
 * against a mock API it starts itself. Both use ports of their own, so neither clashes with a
 * dev server or a mock that is already running. Needs uv, and once:
 * `pnpm --filter @tamal/app exec playwright install chromium webkit`.
 */

// Two checkouts of the repo can run these tests at once on one machine by giving each its
// own pair of ports; otherwise the second would test the first one's build.
const API_PORT = Number(process.env.TAMAL_E2E_API_PORT ?? 8639);
const WEB_PORT = Number(process.env.TAMAL_E2E_WEB_PORT ?? 4139);
export const API_URL = `http://127.0.0.1:${API_PORT}`;

const CI = Boolean(process.env.CI);

export default defineConfig({
  testDir: './e2e',
  outputDir: './e2e/.results',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    locale: 'es-MX',
    timezoneId: 'America/Mexico_City',
    trace: 'retain-on-failure',
  },
  projects: [
    // Chromium is the engine of Android, Windows and Chrome: everything runs on it.
    { name: 'chromium', use: { browserName: 'chromium' } },
    // WebKit is the engine of iPhone, iPad and Mac: the frame and the roles run on it too.
    // The accessibility checks and the pictures do not depend on the engine.
    {
      name: 'webkit',
      use: { browserName: 'webkit' },
      testIgnore: ['**/accessibility.spec.ts', '**/screenshots.spec.ts'],
    },
  ],
  webServer: [
    {
      command: `uv run --frozen --package tamal-mock-api uvicorn tamal_mock_api.app:app --port ${API_PORT} --log-level warning`,
      cwd: '../..',
      url: `${API_URL}/healthz`,
      reuseExistingServer: !CI,
      timeout: 120_000,
    },
    {
      // CI has just built the app in its own step; on a developer's machine, build it now.
      command: `${CI ? '' : 'pnpm exec vite build && '}pnpm exec vite preview --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: !CI,
      timeout: 120_000,
    },
  ],
});
