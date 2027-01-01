import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiClient, type Device, isApiError, type LocationRef } from '@tamal/api-client';
import { noAnswer } from '../noAnswer';
import { S } from '../strings';
import { Spinner } from '../ui/Shell';
import {
  ACTIVE_TABLETS,
  activeTablets,
  deviceKind,
  newlyPaired,
  notedTablet,
  pairedFor,
  pairedOn,
  type PendingQr,
  seenText,
  withoutTablet,
} from './tablets';

interface Props {
  api: ApiClient;
  locations: LocationRef[];
  /** A pairing QR is on screen: look again every few seconds to show the tablet that pairs. */
  watching: boolean;
  /** The tablet the QR on screen is for: the note names it first when several pair at once. */
  pending: PendingQr | null;
  // (ManagerApp closes the spent QR when its tablet, matched by the QR's id, is in the list.)
  /** The manager's sign-in ended (`401`). */
  onExpired: () => void;
  /** Each fresh list, with the tablets that paired since the last look. */
  onList?: (tablets: readonly Device[], added: readonly Device[]) => void;
}

const WATCH_MS = 5000;

const samePending = (a: PendingQr, b: PendingQr) => a.codeId === b.codeId;

type Note = { text: string; tone: 'ok' | 'error' } | null;

/**
 * The location's paired tablets (`GET /v1/devices`) and un-pairing one (`DELETE
 * /v1/devices/{id}`, contract 5.8), after the manager confirms in the row itself.
 */
export function TabletList({ api, locations, watching, pending, onExpired, onList }: Props) {
  const onListRef = useRef(onList);
  onListRef.current = onList;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  /**
   * The QR last on screen, and whether its own tablet's note is up. The look that follows the QR
   * closing still needs both: it must not let another tablet's news replace that note.
   */
  const qrRef = useRef<{ qr: PendingQr; noted: boolean } | null>(null);
  const shown = qrRef.current;
  if (pending !== null && (shown === null || !samePending(shown.qr, pending))) {
    qrRef.current = { qr: pending, noted: false };
  }
  const [tablets, setTablets] = useState<Device[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);
  /** Tablets that paired while the manager watched: marked in the list, which sorts by name. */
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const last = useRef<Device[] | null>(null);
  /** Only the newest list request counts: polls and the reload after un-pairing can cross. */
  const latest = useRef(0);
  const cancel = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  /** Where focus goes once the confirmation closes: that row's button, or the heading. */
  const focusAfter = useRef<string | null>(null);

  // The confirmation opens on "Cancelar", so Enter or Space never un-pairs by reflex; once it
  // closes, focus goes back to the row (or to the heading when the row is gone).
  // Only when `asking` changes: a poll landing while it is open never moves focus.
  useEffect(() => {
    if (asking !== null) {
      cancel.current?.focus();
      return;
    }
    const to = focusAfter.current;
    focusAfter.current = null;
    if (to === null) return;
    const button = document.getElementById(`unpair-${to}`);
    if (button !== null) button.focus();
    else heading.current?.focus();
  }, [asking]);

  function closeConfirm(id: string) {
    focusAfter.current = id;
    setAsking(null);
  }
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
    async (alive: () => boolean, announce = true) => {
      latest.current += 1;
      const mine = latest.current;
      const current = () => alive() && mine === latest.current;
      try {
        const now = activeTablets(await api.listAll('listDevices', ACTIVE_TABLETS));
        if (!current()) return;
        const qr = qrRef.current;
        // No QR on screen: this look is the one that follows its closing.
        const closing = pendingRef.current === null;
        const qrNow = qr?.qr ?? null;
        const ownIn = (list: readonly Device[]) =>
          qrNow === null ? [] : list.filter((t) => pairedFor([t], qrNow));
        // The reload after un-pairing says "quedó desvinculada" and must not close the QR
        // without a word: the QR's tablet is left out of this look (and of the last look), so
        // the next poll announces it and closes the QR.
        const held = !announce && !closing ? ownIn(now) : [];
        const seen = held.length > 0 ? now.filter((t) => !held.includes(t)) : now;
        const added = newlyPaired(last.current, seen);
        last.current = seen;
        setTablets(now);
        setFailed(null);
        // Nothing new, yet the QR's own tablet is listed (a first look that failed, or paired
        // again between two looks): ManagerApp closes the QR, so it is the news here (#678).
        const news = added.length > 0 ? added : pendingRef.current === null ? [] : ownIn(seen);
        onListRef.current?.(seen, added);
        if (news.length > 0) setFresh((was) => new Set([...was, ...news.map((d) => d.id)]));
        // The QR's own tablet already has its note: another tablet's news does not replace it
        // (its row is marked "Nueva" anyway), nor does the reload after un-pairing.
        const keep = closing && qr?.noted === true && ownIn(news).length === 0;
        const first = keep ? undefined : notedTablet(news, qrNow);
        if (first !== undefined && announce) {
          setNote({ text: S.tablets.paired(first.name), tone: 'ok' });
          if (qr !== null && pairedFor([first], qr.qr)) qr.noted = true;
        }
        if (closing) qrRef.current = null;
      } catch (error) {
        if (!current()) return;
        const text = problem(error, S.tablets.loadError);
        if (text !== null) setFailed(text);
      }
    },
    [api, problem],
  );

  // Signed out mid-request: a late answer must not land in the next account's screen.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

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
    let gone = false;
    try {
      await api.call('revokeDevice', { path: { id: tablet.id } });
      gone = true;
      if (mounted.current) setNote({ text: S.tablets.unpaired(tablet.name), tone: 'ok' });
    } catch (error) {
      // Signed out meanwhile: a late answer (a `401` too) is nobody's now.
      if (!mounted.current) return;
      if (isApiError(error) && error.status === 404) {
        // Gone already (another manager, another tab): the list below shows the truth.
        gone = true;
      } else {
        const text = problem(error, S.pairing.offline);
        if (text !== null)
          setNote({
            text: noAnswer(error) ? S.tablets.unpairUnknown(tablet.name) : text,
            tone: 'error',
          });
      }
    }
    if (!mounted.current) return;
    if (gone) {
      // Drop the row now, not when the reload lands (it may be slow or fail), and let no list
      // asked before this point put it back. Focus is decided here, from what is on screen: the
      // row is gone, so it goes to the heading; the reload below never moves it.
      latest.current += 1;
      // Also from the last look: pairing it again (same device id) must show as new.
      last.current = last.current?.filter((t) => t.id !== tablet.id) ?? null;
      setTablets((was) => (was === null ? was : withoutTablet(was, tablet.id)));
    }
    setRemoving(null);
    closeConfirm(tablet.id);
    void load(() => mounted.current, false);
  }

  return (
    <section className="card card-glass stack tablets" aria-labelledby="tablets-title">
      <h2 id="tablets-title" className="title" tabIndex={-1} ref={heading}>
        {S.tablets.title}
      </h2>
      <div aria-live="polite">
        {note !== null && (
          <p className={note.tone === 'ok' ? 'notice notice-ok' : 'notice notice-error'}>
            {note.text}
          </p>
        )}
      </div>
      {failed !== null && (
        <div className="stack">
          <p className="notice notice-error" role="alert">
            {failed}
          </p>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              setFailed(null);
              void load(() => mounted.current);
            }}
          >
            {S.tablets.retry}
          </button>
        </div>
      )}
      {tablets === null ? (
        failed === null && (
          <p className="progress">
            <Spinner />
            {S.tablets.loading}
          </p>
        )
      ) : tablets.length === 0 ? (
        <p className="lead">{S.tablets.empty}</p>
      ) : (
        <ul className="tablet-list">
          {tablets.map((t) => {
            const confirming = asking === t.id;
            const place = locations.length > 1 ? placeOf.get(t.location_id) : undefined;
            const seen = seenText(t.last_seen_at, Date.now());
            return (
              <li
                key={t.id}
                className="tablet-row"
                data-confirming={confirming}
                data-new={fresh.has(t.id)}
              >
                <div className="tablet-what">
                  <p className="tablet-name">
                    {t.name}
                    {fresh.has(t.id) && <span className="tablet-new">{S.tablets.isNew}</span>}
                  </p>
                  {place !== undefined && <p className="tablet-meta">{place}</p>}
                  <p className="tablet-meta">{deviceKind(t)}</p>
                  <p className="tablet-meta">{pairedOn(t.paired_at)}</p>
                  {seen !== null && <p className="tablet-meta">{seen}</p>}
                </div>
                {confirming ? (
                  <div
                    className="tablet-confirm stack"
                    role="group"
                    aria-labelledby={`confirm-${t.id}`}
                    aria-describedby={`confirm-body-${t.id}`}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && removing === null) closeConfirm(t.id);
                    }}
                  >
                    <p id={`confirm-${t.id}`} className="tablet-confirm-title">
                      {S.tablets.confirmTitle(t.name)}
                    </p>
                    <p id={`confirm-body-${t.id}`} className="tablet-confirm-body">
                      {S.tablets.confirmBody}
                    </p>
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
                        ref={cancel}
                        disabled={removing !== null}
                        onClick={() => {
                          closeConfirm(t.id);
                        }}
                      >
                        {S.tablets.cancel}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    id={`unpair-${t.id}`}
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
