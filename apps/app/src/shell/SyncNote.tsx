import { useCallback, useEffect, useRef, useState } from 'react';
import { stampNow } from '../local/serverClock';
import { useSyncState } from '../local/store';
import { type SyncStatus, syncStatus } from '../local/sync';
import { S } from '../strings';
import { ChipWords } from './ChipWords';
import { outboxNotice } from './outboxNotice';
import { TabletsPanel, type TabletsSource } from './TabletsPanel';
import { useUploadedNotice } from './uploadNotice';
import { noticeShowsIn } from './uploadWatch';
import { useDismiss } from './useDismiss';

const CHIP: Record<Exclude<SyncStatus, 'off'>, string> = {
  upToDate: 'chip chip-ok',
  syncing: 'chip chip-neutral',
  offline: 'chip chip-warn',
  update: 'chip chip-warn',
  attention: 'chip chip-warn',
  notUploaded: 'chip chip-warn',
};

/** A routine pull takes a moment: "Sincronizando…" shows only when one lasts longer. */
const SYNCING_AFTER_MS = 1000;

/**
 * Whether the data on the tablet is in step with the server's, in one quiet chip: "Al día",
 * "Sincronizando…", "Sin conexión" (#142). The region is always in the page, so a screen reader
 * announces what appears inside it.
 *
 * #1927 (proposed, "tablets-al-dia"): for a manager (`tablets`, given only to whoever may
 * reopen) the chip is a button in every state but "Sin internet" (which keeps its explanation):
 * one tap shows every tablet of the location as the server last heard from it.
 */
export function SyncNote({ tablets = null }: { tablets?: TabletsSource | null }) {
  const status = syncStatus(useSyncState());
  const [shown, setShown] = useState(status);
  useEffect(() => {
    // A retry with no network is a blink of "syncing" between two "Sin internet" chips (D29):
    // the chip, and its explanation, stay put unless the attempt lasts. TM-1568: so does "No se
    // pudo subir" through each routine pull.
    // TM-1584: so do "No se pudo sincronizar" and "Actualiza la app": on a phone their text takes
    // another number of rows than "Sincronizando…", and the floor moved at each pull.
    if (
      status === 'syncing' &&
      (shown === 'upToDate' ||
        shown === 'offline' ||
        shown === 'notUploaded' ||
        shown === 'attention' ||
        shown === 'update')
    ) {
      const t = window.setTimeout(() => {
        setShown('syncing');
      }, SYNCING_AFTER_MS);
      return () => {
        window.clearTimeout(t);
      };
    }
    setShown(status);
    return undefined;
  }, [status, shown]);
  // The age of the oldest unsent change crosses 24 hours with no state change: look again.
  // TM-2153: on the clock `queued_at` is stamped with, not the tablet's own.
  const [now, setNow] = useState(() => stampNow());
  useEffect(() => {
    const t = window.setInterval(() => {
      setNow(stampNow());
    }, 60_000);
    return () => {
      window.clearInterval(t);
    };
  }, []);
  const notice = outboxNotice(useSyncState().outbox, now);
  // TM-1563: orders kept with no internet went up: said once, in the status chip's place (an
  // extra chip could take a row and move the tables when it goes). A problem meanwhile wins, but
  // "No se pudo subir" (TM-1568), which stays until a manager acts and comes back after it.
  const uploaded = useUploadedNotice();
  const uploadedHere = noticeShowsIn(shown);
  const [explaining, setExplaining] = useState(false);
  // A retry reads "Sincronizando…" for a moment between two "Sin internet" chips: the
  // explanation stays open through it and goes away once the data is in step or the problem
  // is another one.
  const explainOpen = explaining && (shown === 'offline' || shown === 'syncing');
  useEffect(() => {
    if (shown !== 'offline' && shown !== 'syncing') setExplaining(false);
  }, [shown]);
  // #1927: the tablets' panel stays open through every chip but "Sin internet" (no answer would
  // come; that chip explains itself instead).
  const [listing, setListing] = useState(false);
  const tabletsOpen = listing && tablets !== null && shown !== 'offline';
  // closed for good by an outage, so it never opens again by itself when the network is back
  useEffect(() => {
    if (shown === 'offline' || tablets === null) setListing(false);
  }, [shown, tablets]);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(
    explainOpen || tabletsOpen,
    useCallback(() => {
      setExplaining(false);
      setListing(false);
    }, []),
    root,
  );
  return (
    <div role="status" className="conn sync-note" ref={root}>
      {shown === 'offline' ? (
        // D29: tapping the chip says what "se guarda aquí" means.
        <button
          type="button"
          className={`${CHIP.offline} chip-button sync-offline`}
          aria-expanded={explainOpen}
          onClick={() => {
            setExplaining((open) => !open);
          }}
        >
          <ChipWords text={S.sync.offline} />
        </button>
      ) : uploadedHere && uploaded !== null ? (
        <span className="chip chip-ok" data-testid="uploaded-notice">
          {S.sync.uploaded(uploaded)}
        </span>
      ) : shown !== 'off' && tablets !== null ? (
        <button
          type="button"
          className={`${CHIP[shown]} chip-button`}
          aria-expanded={tabletsOpen}
          onClick={() => {
            setListing((open) => !open);
          }}
        >
          {S.sync[shown]}
        </button>
      ) : (
        shown !== 'off' && <span className={CHIP[shown]}>{S.sync[shown]}</span>
      )}
      {tabletsOpen && <TabletsPanel source={tablets} />}
      {explainOpen && (
        <p className="sync-explain" data-testid="sync-explain">
          {S.sync.offlineExplain}
        </p>
      )}
      {notice.count > 0 && (
        <span className="chip chip-neutral" data-testid="outbox-count">
          {S.sync.unsent(notice.count)}
        </span>
      )}
      {notice.late && (
        <span className="chip chip-bad" data-testid="outbox-late">
          <ChipWords text={S.sync.unsentLate} />
        </span>
      )}
    </div>
  );
}
