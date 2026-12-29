/**
 * #1990: on a shared tablet, what asks the browser and the password managers not to fill in or
 * offer to keep the manager's account. Only a request: Chrome may still offer to save a password,
 * so a POS tablet's setup turns the browser's password saving off (`docs/decisions/pos-sync.md`).
 */
// TODO: #2002 the tablet setup guide turns off the browser's password saving (device policy).
const NOT_KEPT = { 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-form-type': 'other' };

export interface SignInFields {
  form: { autoComplete?: 'off' };
  email: Record<string, string>;
  password: Record<string, string>;
}

/** The sign-in form's hints: the usual ones on the manager's own device, none kept on a tablet. */
export function signInFields(shared: boolean): SignInFields {
  return shared
    ? {
        form: { autoComplete: 'off' },
        email: { autoComplete: 'off', ...NOT_KEPT },
        password: { autoComplete: 'one-time-code', ...NOT_KEPT },
      }
    : {
        form: {},
        email: { autoComplete: 'username' },
        password: { autoComplete: 'current-password' },
      };
}
