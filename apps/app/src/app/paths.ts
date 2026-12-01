/**
 * The addresses that are not a module's. A module's own addresses come from the registry
 * (`modulePath` and `sectionPath` in `modules/access.ts`). Nobody writes an address by hand.
 */
export const paths = {
  home: '/',
  /**
   * Where someone who is not signed in lands. On a paired device it is the lock screen (who
   * are you, and your PIN: #141); on any other, the account sign-in (#140; today the demo).
   */
  signIn: '/entrar',
  /** Pairing this device with a manager's code, and its first download (#141). */
  pair: '/vincular',
  /** The device check of #138: open to anyone, because it is used before a login works. */
  diagnostics: '/diagnostico',
} as const;
