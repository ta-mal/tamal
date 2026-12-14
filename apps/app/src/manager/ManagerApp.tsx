import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Device, isApiError, type LocationRef, type Me } from '@tamal/api-client';
import { makeApi } from '../api';
import { destinationsFor } from '../modules/access';
import { AdminContext } from '../modules/admin/AdminContext';
import { ConnectionNote } from '../shell/ConnectionNote';
import { ModuleView } from '../shell/ModuleView';
import { Navigation } from '../shell/Navigation';
import { useDestination } from '../shell/useDestination';
import { S } from '../strings';
import { Shell, Spinner } from '../ui/Shell';
import type { Account } from './account';
import { PairTablet } from './PairTablet';
import { Settings } from './Settings';
import { SignIn } from './SignIn';
import { TabletList } from './TabletList';
import { pairedFor, type PendingQr } from './tablets';

const NO_PLACES: LocationRef[] = [];

type State =
  | { k: 'loading' }
  | { k: 'ready'; me: Me; locations: LocationRef[] }
  | { k: 'error'; message: string };

/**
 * The manager's side, on a phone or a computer: sign in, then the app's frame with the places
 * the account may use (`GET /v1/me`). It opens on pairing a tablet, what this side is for;
 * "Ajustes" is the restaurant's settings; the other places are still being built.
 */
export function ManagerApp({ onBack }: { onBack: () => void }) {
  // In memory only: this screen closing signs the manager out (see account.ts).
  const [account, setAccount] = useState<Account | null>(null);
  const [state, setState] = useState<State>({ k: 'loading' });
  /** The tablet a live QR is for; null when no QR is on screen. */
  const [pending, setPending] = useState<PendingQr | null>(null);
  const pendingRef = useRef<PendingQr | null>(null);
  pendingRef.current = pending;
  /** The settings were just saved: the pairing screen says so until the manager leaves it. */
  const [saved, setSaved] = useState(false);
  const [tablets, setTablets] = useState<readonly Device[]>([]);
  /** Goes up when the QR's own tablet has paired: the pairing card closes that spent QR. */
  const [spent, setSpent] = useState(0);
  /** The QR's tablet paired while another place was open: the pairing block stays mounted until it is seen. */
  const [unseen, setUnseen] = useState(false);
  // The whole list, not only the tablets new since the last look (#678): a first look that
  // failed, or the tablet un-paired and paired again between two looks, still closes the QR.
  const onList = useCallback((now: readonly Device[]) => {
    setTablets(now);
    if (pairedFor(now, pendingRef.current)) {
      setSpent((n) => n + 1);
      setUnseen(true);
    }
  }, []);
  const api = useMemo(() => makeApi({ user: () => account?.token ?? null }), [account]);

  const me = account !== null && state.k === 'ready' ? state.me : null;
  const destinations = useMemo(() => (me === null ? [] : destinationsFor(me.permissions)), [me]);
  const { current, go, moved, reset } = useDestination(destinations, 'devices');

  const signOut = useCallback(() => {
    setAccount(null);
    setState({ k: 'loading' });
    setTablets([]);
    setPending(null);
    setSpent(0);
    setUnseen(false);
    reset();
    setSaved(false);
  }, [reset]);

  /** What the admin screens (the floor, the stations, the team) need from this account. */
  const places = state.k === 'ready' ? state.locations : NO_PLACES;
  const role = state.k === 'ready' ? state.me.role : 'waiter';
  const staffId = state.k === 'ready' ? (state.me.staff_id ?? null) : null;
  const allLocations = state.k === 'ready' ? state.me.all_locations : true;
  const adminContext = useMemo(
    () => ({ api, locations: places, allLocations, role, staffId, onExpired: signOut }),
    [api, places, allLocations, role, staffId, signOut],
  );

  useEffect(() => {
    if (account === null) return;
    const run = { stopped: false };
    setState({ k: 'loading' });
    void (async () => {
      try {
        const answer = await api.call('getMe');
        // The places to pick from, for an account that may pair a tablet, set up the floor or
        // manage the team.
        const needsPlaces =
          answer.permissions.includes('devices.manage') ||
          answer.permissions.includes('catalog.write') ||
          answer.permissions.includes('staff.manage') ||
          answer.permissions.includes('costing.read');
        const locations = !needsPlaces
          ? []
          : answer.all_locations
            ? (await api.listAll('listLocations')).map((l) => ({ id: l.id, name: l.name }))
            : answer.locations;
        if (!run.stopped) setState({ k: 'ready', me: answer, locations });
      } catch (error) {
        if (run.stopped) return;
        if (isApiError(error) && error.status === 401) {
          // A sign-in that ended leaves nothing for the next account: no place, no QR, no list.
          signOut();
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
  }, [account, api, signOut]);

  const bar = (
    <button type="button" className="btn btn-on-dark" onClick={account === null ? onBack : signOut}>
      {account === null ? S.manager.back : S.manager.signOut}
    </button>
  );

  if (account === null || state.k !== 'ready') {
    return (
      <Shell center actions={bar}>
        {account === null ? (
          <SignIn
            onSignedIn={(a) => {
              setAccount(a);
            }}
          />
        ) : state.k === 'error' ? (
          <p className="notice notice-error narrow" role="alert">
            {state.message}
          </p>
        ) : (
          <Spinner />
        )}
      </Shell>
    );
  }

  const onDevices = current?.key === 'devices';
  // Seen once the manager is on Dispositivos (the settings end the block, as before).
  const seen = onDevices || current?.key === 'settings';
  if (seen && unseen) setUnseen(false);
  // A QR on screen stays alive (hidden) while the manager looks at another place, so the
  // tablet it is for can still pair; going to the settings ends it, as before.
  // The same when its tablet paired meanwhile: the "quedó vinculada" note and the "Nueva" mark
  // wait there until the manager is back on Dispositivos (`unseen`).
  const keepDevices =
    onDevices ||
    ((pending !== null || unseen) &&
      current?.key !== 'settings' &&
      destinations.some((d) => d.key === 'devices'));
  const devices = (
    <div className="manager" hidden={!onDevices}>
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
                go('settings');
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
  );

  const screen = (() => {
    if (current === null) {
      return (
        <div className="module-error card">
          <h1 className="title">{S.shell.noModulesTitle}</h1>
          <p>{S.shell.noModulesBody}</p>
        </div>
      );
    }
    if (current.key === 'settings') {
      return (
        <Settings
          api={api}
          onSaved={() => {
            setSaved(true);
            go('devices');
          }}
          onCancel={() => {
            go('devices');
          }}
        />
      );
    }
    if (current.key !== 'devices') {
      return <ModuleView destination={current} headingLevel={1} focus={moved} />;
    }
    return null;
  })();

  return (
    <Shell
      context={{ strong: state.me.user.name, rest: state.me.tenant.name }}
      actions={bar}
      nav={
        <Navigation
          destinations={destinations}
          current={current}
          onGo={(key) => {
            if (key !== 'devices') setSaved(false);
            go(key);
          }}
        />
      }
    >
      <ConnectionNote tablet={false} />
      <AdminContext.Provider value={adminContext}>{screen}</AdminContext.Provider>
      {keepDevices && devices}
    </Shell>
  );
}
