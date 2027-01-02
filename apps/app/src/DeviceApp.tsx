import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PinSession, PosStaff } from '@tamal/api-client';
import { makeApi } from './api';
import { connectionStatus } from './connectivity/connectivity';
import { useConnectivity } from './connectivity/store';
import { codeFromLocation, isTypedCode } from './device/pairingLink';
import { IndexedDbKeyValue } from './device/store';
import { forgetLocal, localSync, rememberSession, useSyncState } from './local/store';
import { syncApiOf } from './local/sync';
import { repriceOnDevice } from './local/orderStore';
import { createPickerRefresh } from './device/pickerRefresh';
import { accessChanged, accessLost } from './device/staffList';
import {
  checkPaired,
  refreshStaff,
  type StaffRefresh,
  startStaffRefresh,
  unpairedBy,
} from './device/sync';
import { type Paired, type Secrets, Tablet, type UnpairedReason } from './device/tablet';
import { StaffTokens } from './pin/pinSession';
import { dropHeld, holdFor, onKitchenScreen } from './pin/resume';
import { useIdleLock } from './pin/useIdleLock';
import { HomeScreen } from './screens/HomeScreen';
import { HeldServes } from './modules/pos/HeldServes';
import { ScheduledPrint } from './modules/pos/ScheduledPrint';
import { LockScreen } from './screens/LockScreen';
import { PairScreen } from './screens/PairScreen';
import { ScanScreen } from './screens/ScanScreen';
import { TypeCodeScreen } from './screens/TypeCodeScreen';
import { WelcomeScreen } from './screens/WelcomeScreen';
import { S } from './strings';
import { Shell, Spinner } from './ui/Shell';

type View =
  | { k: 'loading' }
  /** `badLink`: opened from a `/p` link whose code is not a Tamal pairing code. */
  | { k: 'welcome'; unpaired: UnpairedReason | null; badLink?: boolean }
  | { k: 'scan' }
  /** A register with no camera types the manager's code (#319). */
  | { k: 'type' }
  | { k: 'pair'; code: string }
  | { k: 'device' };

/**
 * Staff and verifiers are downloaded whole this often while the app is open (and at every
 * start). Since #1764 a change arrives sooner with the sync's pull (`onStaff`) and when the
 * picker shows; this is the fallback.
 */
const REFRESH_MS = 5 * 60_000;

const tablet = new Tablet(new IndexedDbKeyValue());

/**
 * A pairing link the page was opened with (`/p#<code>`), read once when the app loads; the
 * token is then taken out of the address bar and the history.
 */
const START_CODE = codeFromLocation(window.location.pathname, window.location.hash);
/** A `/p` link with a damaged or cut code: say so instead of the plain welcome. */
const START_BAD_LINK = window.location.pathname === '/p' && START_CODE === null;
// The visited link can stay in the browser's own history list: accepted, the code lives 5
// minutes and works once (docs/decisions/pos-auth-pairing.md, 2026-12-13, #627).
if (window.location.pathname === '/p') window.history.replaceState(null, '', '/');

/** The tablet: paired or not, locked or with someone in. */
export function DeviceApp({ onManager }: { onManager: () => void }) {
  const [view, setView] = useState<View>({ k: 'loading' });
  const [device, setDevice] = useState<{ paired: Paired; secrets: Secrets } | null>(null);
  const [staff, setStaff] = useState<PosStaff[] | null>(null);
  const [online, setOnline] = useState(true);
  // The staff refresh may wait up to 5 minutes after a start (#774): the sync tells at once.
  // So does the sync, but only once the local database is open: the start-up check below and
  // the connectivity store tell before that (#822).
  const syncUnreachable = useSyncState().problem === 'unreachable';
  const connection = connectionStatus(useConnectivity());
  const unreachable = syncUnreachable || connection !== 'online';
  const [person, setPerson] = useState<{ who: PosStaff; tokens: StaffTokens } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // D27: who the idle lock sent away, so their PIN returns to the screen they had open.
  const [returning, setReturning] = useState<string | null>(null);

  const tokenRef = useRef<string | null>(null);
  tokenRef.current = device?.secrets.token ?? null;
  const tokensRef = useRef<StaffTokens | null>(null);
  tokensRef.current = person?.tokens ?? null;

  const api = useMemo(
    () =>
      makeApi({
        device: () => tokenRef.current,
        user: () => tokensRef.current?.token() ?? null,
      }),
    [],
  );

  const unpair = useCallback((reason: UnpairedReason) => {
    // Nothing of the location stays on a tablet that left it (#142).
    forgetLocal();
    // Nobody returns to a screen of the location the tablet left (D27).
    dropHeld();
    setReturning(null);
    setDevice(null);
    setPerson(null);
    setStaff(null);
    setView({ k: 'welcome', unpaired: reason });
  }, []);

  /** For screens whose calls use the device token: true when it said "not paired". */
  const onDeviceError = useCallback(
    (error: unknown) => {
      const reason = unpairedBy(error);
      if (reason === null) return false;
      void tablet.forget(reason).then(() => {
        unpair(reason);
      });
      return true;
    },
    [unpair],
  );

  // Start: a pairing link (`/p#<code>`) or what the tablet already knows.
  useEffect(() => {
    const code = START_CODE;
    void (async () => {
      const known = await tablet.load();
      if (known !== null) {
        setDevice(known);
        setStaff((await tablet.loadStaff())?.staff ?? null);
        // A QR opened on a tablet that is already paired: say why nothing changes.
        if (code !== null) setNotice(S.lock.alreadyPaired(known.paired.location.name));
        setView({ k: 'device' });
        return;
      }
      // Not paired: whatever an earlier pairing left (an app killed mid-un-pairing) goes.
      forgetLocal();
      if (code !== null) {
        setView({ k: 'pair', code });
      } else {
        setView({
          k: 'welcome',
          unpaired: await tablet.unpairedReason(),
          badLink: START_BAD_LINK,
        });
      }
    })();
  }, []);

  /** Shows the staff list the tablet keeps now. */
  const showSaved = useCallback(async () => {
    const fresh = (await tablet.loadStaff())?.staff ?? null;
    // The same list is not a new list: a new one rebuilds the PIN check under a sheet and
    // wipes the digits a manager is typing (#727). Compared by content, never shown.
    setStaff((now) => (JSON.stringify(now) === JSON.stringify(fresh) ? now : fresh));
  }, []);

  // While paired: take the staff list again now and then; notice an un-pairing.
  const paired = device?.paired ?? null;
  useEffect(() => {
    if (paired === null) return;
    let stopped = false;
    const onResult = async (result: StaffRefresh) => {
      if (stopped) return;
      if (result === 'ok') {
        setOnline(true);
        await showSaved();
      } else if (result === 'later') {
        setOnline(false);
      } else {
        unpair(result);
      }
    };
    const stop = startStaffRefresh({
      api,
      tablet,
      paired,
      everyMs: REFRESH_MS,
      onResult: (result) => void onResult(result),
    });
    return () => {
      stopped = true;
      stop();
    };
  }, [api, paired, unpair, showSaved]);

  // #1764 ("personal-al-momento"): the "¿Quién eres?" picker asks for the staff list when it
  // shows (a sync cycle, at most every 15 s) and on "¿No apareces? Actualizar" (also the whole
  // list, downloaded). What arrives reaches the screen through `onStaff` and `showSaved`.
  const pickerRefresh = useMemo(() => {
    if (paired === null) return undefined;
    return createPickerRefresh({
      now: Date.now,
      pull: async () => {
        await localSync.syncNow();
        // A sync that another tab ran or that brought nothing still leaves the saved list newer
        // than the screen's at times: show what the tablet keeps now.
        await showSaved();
        return localSync.getState().problem === null;
      },
      download: async () => {
        const result = await refreshStaff(api, tablet, paired);
        if (result === 'ok') {
          setOnline(true);
          await showSaved();
        } else if (result === 'later') {
          setOnline(false);
        } else {
          unpair(result);
        }
        return result === 'ok';
      },
    });
  }, [api, paired, unpair, showSaved]);

  // At the start: ask the server once with the device token, without waiting for the local
  // database to open (the sync does that first, and cold it can take seconds): an un-paired
  // tablet says so, and a missing network shows through the connectivity store (#822).
  useEffect(() => {
    if (paired === null) return;
    let stopped = false;
    void checkPaired(api, tablet, paired).then((result) => {
      if (stopped) return;
      if (result !== 'ok' && result !== 'later') unpair(result);
    });
    return () => {
      stopped = true;
    };
  }, [api, paired, unpair]);

  // While paired: keep the local database in step with the server, locked or not (#142).
  useEffect(() => {
    if (paired === null) return;
    const stop = localSync.start({
      api: syncApiOf(api, paired.deviceId),
      locationId: paired.location.id,
      onUnpaired: (reason) => {
        void tablet.forget(reason).then(() => {
          unpair(reason);
        });
      },
      // #1764: the staff list rides the sync: a person added or given up shows within a poll
      onStaff: async (change) => {
        const here = paired.location.id; // #1768: saved only while still paired here
        if ('all' in change) await tablet.replaceStaff(change.all, change.at, here);
        else await tablet.mergeStaff(change.upserts, change.deletedIds, change.at, here);
        // Always, even when this tab saved nothing: another tab of the same tablet may have
        // saved the change first (one list, shared storage), and this screen must show it.
        // #1768: a person signed in who left it is signed out (the effect on `staff` below).
        await showSaved();
      },
      // TM-2129: a new menu reprices this tablet's unsent lines, locked or not
      onMenu: async () => {
        await repriceOnDevice(paired.deviceId);
      },
    });
    void localSync.syncNow();
    return stop;
  }, [api, paired, unpair, showSaved]);

  const lock = useCallback((message: string | null) => {
    // A lock the person asked for, or a session that ended, starts from Mesas.
    dropHeld();
    setReturning(null);
    setPerson(null);
    setNotice(message);
  }, []);
  const personId = person?.who.id ?? null;
  // #1768: a person given up in Personal (or moved off the location) while signed in is signed
  // out as soon as the tablet's list says so (the next sync, seconds), back to "¿Quién eres?"
  // with a notice; so is one the idle lock was holding the screen for. The server already
  // refuses them. What they recorded stays in the outbox and goes up as usual.
  const accessGone =
    (personId !== null && accessLost(staff, personId)) ||
    (person === null && returning !== null && accessLost(staff, returning));
  useEffect(() => {
    if (accessGone) lock(S.lock.accessChanged);
  }, [accessGone, lock]);
  const idle = useCallback(() => {
    lock(S.lock.idle);
    if (personId !== null) {
      holdFor(personId);
      setReturning(personId);
    }
  }, [lock, personId]);
  // #1798: a lock that keeps the person's place, as the idle lock (the clock was put right)
  const homeLock = useCallback(
    (message: string | null, keepPlace = false) => {
      lock(message);
      if (keepPlace && personId !== null) {
        holdFor(personId);
        setReturning(personId);
      }
    },
    [lock, personId],
  );
  // TM-2312: one whose role or powers a manager changed in Personal is signed out the same way at
  // the next sync, keeping their place: their PIN then opens the new role's screens. The server
  // judges each push by the roles held when it arrives (#2316: earlier facts are judged again).
  const powersChanged = person !== null && accessChanged(staff, person.who);
  useEffect(() => {
    if (powersChanged) homeLock(S.lock.accessChanged, true);
  }, [powersChanged, homeLock]);
  // TM-1450: Cocina is a wall display; its tickets stay on screen. Every other place locks.
  useIdleLock(person !== null, idle, onKitchenScreen);
  const somebodyElse = useCallback(() => {
    dropHeld();
    setReturning(null);
  }, []);

  const enter = useCallback(
    (picked: PosStaff, session: PinSession) => {
      // TM-2312: their entry in the list now, so a role changed while the PIN pad was open
      // starts the session with the new role, not the copy taken when their name was picked.
      const who = staff?.find((p) => p.id === picked.id) ?? picked;
      if (who.id !== returning) dropHeld();
      setReturning(null);
      const tokens = new StaffTokens((s) => api.call('startPinSession', { body: s }), session);
      // Written down first, so the first order this person sends finds its session on the way.
      void rememberSession(session).then(() => {
        setNotice(null);
        setPerson({ who, tokens });
      });
    },
    [api, returning, staff],
  );

  switch (view.k) {
    case 'loading':
      return (
        <Shell center>
          <Spinner />
        </Shell>
      );
    case 'welcome':
      return (
        <WelcomeScreen
          unpaired={view.unpaired}
          badLink={view.badLink === true}
          onScan={() => {
            setView({ k: 'scan' });
          }}
          onType={() => {
            setView({ k: 'type' });
          }}
          onManager={onManager}
        />
      );
    case 'type':
      return (
        <TypeCodeScreen
          onCode={(code) => {
            setView({ k: 'pair', code });
          }}
          onCancel={() => {
            setView({ k: 'welcome', unpaired: null });
          }}
        />
      );
    case 'scan':
      return (
        <ScanScreen
          onType={() => {
            setView({ k: 'type' });
          }}
          onCode={(code) => {
            setView({ k: 'pair', code });
          }}
          onCancel={() => {
            setView({ k: 'welcome', unpaired: null });
          }}
        />
      );
    case 'pair':
      return (
        <PairScreen
          code={view.code}
          tablet={tablet}
          onPaired={(d) => {
            setDevice(d);
            setOnline(true);
            void tablet.loadStaff().then((s) => {
              setStaff(s?.staff ?? null);
              setView({ k: 'device' });
            });
          }}
          onScanAgain={() => {
            setView({ k: isTypedCode(view.code) ? 'type' : 'scan' });
          }}
          onCancel={() => {
            setView({ k: 'welcome', unpaired: null });
          }}
        />
      );
    case 'device':
      if (device === null) return null;
      return (
        <>
          {/* #1649: the scheduled kitchen tickets come out while locked or in any module. */}
          <ScheduledPrint deviceId={device.paired.deviceId} />
          {/* #1762: the "Lista para servir" taps a closed page could not save. */}
          <HeldServes deviceId={device.paired.deviceId} />
          {person === null ? (
            <LockScreen
              paired={device.paired}
              verifierKeyB64={device.secrets.verifierKeyB64}
              staff={staff}
              tablet={tablet}
              online={online && !unreachable}
              notice={notice}
              returning={returning}
              onSomebodyElse={somebodyElse}
              onEnter={enter}
              onRefresh={pickerRefresh}
            />
          ) : (
            <HomeScreen
              paired={device.paired}
              person={person.who}
              staff={staff}
              tablet={tablet}
              verifierKeyB64={device.secrets.verifierKeyB64}
              tokens={person.tokens}
              api={api}
              onLock={homeLock}
              onDeviceError={onDeviceError}
            />
          )}
        </>
      );
  }
}
