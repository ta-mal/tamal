/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * The app calls the API on its own origin (`/v1/...`) and this server passes the calls on, so
 * the browser needs no CORS from the API (the real API has none) and can read `Retry-After`.
 * The hosted build does the same without this server: the API serves `dist/` on its own origin
 * (mermia_api.web_app) and passes the sign-in on (mermia_api.auth_proxy) (#618).
 *
 * - `TAMAL_API_TARGET`: where `/v1` goes. Default: the mock API on port 8600.
 * - `TAMAL_AUTH_TARGET` and `TAMAL_AUTH_ANON_KEY`: a Supabase project for the manager's account
 *   sign-in (`/auth/v1`). Without them the manager's side offers the mock's demo accounts.
 *   The anon key is added here, on the way through, so the page never holds it.
 */
const apiTarget = process.env.TAMAL_API_TARGET ?? 'http://127.0.0.1:8600';
const authTarget = process.env.TAMAL_AUTH_TARGET ?? '';
const authKey = process.env.TAMAL_AUTH_ANON_KEY ?? '';
const signIn = authTarget !== '' && authKey !== '' ? 'password' : 'demo';

export default defineConfig(({ command }) => ({
  plugins: [react()],
  define: {
    // A build is the hosted app (#618): the API serves it on its own origin and passes the
    // manager's sign-in to Supabase Auth (`/auth/v1/token`, mermia_api.auth_proxy), so a build
    // always offers the real sign-in, never the mock's demo accounts. The dev server keeps the
    // choice above.
    __TAMAL_SIGN_IN__: JSON.stringify(command === 'build' ? 'password' : signIn),
  },
  server: {
    strictPort: true,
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
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
}));
