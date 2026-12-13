import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Device, isApiError, type LocationRef, type Me } from '@tamal/api-client';
import { makeApi } from '../api';
import { S } from '../strings';
import { Shell, Spinner } from '../ui/Shell';
import type { Account } from './account';
import { PairTablet } from './PairTablet';
import { Settings } from './Settings';
import { SignIn } from './SignIn';
import { TabletList } from './TabletList';
import { pairedFor, type PendingQr } from './tablets';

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
  /** The tablet a live QR is for; null when no QR is on screen. */
  const [pending, setPending] = useState<PendingQr | null>(null);
  const pendingRef = useRef<PendingQr | null>(null);
  pendingRef.current = pending;
  const [view, setView] = useState<'pair' | 'settings'>('pair');
  /** The settings were just saved: the pairing screen says so until the manager leaves it. */
  const [saved, setSaved] = useState(false);
  const [tablets, setTablets] = useState<readonly Device[]>([]);
  /** Goes up when the QR's own tablet has paired: the pairing card closes that spent QR. */
  const [spent, setSpent] = useState(0);
  const onList = useCallback((now: readonly Device[], added: readonly Device[]) => {
    setTablets(now);
    // TODO: #653 match the QR's own tablet by the pairing code's id, not by name and place.
    if (pairedFor(added, pendingRef.current)) setSpent((n) => n + 1);
  }, []);
  const api = useMemo(() => makeApi({ user: () => account?.token ?? null }), [account]);

  const signOut = useCallback(() => {
    setAccount(null);
    setState({ k: 'loading' });
    setTablets([]);
    setPending(null);
    setSpent(0);
    setView('pair');
    setSaved(false);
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
        view === 'settings' ? (
          <Settings
            api={api}
            onSaved={() => {
              setSaved(true);
              setView('pair');
            }}
            onCancel={() => {
              setView('pair');
            }}
          />
        ) : (
          <div className="manager">
            {saved && (
              <p className="notice notice-ok manager-note" role="status">
                {S.manager.settingsSaved}
              </p>
            )}
            <PairTablet
              api={api}
              locations={state.locations}
              onShowing={setPending}
              tablets={tablets}
              spent={spent}
              {...(state.me.permissions.includes('settings.manage')
                ? {
                    onSettings: () => {
                      setSaved(false);
                      setView('settings');
                    },
                  }
                : {})}
            />
            <TabletList
              api={api}
              locations={state.locations}
              watching={pending !== null}
              pending={pending}
              onExpired={signOut}
              onList={onList}
            />
          </div>
        )
      ) : (
        <p className="notice notice-error narrow" role="alert">
          {state.k === 'forbidden' ? S.manager.forbidden : state.message}
        </p>
      )}
    </Shell>
  );
}
