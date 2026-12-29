import { type SyntheticEvent, useState } from 'react';
import { S } from '../strings';
import { Spinner } from '../ui/Shell';
import { type Account, demoAccount, signInErrorText, signInWithPassword } from './account';

/**
 * #1990: on a shared tablet, what asks the browser and the password managers not to fill in or
 * offer to keep the account. Only a request: Chrome may still offer to save a password, so a POS
 * tablet's setup turns the browser's password saving off (`docs/decisions/pos-sync.md`, #1990).
 */
// TODO: #2002 the tablet setup guide turns off the browser's password saving (device policy).
const NOT_KEPT = { 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-form-type': 'other' };

/** The manager's sign-in: a real account, or the mock's demo accounts. */
export function SignIn({
  onSignedIn,
  notice = null,
  shared = false,
}: {
  onSignedIn: (a: Account) => void;
  /** Why the manager is back here (a session that ended). */
  notice?: string | null;
  /** #1990: on a shared tablet the browser is asked not to fill or offer to keep the account. */
  shared?: boolean;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await signInWithPassword(email.trim(), password));
    } catch (err) {
      setError(signInErrorText(err));
    } finally {
      if (shared) setPassword(''); // #1990: the password is not kept on a shared tablet's screen
      setBusy(false);
    }
  }

  if (__TAMAL_SIGN_IN__ === 'demo') {
    return (
      <section className="card card-glass stack narrow" aria-labelledby="signin-title">
        <h1 id="signin-title" className="title">
          {S.manager.demoTitle}
        </h1>
        <div className="stack-actions">
          <button
            type="button"
            className="btn btn-primary btn-pos"
            onClick={() => {
              onSignedIn(demoAccount('manager'));
            }}
          >
            {S.manager.demoManager}
          </button>
          <button
            type="button"
            className="btn btn-outline btn-pos"
            onClick={() => {
              onSignedIn(demoAccount('owner'));
            }}
          >
            {S.manager.demoOwner}
          </button>
        </div>
      </section>
    );
  }

  return (
    <form
      className="card card-glass stack narrow"
      aria-labelledby="signin-title"
      autoComplete={shared ? 'off' : undefined}
      onSubmit={(e) => void submit(e)}
    >
      <h1 id="signin-title" className="title">
        {S.manager.signInTitle}
      </h1>
      {notice !== null && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <div className="field">
        <label htmlFor="email">{S.manager.email}</label>
        <input
          id="email"
          type="email"
          autoComplete={shared ? 'off' : 'username'}
          {...(shared ? NOT_KEPT : {})}
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
        />
      </div>
      <div className="field">
        <label htmlFor="password">{S.manager.password}</label>
        <input
          id="password"
          type="password"
          autoComplete={shared ? 'one-time-code' : 'current-password'}
          {...(shared ? NOT_KEPT : {})}
          required
          value={password}
          aria-invalid={error === S.manager.badLogin}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
        />
      </div>
      {error !== null && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-pos" disabled={busy}>
        {busy && <Spinner />}
        {S.manager.signIn}
      </button>
    </form>
  );
}
