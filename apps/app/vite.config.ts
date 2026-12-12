/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * The app calls the API on its own origin (`/v1/...`) and this server passes the calls on, so
 * the browser needs no CORS from the API (the real API has none) and can read `Retry-After`.
 * TODO: #618 do the same for the hosted build (same origin as the API, or CORS on the API).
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

export default defineConfig({
  plugins: [react()],
  define: {
    __TAMAL_SIGN_IN__: JSON.stringify(signIn),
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
});
