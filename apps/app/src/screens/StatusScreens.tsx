import { Link } from 'react-router';
import { paths } from '../app/paths';
import { useServices } from '../app/services';
import { useDocumentTitle } from '../shell/ScreenHeader';
import { es } from '../strings';
import { Button, buttonClass } from '../ui/Button';
import { EmptyState, ErrorState } from '../ui/States';

/** Screens that are not a module's: an address that leads nowhere, or one that is not yours. */

function HomeLink() {
  return (
    <Link to={paths.home} className={buttonClass({ variant: 'primary' })}>
      {es.states.goHome}
    </Link>
  );
}

/** Inside the frame: the address is of a module this person may not see. */
export function ForbiddenScreen() {
  useDocumentTitle(es.states.forbiddenTitle);
  return (
    <EmptyState icon="lock" level={1} title={es.states.forbiddenTitle} action={<HomeLink />}>
      {es.states.forbiddenBody}
    </EmptyState>
  );
}

/** Inside the frame: no screen has this address. */
export function NotFoundScreen() {
  useDocumentTitle(es.states.notFoundTitle);
  return (
    <EmptyState icon="search" level={1} title={es.states.notFoundTitle} action={<HomeLink />}>
      {es.states.notFoundBody}
    </EmptyState>
  );
}

/** Signed in, but the role opens nothing. No role of the contract is like this today. */
export function NoModulesScreen() {
  const { session } = useServices();
  useDocumentTitle(es.states.noModulesTitle);
  return (
    <main className="solo">
      <EmptyState
        icon="lock"
        level={1}
        title={es.states.noModulesTitle}
        action={
          <Button variant="primary" onClick={() => void session.signOut()}>
            {es.account.signOut}
          </Button>
        }
      >
        {es.states.noModulesBody}
      </EmptyState>
    </main>
  );
}

/** The whole app failed to render. The last net: reloading is the only way on. */
export function CrashScreen() {
  return (
    <main className="solo">
      <ErrorState
        level={1}
        retryLabel={es.states.reload}
        onRetry={() => {
          window.location.reload();
        }}
      />
    </main>
  );
}
