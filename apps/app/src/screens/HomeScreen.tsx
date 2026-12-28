import { useCallback, useEffect, useMemo, useState } from 'react';
import { type ApiClient, isApiError, type Permission, type PosStaff } from '@tamal/api-client';
import type { Paired, Tablet } from '../device/tablet';
import { createAuthority } from '../pin/authority';
import { heldDestination, noteWhere } from '../pin/resume';
import { destinationsFor, landingFor, posOnly } from '../modules/access';
import { PosContext, type PosContextValue } from '../modules/pos/PosContext';
import { useWaitersCollect, withWaiterCollect } from '../modules/pos/waiterCollect';
import { sessionApi, TabletErpContext, type TabletErpValue } from '../shell/tabletErp';
import { PinAgain, type StaffTokens } from '../pin/pinSession';
import { connectionStatus } from '../connectivity/connectivity';
import { useConnectivity } from '../connectivity/store';
import { ConnectionNote } from '../shell/ConnectionNote';
import { type EmptyState, emptyStateFor } from '../shell/emptyState';
import { ModuleView } from '../shell/ModuleView';
import { LeaveButton } from './LeaveButton';
import { Navigation } from '../shell/Navigation';
import { goTo } from '../shell/reselect';
import { SyncNote } from '../shell/SyncNote';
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
  onLock: (notice: string | null) => void;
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
 * PIN de nuevo." when the server says the session is over.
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
          setHeld(me.permissions);
          setFailed(false);
        }
      } catch (error) {
        if (stopped) return;
        if (error instanceof PinAgain) onLock(error.messageEs);
        else if (isApiError(error) && error.code === 'session_expired') onLock(error.messageEs);
        else if (!onDeviceError(error)) {
          // No places came back (403, 500, a timeout). With no connection the text is still the
          // waiting one; once online, this one says the ask failed and is repeated.
          setFailed(true);
        }
      }
    }
    void check();
    const t = window.setInterval(() => void check(), CHECK_EVERY_MS);
    return () => {
      stopped = true;
      window.clearInterval(t);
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
  const destinations = useMemo(
    () => destinationsFor(held ?? posOnly(person.permissions)),
    [held, person.permissions],
  );
  // D27: after an idle lock the same person's PIN returns to the place they had open.
  const [backTo] = useState(() => heldDestination(person.id) ?? undefined);
  // TM-1441: a cook with no earlier place lands on Cocina, not on the first stock screen.
  // The place the person held before the lock wins once it is on offer (the list is shorter until
  // `GET /v1/me` answers); until then a cook is on Cocina.
  const preferred = destinations.some((d) => d.key === backTo) ? backTo : landingFor(destinations);
  const { current, go, moved } = useDestination(destinations, preferred);
  const currentKey = current?.key ?? null;
  useEffect(() => {
    noteWhere({ destination: currentKey });
  }, [currentKey]);
  const mineKey = destinations.find((d) => d.key === 'pos.mine')?.key;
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
          .call('markFacturaRequestDone', { path: { id: requestId }, body: { pin_session: session } })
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

  return (
    <Shell
      posDevice
      context={{ strong: paired.location.name, rest: paired.name }}
      actions={
        <LeaveButton
          staffId={person.id}
          onLock={() => {
            onLock(null);
          }}
          onSeeTables={
            mineKey === undefined
              ? null
              : () => {
                  go(mineKey);
                }
          }
        />
      }
      nav={
        <Navigation
          destinations={destinations}
          current={current}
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
          <SyncNote />
        </div>
      </header>
      {current === null ? (
        // Nothing of the POS for this person: the rest needs the server's answer first.
        <EmptyNote
          state={emptyStateFor({ answered: held !== null, failed, status: connectionStatus(conn) })}
        />
      ) : (
        <PosContext.Provider value={pos}>
          <TabletErpContext.Provider value={erp}>
            <ModuleView
              destination={current}
              headingLevel={2}
              focus={moved}
              toModule={(id) => {
                // #1740: Mesas' notice goes to Cocina ("kitchen.screen"). Only that place: the
                // ERP screens on the tablet keep the links they had (none).
                if (id !== 'kitchen') return undefined;
                const place = destinations.find((d) => d.key.startsWith('kitchen.'));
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
