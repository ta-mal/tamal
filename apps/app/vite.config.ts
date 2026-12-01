import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import packageJson from './package.json' with { type: 'json' };

/**
 * What the built app may load and talk to (a content security policy), the same in a browser
 * and inside every shell because it travels in the page itself.
 *
 * - Scripts, styles, fonts and workers: only the app's own files. No inline script, no eval;
 *   `wasm-unsafe-eval` is what compiling SQLite's WebAssembly needs.
 * - Connections: the API. Any https address for now, because the diagnostics screen can point
 *   a build at a tunnel during a hardware test; plain http only to this machine (the mock).
 *   `ipc:` and `http://ipc.localhost` are how the desktop shell's page calls its native side.
 *   The release ticket (#145) narrows this to the real API's address.
 *
 * Not applied by the dev server, which injects inline scripts of its own.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "worker-src 'self' blob:",
  "connect-src 'self' https: http://127.0.0.1:* http://localhost:* ipc: http://ipc.localhost",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicy(): Plugin {
  return {
    name: 'tamal:content-security-policy',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
        injectTo: 'head-prepend',
      },
    ],
  };
}

export default defineConfig({
  plugins: [react(), contentSecurityPolicy()],
  // The app's version, for the "about" line and the X-Tamal-App-Version header.
  define: { __APP_VERSION__: JSON.stringify(packageJson.version) },
  server: { port: 5173, strictPort: true },
  // The SQLite build ships its own .wasm file next to its module; pre-bundling would lose it.
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  worker: { format: 'es' },
  build: { target: 'es2022' },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
