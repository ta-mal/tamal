import { isApiError, type Permission, type Role, ROLE_PERMISSIONS } from '@tamal/api-client';
import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { paths } from '../app/paths';
import { useServices } from '../app/services';
import { destinationsFor, homePath } from '../modules/access';
import { useSessionState } from '../session/useSession';
import { ConnectionBanner } from '../shell/ConnectionBanner';
import { destinationLabel } from '../shell/labels';
import { useDocumentTitle } from '../shell/ScreenHeader';
import { es } from '../strings';
import { Icon } from '../ui/Icon';

/** A card lists the role's places while they are few; beyond this it names their families. */
const PLACES_LISTED = 5;

/** What the role's navigation will show, from the contract's own role table. */
function whatRoleSees(role: Role): string {
  const destinations = destinationsFor(ROLE_PERMISSIONS[role]);
  if (destinations.length === 0) return es.signIn.seesNothing;
  const names =
    destinations.length <= PLACES_LISTED
      ? destinations.map(destinationLabel)
      : [...new Set(destinations.map(({ group }) => es.groups[group]))];
  return es.signIn.sees(names.join(' · '));
}

/**
 * Where to go after signing in: where they were headed when the frame sent them here, if
 * the role that came in may see it; otherwise the role's own first screen.
 */
function useLanding(): (permissions: readonly Permission[]) => string {
  const { state } = useLocation() as { state: { from?: unknown } | null };
  const from = typeof state?.from === 'string' ? state.from : null;
  return (permissions) => {
    const allowed = destinationsFor(permissions).some(
      ({ path }) => from === path || from?.startsWith(`${path}/`),
    );
    return allowed && from !== null ? from : (homePath(permissions) ?? paths.home);
  };
}

/**
 * TEMPORARY sign-in: choose a demo role of the mock API. It belongs to `session/demoAuth.ts`
 * and goes away with it: #140 puts the account login here and #141 the PIN pad.
 */
export function SignInScreen() {
  const { auth, session } = useServices();
  const state = useSessionState();
  const landing = useLanding();
  const [entering, setEntering] = useState<Role | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useDocumentTitle(es.signIn.title);

  if (state.status === 'signedIn') {
    return <Navigate to={landing(state.user.permissions)} replace />;
  }

  const enter = async (role: Role) => {
    setEntering(role);
    setFailure(null);
    try {
      // Once the session has someone, this screen renders the redirect above.
      session.adopt(await auth.signInAs(role));
    } catch (error) {
      setFailure(isApiError(error) ? error.messageEs : String(error));
      setEntering(null);
    }
  };

  return (
    <div className="solo-frame">
      <ConnectionBanner />
      <main className="sign-in">
        <header className="sign-in-head">
          <span className="mark mark-lg" aria-hidden="true">
            t
          </span>
          <h1>{es.signIn.title}</h1>
          <p className="muted">{es.signIn.lead}</p>
        </header>

        <ul className="role-grid" aria-label={es.signIn.rolesLabel}>
          {auth.roles.map((role) => (
            <li key={role}>
              <button
                type="button"
                className="role-card"
                disabled={entering !== null}
                onClick={() => void enter(role)}
              >
                <span className="avatar" aria-hidden="true">
                  {es.roles[role].charAt(0)}
                </span>
                <span className="role-text">
                  <b>{es.roles[role]}</b>
                  <small>{entering === role ? es.signIn.entering : whatRoleSees(role)}</small>
                </span>
                {entering === role && <span className="spinner" aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>

        <div role="alert">
          {failure !== null && (
            <p className="note note-danger">
              <Icon name="alert" />
              <span>
                {es.signIn.failed(failure)} {es.signIn.serverHint}
              </span>
            </p>
          )}
        </div>

        <footer className="sign-in-foot">
          <Link to={paths.diagnostics} className="btn btn-quiet">
            <Icon name="pulse" />
            {es.account.diagnostics}
          </Link>
          <p className="fine-print">{es.signIn.footer}</p>
        </footer>
      </main>
    </div>
  );
}
