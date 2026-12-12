import { useEffect, useState } from 'react';
import { type ApiClient, isApiError, type PosStaff } from '@tamal/api-client';
import { isTryLater } from '../api';
import type { Paired } from '../device/tablet';
import { PinAgain, type StaffTokens } from '../pin/pinSession';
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
 * Where a person lands after their PIN, until the sale screens exist. It keeps the PIN session's
 * back-office token alive (asking again when it runs out) and locks with "Escribe tu PIN de
 * nuevo." when the server says the session is over.
 */
export function HomeScreen({ paired, person, tokens, api, onLock, onDeviceError }: Props) {
  const [online, setOnline] = useState<boolean | null>(null);

  useEffect(() => {
    let stopped = false;
    async function check() {
      try {
        try {
          await api.call('getMe');
        } catch (error) {
          // The token ran out early: ask once more with the same PIN session.
          if (!isApiError(error) || error.code !== 'session_expired') throw error;
          tokens.forget();
          await api.call('getMe');
        }
        if (!stopped) setOnline(true);
      } catch (error) {
        if (stopped) return;
        if (error instanceof PinAgain) onLock(error.messageEs);
        else if (isApiError(error) && error.code === 'session_expired') onLock(error.messageEs);
        else if (!onDeviceError(error)) setOnline(isTryLater(error) ? false : null);
      }
    }
    void check();
    const t = window.setInterval(() => void check(), CHECK_EVERY_MS);
    return () => {
      stopped = true;
      window.clearInterval(t);
    };
  }, [api, tokens, onLock, onDeviceError]);

  return (
    <Shell
      context={{ strong: paired.location.name, rest: S.tablet(paired.name, paired.folioPrefix) }}
    >
      <section className="home stack" aria-labelledby="home-title">
        <h1 id="home-title" className="display">
          {S.home.hello(person.display_name)}
        </h1>
        <p className="lead">{S.home.where(ROLE_ES[person.role], paired.location.name)}</p>
        {online === true && <span className="chip chip-ok">{S.home.online}</span>}
        {online === false && <span className="chip chip-warn">{S.home.offline}</span>}
        <p className="home-next">{S.home.next}</p>
        <button
          type="button"
          className="btn btn-primary btn-pos home-lock"
          onClick={() => {
            onLock(null);
          }}
        >
          {S.home.lock}
        </button>
      </section>
    </Shell>
  );
}
