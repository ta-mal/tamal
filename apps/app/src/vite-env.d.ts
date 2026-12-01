/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The API's base URL, without `/v1`. */
  readonly VITE_API_BASE_URL?: string;
  /** Verification builds only: `host:port` of a printer to send one ticket to on start. */
  readonly VITE_SELFTEST_PRINTER?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
