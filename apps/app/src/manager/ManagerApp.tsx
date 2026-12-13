import { useCallback, useEffect, useMemo, useState } from 'react';
import { isApiError, type LocationRef, type Me } from '@tamal/api-client';
import { makeApi } from '../api';
import { S } from '../strings';
import { Shell, Spinner } from '../ui/Shell';
import type { Account } from './account';
import { PairTablet } from './PairTablet';
import { SignIn } from './SignIn';
import { TabletList } from './TabletList';

type State =
  | { k: 'loading' }
  | { k: 'ready'; me: Me; locations: LocationRef[] }
  | { k: 'forbidden'; me: Me }
  | { k: 'error'; message: string };

/** The manager's side, on a phone or a computer: sign in, then make a pairing QR. */
export function ManagerApp({ onBack }: { onBack: () => void }) {
  // In memory only: this screen closing signs the manager out (see account.ts).
  const [account, setAccount] = useState<Account | null>(null);
  const [state, setState] = useState<State>({ k: 'loading' });
  const [showingQr, setShowingQr] = useState(false);
  const api = useMemo(() => makeApi({ user: () => account?.token ?? null }), [account]);

  const signOut = useCallback(() => {
    setAccount(null);
    setState({ k: 'loading' });
  }, []);

  useEffect(() => {
    if (account === null) return;
    const run = { stopped: false };
    setState({ k: 'loading' });
    void (async () => {
      try {
        const me = await api.call('getMe');
        if (!me.permissions.includes('devices.manage')) {
          if (!run.stopped) setState({ k: 'forbidden', me });
          return;
        }
        const locations = me.all_locations
          ? (await api.listAll('listLocations')).map((l) => ({ id: l.id, name: l.name }))
          : me.locations;
        if (!run.stopped) setState({ k: 'ready', me, locations });
      } catch (error) {
        if (run.stopped) return;
        if (isApiError(error) && error.status === 401) {
          setAccount(null);
        } else {
          setState({
            k: 'error',
            message: isApiError(error) ? error.messageEs : S.pairing.offline,
          });
        }
      }
    })();
    return () => {
      run.stopped = true;
    };
  }, [account, api]);

  // Signed out: the bar names nobody, even before the state catches up.
  const who =
    account !== null && (state.k === 'ready' || state.k === 'forbidden') ? state.me : null;
  return (
    <Shell
      center={account === null || state.k !== 'ready'}
      context={who === null ? undefined : { strong: who.user.name, rest: who.tenant.name }}
      actions={
        account === null ? (
          <button type="button" className="btn btn-on-dark" onClick={onBack}>
            {S.manager.back}
          </button>
        ) : (
          <button type="button" className="btn btn-on-dark" onClick={signOut}>
            {S.manager.signOut}
          </button>
        )
      }
    >
      {account === null ? (
        <SignIn
          onSignedIn={(a) => {
            setAccount(a);
          }}
        />
      ) : state.k === 'loading' ? (
        <Spinner />
      ) : state.k === 'ready' ? (
        <div className="manager">
          <PairTablet api={api} locations={state.locations} onShowing={setShowingQr} />
          <TabletList
            api={api}
            locations={state.locations}
            watching={showingQr}
            onExpired={signOut}
          />
        </div>
      ) : (
        <p className="notice notice-error narrow" role="alert">
          {state.k === 'forbidden' ? S.manager.forbidden : state.message}
        </p>
      )}
    </Shell>
  );
}
