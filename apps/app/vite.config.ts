/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { versionFromNotes } from './hosted/app-version';
import { hostedAuthUrl, publicKey } from './hosted/hosted-auth';

/**
 * The app calls the API on its own origin (`/v1/...`) and this server passes the calls on, so
 * the browser needs no CORS from the API (the real API has none) and can read `Retry-After`.
 * The hosted build needs no server of ours to pass them on: the API serves `dist/` on its own
 * origin (mermia_api.web_app) (#618).
 *
 * - `TAMAL_API_TARGET`: where `/v1` goes. Default: the mock API on port 8600.
 * - `TAMAL_AUTH_TARGET` and `TAMAL_AUTH_ANON_KEY`: a Supabase project for the manager's account
 *   sign-in (`/auth/v1`). Without them the manager's side offers the mock's demo accounts.
 *   In development the anon key is added here, on the way through.
 * - A build (the hosted app) calls Supabase Auth itself, so Supabase counts each manager's own
 *   address and one caller cannot use up everyone's sign-ins. The project's address is
 *   `TAMAL_AUTH_TARGET`, else the host's `TAMAL_SUPABASE_URL`; the key is `TAMAL_AUTH_ANON_KEY`.
 *   Both are public by design (the anon key is for browsers; row-level security guards the data).
 *   Never put the service-role key in either. Without a key the build still succeeds and the
 *   sign-in says it is not set up.
 */
const apiTarget = process.env.TAMAL_API_TARGET ?? 'http://127.0.0.1:8600';
const authTarget = process.env.TAMAL_AUTH_TARGET ?? '';
const authKey = process.env.TAMAL_AUTH_ANON_KEY ?? '';
const signIn = authTarget !== '' && authKey !== '' ? 'password' : 'demo';

export default defineConfig(({ command }) => ({
  plugins: [react()],
  define: {
    // A build is the hosted app (#618): it always offers the real sign-in, never the mock's demo
    // accounts, and calls Supabase Auth at `__TAMAL_AUTH_URL__` with `__TAMAL_AUTH_KEY__`. The dev
    // server keeps the choice above and calls its own `/auth/v1` (both empty).
    __TAMAL_SIGN_IN__: JSON.stringify(command === 'build' ? 'password' : signIn),
    __TAMAL_HOSTED__: JSON.stringify(command === 'build'),
    // Both end up in the bundle: a wrong paste (a secret key, plain http) fails the build.
    __TAMAL_AUTH_URL__: JSON.stringify(
      command === 'build'
        ? hostedAuthUrl(authTarget !== '' ? authTarget : (process.env.TAMAL_SUPABASE_URL ?? ''))
        : '',
    ),
    __TAMAL_AUTH_KEY__: JSON.stringify(command === 'build' ? publicKey(authKey) : ''),
    // TM-1931: the app's version (sent as `X-Tamal-App-Version`) is counted from the min_app notes
    // of this commit, as the server counts its least app; package.json's version is not read.
    __TAMAL_APP_VERSION__: JSON.stringify(versionFromNotes('min_app')),
  },
  server: {
    strictPort: true,
    // Browser tests write traces (html files) under e2e/.results while they run; watched, each
    // one reloaded every other test's open page and wiped a sheet half filled in (#175).
    watch: { ignored: ['**/e2e/.results/**'] },
    // Vite's own list plus the repo's local keys: a dev server started with `--host` must not
    // serve `supabase/signing_keys.json` (or any key) to the network.
    fs: {
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem,key}',
        '**/.git/**',
        '**/signing_keys.json',
        '**/supabase/**',
      ],
    },
    proxy: {
      '/v1': { target: apiTarget, changeOrigin: true },
      // The mock's test-only routes (`/mock/...`, e.g. the QR provider's outcome): the browser
      // tests reach them on the app's own origin, so they always talk to the mock this run's
      // app points at, never to a fixed port. The real API has no such routes (404).
      '/mock': { target: apiTarget, changeOrigin: true },
      ...(signIn === 'password'
        ? {
            '/auth/v1': {
              target: authTarget,
              changeOrigin: true,
              headers: { apikey: authKey },
            },
          }
        : {}),
    },
  },
  preview: { strictPort: true },
  // The local database (#142): SQLite ships its own .wasm file next to its module, which
  // pre-bundling would lose; its worker is an ES module.
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  worker: { format: 'es' },
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'hosted/**/*.test.ts'],
    environment: 'node',
  },
}));
