import { defineConfig } from '@playwright/test';

/**
 * A day of service in a real browser, measured: `pnpm --filter @tamal/app bench`.
 *
 * Not part of the checks: it prints numbers (`e2e/bench/day.bench.ts`) for the machine it runs
 * on, with the page's processor slowed down to stand in for a tablet's. One browser, one
 * worker, nothing else running, or the numbers mean little.
 */

const API_PORT = 8640;
const WEB_PORT = 4140;
export const BENCH_API_URL = `http://127.0.0.1:${API_PORT}`;

export default defineConfig({
  testDir: './e2e/bench',
  testMatch: '**/*.bench.ts',
  outputDir: './e2e/.results/bench',
  workers: 1,
  reporter: 'list',
  timeout: 300_000,
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    browserName: 'chromium',
    locale: 'es-MX',
    timezoneId: 'America/Mexico_City',
    viewport: { width: 1180, height: 820 },
  },
  webServer: [
    {
      command: `uv run --frozen --package tamal-mock-api uvicorn tamal_mock_api.app:app --port ${API_PORT} --log-level warning`,
      cwd: '../..',
      url: `${BENCH_API_URL}/healthz`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `pnpm exec vite build && pnpm exec vite preview --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
