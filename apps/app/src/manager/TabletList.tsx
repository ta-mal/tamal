import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiClient, type Device, isApiError, type LocationRef } from '@tamal/api-client';
import { S } from '../strings';
import { Spinner } from '../ui/Shell';
import { activeTablets, newlyPaired, pairedOn, seenText } from './tablets';

interface Props {
  api: ApiClient;
  locations: LocationRef[];
  /** A pairing QR is on screen: look again every few seconds to show the tablet that pairs. */
  watching: boolean;
  /** The manager's sign-in ended (`401`). */
  onExpired: () => void;
}

const WATCH_MS = 5000;

type Note = { text: string; tone: 'ok' | 'error' } | null;

/**
 * The location's paired tablets (`GET /v1/devices`) and un-pairing one (`DELETE
 * /v1/devices/{id}`, contract 5.8), after the manager confirms in the row itself.
 */
export function TabletList({ api, locations, watching, onExpired }: Props) {
  const [tablets, setTablets] = useState<Device[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);
  const last = useRef<Device[] | null>(null);
  const placeOf = new Map(locations.map((l) => [l.id, l.name]));

  const problem = useCallback(
    (error: unknown, fallback: string): string | null => {
      if (isApiError(error) && error.status === 401) {
        onExpired();
        return null;
      }
      return isApiError(error) && !error.unreachable ? error.messageEs : fallback;
    },
    [onExpired],
  );

  const load = useCallback(
    async (alive: () => boolean) => {
      try {
        const now = activeTablets(await api.listAll('listDevices'));
        if (!alive()) return;
        const fresh = newlyPaired(last.current, now);
        last.current = now;
        setTablets(now);
        setFailed(null);
        const first = fresh[0];
        if (first !== undefined) setNote({ text: S.tablets.paired(first.name), tone: 'ok' });
      } catch (error) {
        if (!alive()) return;
        const text = problem(error, S.tablets.loadError);
        if (text !== null) setFailed(text);
      }
    },
    [api, problem],
  );

  // At the start, again when a QR closes, and every few seconds while one is on screen.
  useEffect(() => {
    const run = { alive: true };
    void load(() => run.alive);
    const t = watching ? window.setInterval(() => void load(() => run.alive), WATCH_MS) : undefined;
    return () => {
      run.alive = false;
      window.clearInterval(t);
    };
  }, [load, watching]);

  async function unpair(tablet: Device) {
    setRemoving(tablet.id);
    setNote(null);
    try {
      await api.call('revokeDevice', { path: { id: tablet.id } });
      setNote({ text: S.tablets.unpaired(tablet.name), tone: 'ok' });
    } catch (error) {
      // Gone already (another manager, another tab): the list below shows the truth.
      if (!(isApiError(error) && error.status === 404)) {
        const text = problem(error, S.pairing.offline);
        if (text !== null) setNote({ text, tone: 'error' });
      }
    } finally {
      setRemoving(null);
      setAsking(null);
      await load(() => true);
    }
  }

  return (
    <section className="card stack tablets" aria-labelledby="tablets-title">
      <h2 id="tablets-title" className="subtitle">
        {S.tablets.title}
      </h2>
      <div aria-live="polite">
        {note !== null && (
          <p className={note.tone === 'ok' ? 'notice notice-ok' : 'notice notice-error'}>
            {note.text}
          </p>
        )}
      </div>
      {failed !== null && tablets === null ? (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              setFailed(null);
              void load(() => true);
            }}
          >
            {S.tablets.retry}
          </button>
        </div>
      ) : tablets === null ? (
        <p className="progress">
          <Spinner />
          {S.tablets.loading}
        </p>
      ) : tablets.length === 0 ? (
        <p className="lead">{S.tablets.empty}</p>
      ) : (
        <ul className="tablet-list">
          {tablets.map((t) => {
            const confirming = asking === t.id;
            const place = locations.length > 1 ? placeOf.get(t.location_id) : undefined;
            return (
              <li key={t.id} className="tablet-row" data-confirming={confirming}>
                <div className="tablet-what">
                  <p className="tablet-name">{t.name}</p>
                  <p className="tablet-meta">
                    {place !== undefined && <span>{place}. </span>}
                    <span>{pairedOn(t.paired_at)}. </span>
                    <span>{seenText(t.last_seen_at, Date.now())}.</span>
                  </p>
                </div>
                {confirming ? (
                  <div
                    className="tablet-confirm stack"
                    role="group"
                    aria-labelledby={`confirm-${t.id}`}
                  >
                    <p id={`confirm-${t.id}`} className="tablet-confirm-title">
                      {S.tablets.confirmTitle(t.name)}
                    </p>
                    <p className="tablet-confirm-body">{S.tablets.confirmBody}</p>
                    <div className="row">
                      <button
                        type="button"
                        className="btn btn-destructive"
                        disabled={removing !== null}
                        aria-busy={removing === t.id}
                        onClick={() => void unpair(t)}
                      >
                        {removing === t.id && <Spinner />}
                        {S.tablets.confirmYes}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        disabled={removing !== null}
                        onClick={() => {
                          setAsking(null);
                        }}
                      >
                        {S.tablets.cancel}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn btn-outline"
                    aria-label={`${S.tablets.unpair} ${t.name}`}
                    disabled={removing !== null}
                    onClick={() => {
                      setNote(null);
                      setAsking(t.id);
                    }}
                  >
                    {S.tablets.unpair}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
