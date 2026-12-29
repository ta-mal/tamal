/**
 * The version this app sends as `X-Tamal-App-Version` and when it pairs. Counted at build time
 * from the min_app notes of this commit (TM-1931, `hosted/app-version.ts` via `vite.config.ts`),
 * the same rule the server uses for its least app, so an app built with the server meets it.
 */
export const APP_VERSION: string = __TAMAL_APP_VERSION__;
