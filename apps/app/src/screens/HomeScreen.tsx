import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { type ApiClient, isApiError, type Permission, type PosStaff } from '@tamal/api-client';
import type { Paired, Tablet } from '../device/tablet';
import { createAuthority } from '../pin/authority';
import { heldDestination, heldOffice, noteWhere } from '../pin/resume';
import { destinationsFor, landingFor, posOnly, withoutTokenPlaces } from '../modules/access';
import { PosContext, type PosContextValue } from '../modules/pos/PosContext';
import { openRequest } from '../modules/pos/openRequest';
import { ReadyLine, useReadyNotice } from '../modules/pos/ReadyNotice';
import type { ReadyTable } from '../modules/pos/floor/readyNotice';
import { ReceivedLine, useReceivedNotice } from '../modules/pos/ReceivedNotice';
import type { ReceivedTable } from '../modules/pos/floor/receivedTable';
import { useWaitersCollect, withWaiterCollect } from '../modules/pos/waiterCollect';
import { sessionApi, TabletErpContext, type TabletErpValue } from '../shell/tabletErp';
import { ClockRefused, measuredClockGap, PinAgain, type StaffTokens } from '../pin/pinSession';
import { CLOCK_ES, CLOCK_RIGHT_MS, clockNoteOf, lockAfterPinAgain } from '../pin/clockNote';
import { serverClockMoves, stampingBroken } from '../local/serverClock';
import { ClockNote } from '../shell/ClockNote';
import { useBackGuard } from '../shell/backGesture';
import { ExitHint } from '../shell/ExitHint';
import { connectionStatus } from '../connectivity/connectivity';
import { useConnectivity } from '../connectivity/store';
import { ConnectionNote } from '../shell/ConnectionNote';
import { type EmptyState, emptyStateFor } from '../shell/emptyState';
import { ModuleView } from '../shell/ModuleView';
import { LeaveButton } from './LeaveButton';
import { Navigation } from '../shell/Navigation';
import { goTo } from '../shell/reselect';
import { SyncNote } from '../shell/SyncNote';
import type { TabletsSource } from '../shell/TabletsPanel';
import { maySeeTablets } from '../local/tablets';
import { DrawerClosedChip } from '../shell/DrawerClosedChip';
import { askFloatFocus, showsDrawerClosed, useDrawerState } from '../local/drawerState';
import { useDestination } from '../shell/useDestination';
import { ROLE_ES, S } from '../strings';
import { Shell } from '../ui/Shell';

interface Props {
  paired: Paired;
  person: PosStaff;
  /** The people of this location, for the manager PIN that allows a void. */
  staff: readonly PosStaff[] | null;
  tablet: Tablet;
  verifierKeyB64: string;
  tokens: StaffTokens;
  api: ApiClient;
  /** `keepPlace`: the same person's PIN returns to the screen that was open (as an idle lock). */
  onLock: (notice: string | null, keepPlace?: boolean) => void;
  /** A device-token answer said the tablet is no longer paired. */
  onDeviceError: (error: unknown) => boolean;
}

const CHECK_EVERY_MS = 60_000;
const NONE: readonly Permission[] = [];

/** The text for a person with no place to show; the title always comes with its body. */
function EmptyNote({ state }: { state: EmptyState }) {
  if (state === 'none') return null;
  if (state === 'waiting') return <p className="home-next">{S.shell.waiting}</p>;
  const failedAsk = state === 'failed';
  return (
    <div className="home-next">
      <h2 className="title">
        {failedAsk ? S.shell.loadPlacesFailedTitle : S.shell.noModulesTitle}
      </h2>
      <p>{failedAsk ? S.shell.loadPlacesFailedBody : S.shell.noModulesBody}</p>
    </div>
  );
}

/**
 * Where a person lands after their PIN: the app's frame, with the places this PIN session may
 * use. What the navigation shows comes from `GET /v1/me` (a PIN session holds less than the
 * role); until it answers, only the POS, from what the tablet knows. It also keeps the PIN
 * session's back-office token alive (asking again when it runs out) and locks with "Escribe tu
 * PIN de nuevo." when the server says the session is over. #1798: a first token refused because
 * the tablet's clock is off does not lock; the person keeps selling (see `ClockRefused`).
 */
export function HomeScreen({
  paired,
  person,
  staff,
  tablet,
  verifierKeyB64,
  tokens,
  api,
  onLock,
  onDeviceError,
}: Props) {
  /** What the server says this PIN session may use; null until it answers. */
  const [held, setHeld] = useState<readonly Permission[] | null>(null);
  /** The last ask for the places got an answer that was not the places (403, 500). */
  const [failed, setFailed] = useState(false);
  /**
   * #1798: the server refused this session's first token and the tablet's clock explains it (the
   * server's clock less the tablet's); null otherwise. The person keeps selling; the places that
   * need the token wait, and a note says how to fix the clock.
   */
  const [clockOff, setClockOff] = useState<number | null>(null);
  const waitingOnClock = useRef(false);
  // TM-2153: the sales are stamped right now, so the token is given; the note stays while the
  // measured gap says the tablet's hour is wrong (read again when the offset moves).
  useSyncExternalStore(
    serverClockMoves.subscribe,
    serverClockMoves.getVersion,
    serverClockMoves.getVersion,
  );
  const note = clockNoteOf(clockOff, measuredClockGap());
  // The hour was fixed mid-session (what this PIN stamps would now fall before the PIN itself),
  // or the PIN was typed before the gap was known: the next PIN stamps on the server's clock.
  const restamp = stampingBroken(CLOCK_RIGHT_MS);
  useEffect(() => {
    if (restamp !== null) onLock(restamp === 'fixed' ? CLOCK_ES.fixed : CLOCK_ES.learned, true);
  }, [restamp, onLock]);

  useEffect(() => {
    let stopped = false;
    async function check() {
      try {
        let me;
        try {
          me = await api.call('getMe');
        } catch (error) {
          // The token ran out early: ask once more with the same PIN session.
          if (!isApiError(error) || error.code !== 'session_expired') throw error;
          tokens.forget();
          me = await api.call('getMe');
        }
        if (!stopped) {
          waitingOnClock.current = false;
          setClockOff(null);
          setHeld(me.permissions);
          setFailed(false);
        }
      } catch (error) {
        if (stopped) return;
        if (error instanceof ClockRefused) {
          waitingOnClock.current = true;
          setClockOff(error.offsetMs);
        } else if (error instanceof PinAgain) {
          // #1798: once the clock is right, the session it stamped wrong will never get its
          // token: the same person's PIN, once, takes them back to where they were
          const how = lockAfterPinAgain(
            waitingOnClock.current,
            measuredClockGap(),
            error.messageEs,
          );
          onLock(how.notice, how.keepPlace);
        } else if (isApiError(error) && error.code === 'session_expired') onLock(error.messageEs);
        else if (!onDeviceError(error)) {
          // No places came back (403, 500, a timeout). With no connection the text is still the
          // waiting one; once online, this one says the ask failed and is repeated.
          setFailed(true);
        }
      }
    }
    void check();
    const t = window.setInterval(() => void check(), CHECK_EVERY_MS);
    // #1798: the tablet's clock moved (a sync answer measured it again): a token waiting on it
    // is asked for at once, not at the next minute
    const unsubscribe = serverClockMoves.subscribe(() => {
      if (waitingOnClock.current) void check();
    });
    return () => {
      stopped = true;
      window.clearInterval(t);
      unsubscribe();
    };
  }, [api, tokens, onLock, onDeviceError]);

  const unpairIfRevoked = useCallback(
    (error: unknown): never => {
      if (isApiError(error) && error.code === 'device_revoked') onDeviceError(error);
      throw error;
    },
    [onDeviceError],
  );
  const conn = useConnectivity();
  const destinations = useMemo(() => {
    const all = destinationsFor(held ?? posOnly(person.permissions));
    // #1798: no token while the clock is off: Ventas de hoy waits for it
    return clockOff === null ? all : withoutTokenPlaces(all);
  }, [held, person.permissions, clockOff]);
  // D27: after an idle lock the same person's PIN returns to the place they had open.
  const [backTo] = useState(() => heldDestination(person.id) ?? undefined);
  const [officeWas] = useState(() => heldOffice(person.id));
  // TM-1441: a cook with no earlier place lands on Cocina, not on the first stock screen.
  // The place the person held before the lock wins once it is on offer (the list is shorter until
  // `GET /v1/me` answers); until then a cook is on Cocina.
  const preferred = destinations.some((d) => d.key === backTo) ? backTo : landingFor(destinations);
  const { current, go, moved, section, goSection, left, office } = useDestination(
    destinations,
    preferred,
    officeWas,
  );
  // TM-2140: the system Back steps back inside the POS; a second one in a row leaves.
  useBackGuard();
  const currentKey = current?.key ?? null;
  useEffect(() => {
    noteWhere({ destination: currentKey, office });
  }, [currentKey, office]);
  // TM-2108: a dish of her own tables marked Listo: a line on any screen and a dot on Mesas.
  const floorKey = destinations.find((d) => d.key === 'pos.floor')?.key;
  const ready = useReadyNotice(person.id, floorKey !== undefined);
  const dotted = useMemo(
    () => (ready.anyReady && floorKey !== undefined ? new Set([floorKey]) : undefined),
    [ready.anyReady, floorKey],
  );
  const seeReady = (tables: readonly ReadyTable[]) => {
    const [only] = tables;
    openRequest.ask(
      tables.length === 1 && only !== undefined
        ? { orderId: only.orderId, tableId: only.tableId, tableLabel: only.label }
        : 'floor',
    );
    ready.dismiss(tables);
    if (floorKey !== undefined && current?.key !== floorKey) go(floorKey);
  };
  // TM-2337: a table another waiter handed over to her: a notice until tapped, a line on its tile.
  const received = useReceivedNotice(person.id, floorKey !== undefined);
  const seeReceived = (tables: readonly ReceivedTable[]) => {
    const [only] = tables;
    openRequest.ask(
      tables.length === 1 && only !== undefined
        ? { orderId: only.orderId, tableId: only.tableId, tableLabel: only.label }
        : 'floor',
    );
    received.dismiss(tables);
    if (floorKey !== undefined && current?.key !== floorKey) go(floorKey);
  };
  // What every order the POS writes records: this person, on this tablet.
  // The server's word once it answered; until then what the snapshot gave this person. Keyed by
  // its content: the check repeats every minute and a same list must not rebuild the context
  // (a void sheet would lose the PIN being typed).
  const permissionKey = (held ?? person.permissions).join(',');
  const permissions = useMemo<readonly Permission[]>(
    () => (permissionKey === '' ? [] : (permissionKey.split(',') as Permission[])),
    [permissionKey],
  );
  // #1250: a waiter's POS screens hold `pos.pay` while the location lets waiters collect. Only
  // the POS reads this list; the business screens above keep what the server said.
  const waitersCollect = useWaitersCollect();
  const posPermissions = useMemo(
    () => withWaiterCollect(permissions, person.role, waitersCollect),
    [permissions, person.role, waitersCollect],
  );
  const authority = useMemo(
    () => createAuthority(tablet, staff, verifierKeyB64),
    [tablet, staff, verifierKeyB64],
  );
  const pos = useMemo<PosContextValue>(
    () => ({
      staffId: person.id,
      deviceId: paired.deviceId,
      folioPrefix: paired.folioPrefix,
      permissions: posPermissions,
      collectsAtTable: waitersCollect && person.role === 'waiter',
      pinSession: tokens.session,
      staff,
      authority,
      // These two use the device token alone: a revoked tablet goes back to pairing (#924).
      refundQr: (name, args) => api.call(name, args).catch(unpairIfRevoked),
      readRefundQr: (name, args) => api.call(name, args).catch(unpairIfRevoked),
      payLink: (name, args) => api.call(name, args).catch(unpairIfRevoked),
      // #1904: the device token, the manager's PIN session in the body.
      markFacturaDone: (requestId, session) =>
        api
          .call('markFacturaRequestDone', {
            path: { id: requestId },
            body: { pin_session: session },
          })
          .catch(unpairIfRevoked),
    }),
    [
      person.id,
      paired.deviceId,
      paired.folioPrefix,
      posPermissions,
      waitersCollect,
      person.role,
      tokens.session,
      staff,
      authority,
      api,
      unpairIfRevoked,
    ],
  );

  // #1954 (proposed, "caja-cerrada"): this tablet's drawer is not open, said beside the status
  // chips to who may open it, everywhere but Caja (which says it in full); a tap goes to Caja
  const drawer = useDrawerState(paired.deviceId);
  const cashKey = destinations.find((d) => d.key === 'pos.cash')?.key;
  const drawerClosed =
    cashKey !== undefined && currentKey !== cashKey && showsDrawerClosed(posPermissions, drawer);

  const answered = held !== null;
  // The business screens that open on a tablet read through the PIN session's client and hold
  // what the server said for this session (nothing until it answers).
  const erp = useMemo<TabletErpValue>(
    () => ({
      api: sessionApi(api, tokens, onLock, onDeviceError),
      location: paired.location,
      // Only the server's word opens a business screen, never the tablet's own list.
      permissions: answered ? permissions : NONE,
    }),
    [api, tokens, onLock, onDeviceError, paired.location, answered, permissions],
  );
  // #1927 (proposed, "tablets-al-dia"): a manager's tap on the sync chip shows every tablet of
  // the location. Only by the server's word for this session, and not while the clock is off
  // (no token would come).
  const tablets = useMemo<TabletsSource | null>(
    () =>
      clockOff === null && maySeeTablets(erp.permissions)
        ? { load: () => erp.api.call('getLocationTablets', { path: { id: erp.location.id } }) }
        : null,
    [clockOff, erp],
  );

  return (
    <Shell
      posDevice
      context={{ strong: paired.location.name, rest: paired.name }}
      actions={
        <LeaveButton
          onLock={() => {
            // TM-2046: the same person's PIN returns to the screen they left, as after an idle lock
            onLock(null, true);
          }}
        />
      }
      nav={
        <Navigation
          destinations={destinations}
          {...(dotted === undefined ? {} : { dotted })}
          current={current}
          left={left}
          onGo={(key) => {
            // #1806: the place already on screen takes its screen back to its start
            goTo(key, current?.key ?? null, go);
          }}
        />
      }
    >
      <header className="greeting">
        <h1 className="display">{S.home.hello(person.display_name)}</h1>
        <p className="lead">{S.home.where(ROLE_ES[person.role], paired.location.name)}</p>
        <div className="greeting-notes">
          <ConnectionNote tablet />
          <SyncNote tablets={tablets} />
          <DrawerClosedChip
            shown={drawerClosed}
            onOpen={() => {
              if (cashKey === undefined) return;
              askFloatFocus();
              goTo(cashKey, currentKey, go);
            }}
          />
        </div>
      </header>
      <ExitHint />
      <ClockNote offsetMs={note?.offsetMs ?? null} refused={note?.refused ?? true} />
      <ReadyLine tables={ready.shown} onSee={seeReady} />
      <ReceivedLine tables={received.shown} onSee={seeReceived} />
      {current === null ? (
        // Nothing of the POS for this person: the rest needs the server's answer first.
        <EmptyNote
          state={emptyStateFor({ answered: held !== null, failed, status: connectionStatus(conn) })}
        />
      ) : (
        <PosContext.Provider value={pos}>
          {/* #1798: nothing reads through a token that will not come while the clock is off
              (Caja's "Hoy trabajan" stays hidden) */}
          <TabletErpContext.Provider value={clockOff === null ? erp : null}>
            <ModuleView
              destination={current}
              headingLevel={2}
              focus={moved}
              section={section}
              onSection={goSection}
              toModule={(id) => {
                // #1740: Mesas' notice goes to Cocina ("kitchen.screen"); #1859: Reportes goes to
                // Ventas de hoy ("today.screen"). Only those places, and only for who has them.
                if (id !== 'kitchen' && id !== 'today') return undefined;
                const place = destinations.find((d) => d.key.startsWith(`${id}.`));
                return place === undefined
                  ? undefined
                  : () => {
                      go(place.key);
                    };
              }}
            />
          </TabletErpContext.Provider>
        </PosContext.Provider>
      )}
    </Shell>
  );
}
