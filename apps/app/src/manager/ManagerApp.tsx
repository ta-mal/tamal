import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toaster } from 'sonner';
import { type Device, isApiError, type LocationRef, type Me } from '@tamal/api-client';
import { makeApi } from '../api';
import { accountDestinations } from '../modules/access';
import { AdminContext } from '../modules/admin/AdminContext';
import { ConnectionNote } from '../shell/ConnectionNote';
import { SCREEN, useBackAnswer } from '../shell/backGesture';
import { HoldPage } from '../shell/HoldPage';
import { ModuleView } from '../shell/ModuleView';
import { Navigation } from '../shell/Navigation';
import { useBranch } from '../shell/branch';
import { setCounting, setPendingAlerts, usePendingAlerts } from '../shell/pendingAlerts';
import { Icon } from '../ui/Icon';
import { useDestination } from '../shell/useDestination';
import { S } from '../strings';
import { Shell, Spinner } from '../ui/Shell';
import { type Account, refreshSession, revokeSession } from './account';
import { LeaveSettings } from './LeaveSettings';
import { PlacePicker } from './PlacePicker';
import { type EndReason, pageStore, SessionKeeper } from './sessionKeeper';
import { PairTablet } from './PairTablet';
import { Settings, type Unsaved } from './Settings';
import { SignIn } from './SignIn';
import { TabletList } from './TabletList';
import { pairedFor, type PendingQr } from './tablets';

const NO_PLACES: LocationRef[] = [];

type State =
  | { k: 'loading' }
  | { k: 'ready'; me: Me; locations: LocationRef[] }
  | { k: 'error'; message: string };

type Outcome = 'renewed' | 'ended' | 'unreachable';

/**
 * The server turned a call down (a 401) that went out with `token`. The token may only have been
 * out of date, so the keeper renews once: renewed, the screen loads again with the new session;
 * refused, it is the same as signing out but says why; with no internet the session is kept.
 */
async function judge(
  keeper: SessionKeeper,
  token: string | null,
  setAccount: (a: Account) => void,
): Promise<Outcome> {
  const out = await keeper.rejected(token);
  if (typeof out === 'string') return out;
  setAccount(out);
  return 'renewed';
}

/** The page's title; it takes the focus when the page is chosen, as every other page's does. */
function DevicesTitle({ focus }: { focus: boolean }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) title.current?.focus();
  }, [focus]);
  return (
    <header className="module-head">
      <h1 className="title" tabIndex={-1} ref={title}>
        {S.modules.devices.label}
      </h1>
    </header>
  );
}

/** While there is something to lose: the system Back is a way out as the others. */
function SystemBack({ onBack }: { onBack: () => void }) {
  useBackAnswer(onBack, SCREEN);
  return <HoldPage />;
}

/**
 * The manager's side, on a phone or a computer: sign in, then the app's frame with the places
 * the account may use (`GET /v1/me`). It opens on the first page of the office that the account may
 * see (an owner's is Finanzas), or on the tables for who only sells.
 */
export function ManagerApp({ onBack }: { onBack: () => void }) {
  // The account, kept across restarts by the keeper (see sessionKeeper.ts). Only a sign-in or a
  // sign-out changes it: a renewed token lives in the keeper, so a renewal reloads nothing.
  const [account, setAccount] = useState<Account | null>(null);
  /** Opening the app: trading the kept session for a fresh one. */
  const [boot, setBoot] = useState<'restoring' | 'offline' | 'ready'>('restoring');
  /** Why the sign-in is showing again, when a session ended on its own. */
  const [notice, setNotice] = useState<string | null>(null);
  /** The location the manager works on; null until picked when there are several. */
  const [place, setPlace] = useState<string | null>(null);
  const endedRef = useRef<(reason: EndReason) => void>(() => undefined);
  const [keeper] = useState(
    () =>
      new SessionKeeper({
        store: pageStore(),
        now: Date.now,
        refresh: refreshSession,
        revoke: revokeSession,
        onEnded: (reason) => {
          endedRef.current(reason);
        },
      }),
  );
  const onScreen = useBranch();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State>({ k: 'loading' });
  /** The tablet a live QR is for; null when no QR is on screen. */
  const [pending, setPending] = useState<PendingQr | null>(null);
  const pendingRef = useRef<PendingQr | null>(null);
  pendingRef.current = pending;
  /** Ajustes has something typed and not saved, and the way out that waits for the answer. */
  const [unsaved, setUnsaved] = useState<Unsaved>(null);
  const [leaving, setLeaving] = useState<{ run: () => void } | null>(null);
  const leave = (run: () => void) => {
    if (unsaved !== null) setLeaving({ run });
    else run();
  };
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
  /**
   * The token the latest 401 came back for: the one that very call went out with, so a call made
   * with an older token than the one now held changes nothing (#857). Only noted here; a screen
   * that is still on show asks for the outcome (a 401 for a screen that is gone, such as an
   * earlier account's, never reaches the keeper).
   */
  const lastRejected = useRef<string | null>(null);
  /** The outcome already worked out for a token, so screens asking together renew once. */
  const judged = useRef<{ token: string | null; at: number; run: Promise<Outcome> } | null>(null);
  const api = useMemo(
    () =>
      makeApi({
        user: () => (account === null ? null : keeper.token()),
        onUnauthorized: (token) => {
          lastRejected.current = token;
        },
      }),
    [account, keeper],
  );
  /** Goes up to load the account's data again (after a failed load). */
  const [reload, setReload] = useState(0);

  const me = account !== null && state.k === 'ready' ? state.me : null;
  const destinations = useMemo(
    () => (me === null ? [] : accountDestinations(me.permissions)),
    [me],
  );
  const { current, go, moved, reset, section, goSection, left } = useDestination(destinations);

  // The number on "Alertas": asked again as the person moves, for what they just changed. Its own
  // screen counts what it shows.
  const pendingAlerts = usePendingAlerts();
  const currentKey = current?.key;
  const seesAlerts = me?.permissions.includes('alerts.read') === true;
  useEffect(() => {
    if (!seesAlerts) setPendingAlerts(0);
    if (!seesAlerts || currentKey === 'alerts') return;
    const live = { on: true };
    const asked = api.listAll('listAlerts', { query: { status: 'open', limit: 200 } }).then(
      (rows) => {
        if (live.on) setPendingAlerts(rows.length);
      },
      () => undefined, // the number stays as it was; the screen on show says what failed
    );
    setCounting(asked);
    return () => {
      live.on = false;
    };
  }, [api, seesAlerts, currentKey]);

  /** Clears everything one account left on screen. */
  const clear = useCallback(() => {
    setAccount(null);
    setPlace(null);
    setState({ k: 'loading' });
    setTablets([]);
    setPending(null);
    setSpent(0);
    setUnseen(false);
    reset();
    setSaved(false);
    setLeaving(null);
  }, [reset]);
  const signOut = useCallback(() => {
    setNotice(null);
    keeper.end('signed-out');
    clear();
  }, [keeper, clear]);
  /** The outcome of the 401 a screen just saw (see `judge`). */
  const rejected = useCallback((): Promise<Outcome> => {
    const token = lastRejected.current;
    const done = judged.current;
    // Several screens may see the same 401 together: the second joins the first's outcome.
    if (done !== null && done.token === token && Date.now() - done.at < 5000) return done.run;
    const run = judge(keeper, token, setAccount);
    judged.current = { token, at: Date.now(), run };
    return run;
  }, [keeper]);
  const accountRef = useRef(account);
  accountRef.current = account;
  const expire = useCallback(() => {
    const was = accountRef.current;
    void rejected().then((out) => {
      // With no internet the session is kept; the screen says so and offers to try again.
      if (out === 'unreachable' && accountRef.current === was) {
        setState({ k: 'error', message: S.pairing.offline });
      }
    });
  }, [rejected]);
  endedRef.current = () => {
    setNotice(S.manager.sessionEnded);
    clear();
  };

  // Back online: finish the cancel of a session signed out while there was no internet.
  useEffect(() => {
    const online = () => {
      void keeper.settleCancel();
    };
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener('online', online);
    };
  }, [keeper]);

  useEffect(() => {
    let current = true;
    setBoot('restoring');
    void keeper.restore().then((out) => {
      if (!current) return;
      if (out.k === 'account') setAccount(out.account);
      if (out.k === 'ended') setNotice(S.manager.sessionEnded);
      setBoot(out.k === 'offline' ? 'offline' : 'ready');
    });
    return () => {
      current = false;
    };
  }, [keeper, attempt]);

  // Signing out in another tab ends this one too (the storage event fires only in other tabs).
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      keeper.storageChanged(e.key, e.newValue);
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, [keeper]);

  // Using the app moves the idle clock on.
  useEffect(() => {
    if (account === null) return;
    const touch = () => {
      // Coming back to the tab is use; leaving it is not.
      if (document.visibilityState === 'hidden') return;
      keeper.touch();
    };
    window.addEventListener('pointerdown', touch);
    window.addEventListener('keydown', touch);
    document.addEventListener('visibilitychange', touch);
    return () => {
      window.removeEventListener('pointerdown', touch);
      window.removeEventListener('keydown', touch);
      document.removeEventListener('visibilitychange', touch);
    };
  }, [account, keeper]);

  /** What the admin screens (the floor, the stations, the team) need from this account. */
  const all = state.k === 'ready' ? state.locations : NO_PLACES;
  // A real account with several locations is asked which one it works on. The mock's demo
  // accounts are not: they open on every location, as before.
  const asksPlace = __TAMAL_SIGN_IN__ !== 'demo' && all.length > 1;
  // Once a location is picked, every screen opens on it (first in the list); the others stay
  // one choice away for the screens that offer several (the team, the menu).
  const places = useMemo(() => {
    const picked = all.find((l) => l.id === place);
    return picked === undefined ? all : [picked, ...all.filter((l) => l !== picked)];
  }, [all, place]);
  const role = state.k === 'ready' ? state.me.role : 'waiter';
  const staffId = state.k === 'ready' ? (state.me.staff_id ?? null) : null;
  const allLocations = state.k === 'ready' ? state.me.all_locations : true;
  const tenantName = state.k === 'ready' ? state.me.tenant.name : '';
  const adminContext = useMemo(
    () => ({ api, locations: places, allLocations, role, tenantName, staffId, onExpired: expire }),
    [api, places, allLocations, role, tenantName, staffId, expire],
  );

  useEffect(() => {
    if (account === null) return;
    const run = { stopped: false };
    const stopped = () => run.stopped; // read again after an await
    setState({ k: 'loading' });
    void (async () => {
      try {
        const answer = await api.call('getMe');
        // The places to pick from, for an account that may pair a tablet, set up the floor,
        // manage the team or see the storeroom (the kitchen's too).
        const needsPlaces =
          answer.permissions.includes('devices.manage') ||
          answer.permissions.includes('catalog.write') ||
          answer.permissions.includes('staff.manage') ||
          answer.permissions.includes('costing.read') ||
          answer.permissions.includes('inventory.read');
        const locations = !needsPlaces
          ? []
          : answer.all_locations
            ? (await api.listAll('listLocations')).map((l) => ({ id: l.id, name: l.name }))
            : answer.locations;
        if (run.stopped) return;
        const kept = keeper.chosenPlace();
        setPlace(
          locations.find((l) => l.id === kept)?.id ??
            (locations.length === 1 ? (locations[0]?.id ?? null) : null),
        );
        setState({ k: 'ready', me: answer, locations });
      } catch (error) {
        if (run.stopped) return;
        if (isApiError(error) && error.status === 401) {
          // A sign-in that ended leaves nothing for the next account: no place, no QR, no list.
          const out = await rejected();
          if (out === 'unreachable' && !stopped()) {
            setState({ k: 'error', message: S.pairing.offline });
          }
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
  }, [account, api, rejected, keeper, reload]);

  const bar = (
    <>
      {account !== null && asksPlace && place !== null && (
        <button
          type="button"
          className="btn btn-on-dark shell-change"
          onClick={() => {
            leave(() => {
              keeper.forgetPlace();
              setPlace(null);
            });
          }}
        >
          <Icon name="swap" />
          <span>{S.manager.changePlace}</span>
        </button>
      )}
      <button
        type="button"
        className="btn btn-on-dark"
        onClick={() => {
          if (account === null) onBack();
          else leave(signOut);
        }}
      >
        {account === null ? S.manager.back : S.manager.signOut}
      </button>
    </>
  );

  if (account === null && boot !== 'ready') {
    return (
      <Shell center actions={bar}>
        {boot === 'restoring' ? (
          <Spinner />
        ) : (
          <div className="stack narrow">
            <p className="notice notice-error" role="alert">
              {S.manager.restoreOffline}
            </p>
            <button
              type="button"
              className="btn btn-primary btn-pos"
              onClick={() => {
                setAttempt((n) => n + 1);
              }}
            >
              {S.manager.retry}
            </button>
            <button
              type="button"
              className="btn btn-outline btn-pos"
              onClick={() => {
                // No internet: the cancel at the server waits for the next time there is.
                keeper.leaveOffline();
                setBoot('ready');
              }}
            >
              {S.manager.signInAgain}
            </button>
          </div>
        )}
      </Shell>
    );
  }

  if (account === null || state.k !== 'ready') {
    return (
      <Shell center actions={bar}>
        {account === null ? (
          <SignIn
            notice={notice}
            onSignedIn={(a) => {
              setNotice(null);
              keeper.begin(a);
              setAccount(a);
            }}
          />
        ) : state.k === 'error' ? (
          <div className="stack narrow">
            <p className="notice notice-error" role="alert">
              {state.message}
            </p>
            <button
              type="button"
              className="btn btn-primary btn-pos"
              onClick={() => {
                setReload((n) => n + 1);
              }}
            >
              {S.manager.retry}
            </button>
          </div>
        ) : (
          <Spinner />
        )}
      </Shell>
    );
  }

  if (asksPlace && place === null) {
    return (
      <Shell center actions={bar}>
        <PlacePicker
          locations={all}
          onPick={(id) => {
            keeper.choosePlace(id);
            setPlace(id);
          }}
        />
      </Shell>
    );
  }

  const goTo = (key: string) => {
    const run = () => {
      if (key !== 'devices') setSaved(false);
      go(key);
    };
    if (key === current?.key) run();
    else leave(run);
  };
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
      <DevicesTitle focus={onDevices && moved} />
      {saved && (
        <p className="notice notice-ok manager-note" role="status">
          {S.manager.settingsSaved}
        </p>
      )}
      <PairTablet
        api={api}
        locations={places}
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
        locations={places}
        watching={pending !== null}
        pending={pending}
        onExpired={expire}
        onList={onList}
      />
    </div>
  );

  const screen = (() => {
    if (current === null) {
      return (
        <div className="module-error card card-glass">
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
            setLeaving(null); // the question was open while it was being saved
            go('devices');
          }}
          onCancel={() => {
            go('devices');
          }}
          onUnsaved={setUnsaved}
        />
      );
    }
    if (current.key !== 'devices') {
      return (
        <ModuleView
          destination={current}
          headingLevel={1}
          focus={moved}
          section={section}
          onSection={goSection}
          toModule={(id) =>
            destinations.some((d) => d.key === id)
              ? () => {
                  go(id);
                }
              : undefined
          }
        />
      );
    }
    return null;
  })();

  // the screen's own filter first; a screen without one is on the branch the person picked
  const working = all.find((l) => l.id === place)?.name;
  const branchName = onScreen === undefined ? working : onScreen;
  const branchLabel =
    all.length < 2 || branchName === undefined
      ? undefined
      : branchName === null
        ? 'Todas las sucursales'
        : /^sucursal\b/i.test(branchName)
          ? branchName
          : `Sucursal ${branchName}`;

  return (
    <Shell
      context={{ strong: state.me.user.name, rest: state.me.tenant.name }}
      branch={branchLabel}
      actions={bar}
      nav={
        <Navigation
          destinations={destinations}
          current={current}
          left={left}
          pendingAlerts={pendingAlerts}
          onGo={goTo}
        />
      }
    >
      <ConnectionNote tablet={false} />
      <AdminContext.Provider value={adminContext}>{screen}</AdminContext.Provider>
      {keepDevices && devices}
      {unsaved !== null && (
        <SystemBack
          onBack={() => {
            goTo('devices');
          }}
        />
      )}
      {leaving !== null && (
        <LeaveSettings
          sent={unsaved === 'sent'}
          onLeave={() => {
            setLeaving(null);
            leaving.run();
          }}
          onStay={() => {
            setLeaving(null);
          }}
        />
      )}
      <Toaster
        mobileOffset={{ bottom: 'calc(80px + env(safe-area-inset-bottom))' }} // over the phone's bar, not on it
        position="bottom-right"
        style={
          {
            '--normal-bg': 'var(--card)',
            '--normal-text': 'var(--foreground)',
            '--normal-border': 'var(--border)',
            fontFamily: 'var(--font-sans)',
          } as CSSProperties
        }
      />
    </Shell>
  );
}
