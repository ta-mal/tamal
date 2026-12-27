import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests of the tablet and the manager's side, against the mock API.
 *
 * - `TAMAL_E2E_BASE_URL` set: test the app already running there (its dev server passes /v1 to
 *   a mock or a real API). Unset: start the mock on 8600 and the app on 5173 (CI).
 * - login.spec.ts needs the app built with the sign-in on (5183 below). With `TAMAL_E2E_BASE_URL`
 *   it runs only when `TAMAL_E2E_LOGIN_URL` names such a server you started; otherwise it skips.
 * - Chromium and Firefox only, muted. WebKit grabs the keyboard focus on macOS even headless.
 */
const external = process.env.TAMAL_E2E_BASE_URL;
const baseURL = external ?? 'http://127.0.0.1:5173';
export const FAKE_CAMERA = path.resolve(import.meta.dirname, 'e2e/.results/qr.y4m');

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'e2e/.results/output',
  globalSetup: './e2e/global-setup.ts',
  // #1362: about 50 specs pair a tablet, whose waits (the pairing page, the lock screen, the
  // floor) add up to more than the 30 s default when a runner is slow: the test would end in
  // its time limit instead of the wait's own message. And a screen that shows what the tablet's
  // own database wrote or read answers later than 5 s when that database is slow (a 400 ms delay
  // on every call, `TAMAL_E2E_SLOW_DB`, fails the same specs the loaded runs did).
  // TODO: #1421 wait on a "local writes landed" signal instead of this 15 s bound.
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  workers: 4,
  retries: 0,
  // The second reporter archives each test's dishes when it ends, so the shared mock's menu
  // stays small (#1172). On your own mock (`TAMAL_E2E_BASE_URL`) it needs `TAMAL_E2E_JANITOR=1`,
  // and a `--reporter=` flag must keep it (`--reporter=dot,./e2e/menu-reporter.ts`): without it
  // "Tacos" reaches hundreds of dishes, its button widens, the category buttons wrap to a third
  // row and layout specs (r6, r7, order-*) fail at random.
  reporter: [[process.env.CI ? 'github' : 'line'], ['./e2e/menu-reporter.ts']],
  use: { baseURL, locale: 'es-MX', trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1180, height: 820 },
        launchOptions: {
          args: [
            '--mute-audio',
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
            `--use-file-for-fake-video-capture=${FAKE_CAMERA}`,
          ],
        },
      },
    },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        viewport: { width: 1180, height: 820 },
        launchOptions: { firefoxUserPrefs: { 'media.volume_scale': '0.0' } },
      },
    },
  ],
  // exactOptionalPropertyTypes: leave the key out, not undefined, when testing a running app.
  ...(external !== undefined
    ? {}
    : {
        webServer: [
          {
            command: 'uv run uvicorn tamal_mock_api.app:app --port 8600',
            // The suite's demo keeps its fixed day: the specs read its dates (#1137).
            env: { TAMAL_ENV: 'development', TAMAL_MOCK_DEMO_CLOCK: 'fixed' },
            url: 'http://127.0.0.1:8600/v1/health',
            reuseExistingServer: false,
            timeout: 120_000,
          },
          {
            command: 'pnpm exec vite --bypass-lock --port 5173 --host 127.0.0.1',
            env: { TAMAL_API_TARGET: 'http://127.0.0.1:8600' },
            url: 'http://127.0.0.1:5173',
            reuseExistingServer: false,
            timeout: 120_000,
          },
          {
            // The same app with the account sign-in switched on (login.spec.ts); the browser's
            // calls to /auth/v1 are answered by the test, so the target is never called.
            command: 'pnpm exec vite --bypass-lock --port 5183 --host 127.0.0.1',
            env: {
              TAMAL_API_TARGET: 'http://127.0.0.1:8600',
              TAMAL_AUTH_TARGET: 'http://127.0.0.1:9',
              TAMAL_AUTH_ANON_KEY: 'sb_publishable_e2e',
            },
            url: 'http://127.0.0.1:5183',
            reuseExistingServer: false,
            timeout: 120_000,
          },
        ],
      }),
});
