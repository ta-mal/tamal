/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The API's base URL, without `/v1`. */
  readonly VITE_API_BASE_URL?: string;
  /** Verification builds only: `host:port` of a printer to send one ticket to on start. */
  readonly VITE_SELFTEST_PRINTER?: string;
  /** Demo builds only: a role of the contract to enter as when nobody is signed in. */
  readonly VITE_DEMO_ROLE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** The app's version from `package.json`, put in by the build (`vite.config.ts`). */
declare const __APP_VERSION__: string;
