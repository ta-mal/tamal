/**
 * The addresses that are not a module's. A module's own addresses come from the registry
 * (`modulePath` and `sectionPath` in `modules/access.ts`). Nobody writes an address by hand.
 */
export const paths = {
  home: '/',
  /** Where someone who is not signed in lands. The screen is the auth provider's (#140, #141). */
  signIn: '/entrar',
  /** The device check of #138: open to anyone, because it is used before a login works. */
  diagnostics: '/diagnostico',
} as const;
