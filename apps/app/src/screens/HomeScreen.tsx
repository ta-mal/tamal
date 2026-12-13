import { useEffect, useMemo, useState } from 'react';
import { type ApiClient, isApiError, type Permission, type PosStaff } from '@tamal/api-client';
import type { Paired } from '../device/tablet';
import { destinationsFor, posOnly } from '../modules/access';
import { PinAgain, type StaffTokens } from '../pin/pinSession';
import { ConnectionNote } from '../shell/ConnectionNote';
import { ModuleView } from '../shell/ModuleView';
import { Navigation } from '../shell/Navigation';
import { SyncNote } from '../shell/SyncNote';
import { useDestination } from '../shell/useDestination';
import { ROLE_ES, S } from '../strings';
import { Shell } from '../ui/Shell';

interface Props {
  paired: Paired;
  person: PosStaff;
  tokens: StaffTokens;
  api: ApiClient;
  onLock: (notice: string | null) => void;
  /** A device-token answer said the tablet is no longer paired. */
  onDeviceError: (error: unknown) => boolean;
}

const CHECK_EVERY_MS = 60_000;

/**
 * Where a person lands after their PIN: the app's frame, with the places this PIN session may
 * use. What the navigation shows comes from `GET /v1/me` (a PIN session holds less than the
 * role); until it answers, only the POS, from what the tablet knows. It also keeps the PIN
 * session's back-office token alive (asking again when it runs out) and locks with "Escribe tu
 * PIN de nuevo." when the server says the session is over.
 */
export function HomeScreen({ paired, person, tokens, api, onLock, onDeviceError }: Props) {
  /** What the server says this PIN session may use; null until it answers. */
  const [held, setHeld] = useState<readonly Permission[] | null>(null);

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
        if (!stopped) setHeld(me.permissions);
      } catch (error) {
        if (stopped) return;
        if (error instanceof PinAgain) onLock(error.messageEs);
        else if (isApiError(error) && error.code === 'session_expired') onLock(error.messageEs);
        else onDeviceError(error);
      }
    }
    void check();
    const t = window.setInterval(() => void check(), CHECK_EVERY_MS);
    return () => {
      stopped = true;
      window.clearInterval(t);
    };
  }, [api, tokens, onLock, onDeviceError]);

  const destinations = useMemo(
    () => destinationsFor(held ?? posOnly(person.permissions)),
    [held, person.permissions],
  );
  const { current, go, moved } = useDestination(destinations);

  return (
    <Shell
      context={{ strong: paired.location.name, rest: paired.name }}
      actions={
        <button
          type="button"
          className="btn btn-on-dark"
          onClick={() => {
            onLock(null);
          }}
        >
          {S.home.lock}
        </button>
      }
      nav={<Navigation destinations={destinations} current={current} onGo={go} />}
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
        // TODO: #668 pick the text by connection status, and show the title with the body.
        <p className="home-next">{held === null ? S.shell.waiting : S.shell.noModulesBody}</p>
      ) : (
        <ModuleView destination={current} headingLevel={2} focus={moved} />
      )}
    </Shell>
  );
}
