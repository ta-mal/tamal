import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useServices } from '../app/services';
import { useConnectionStatus } from '../connectivity/useConnectivity';
import { type FlaggedDocument, q, type WaitingDocument } from '../local/index';
import type { OutboxStatus } from '../local/push';
import { localQuery, useClock, useOutboxStatus, useSync } from '../local/react';
import { useSessionState } from '../session/useSession';
import { es, formatTime } from '../strings';
import { Button } from '../ui/Button';
import { Icon, type IconName } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import './outbox.css';

/**
 * What a person sees of the outbox, wherever they are in the app (docs/tamal/06-local-data.md
 * section 11):
 *
 * - a small button in every screen's header that says one of three things: everything sent,
 *   how many changes are on their way, or that something needs a look;
 * - a line in the connection bar, only when there is something to say: changes that cannot
 *   go right now, a change the server refused, sales that have waited more than a day;
 * - the list behind both, with what waits, since when, why, and what a person can do.
 *
 * It is calm on purpose. A push that takes a second is not news, and a waiter in the middle
 * of a service is never told about the server's flags: those are for a manager.
 */

/** How long a push may last, or a change may wait, before the bar says so. */
const QUIET_MS = 1500;
/** How long "Todo enviado" stays in the bar. */
const DONE_MS = 3000;

/** Whether the list is open. One for the app: the header's button and the bar both open it. */
const panel = (() => {
  let isOpen = false;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    if (isOpen === next) return;
    isOpen = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    getState: () => isOpen,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open: () => {
      set(true);
    },
    close: () => {
      set(false);
    },
  };
})();

const ICON: Readonly<Record<OutboxStatus['tone'], IconName>> = {
  sent: 'cloudDone',
  waiting: 'cloudUp',
  attention: 'alert',
};

function chipText(status: OutboxStatus): { short: string; label: string } {
  if (status.tone === 'sent')
    return { short: es.outbox.chip.sent, label: es.outbox.chipLabel.sent };
  if (status.tone === 'attention') {
    return { short: es.outbox.chip.attention, label: es.outbox.chipLabel.attention };
  }
  return {
    short: es.outbox.chip.waiting(status.waiting),
    label: es.outbox.chipLabel.waiting(status.waiting),
  };
}

/**
 * The button in a screen's header. Only on a device that sells: the back office of someone
 * who never opens the POS has nothing to send.
 */
export function OutboxChip() {
  const { active } = useSync();
  const status = useOutboxStatus();
  if (!active) return null;
  const { short, label } = chipText(status);
  return (
    <button
      type="button"
      className="outbox-chip"
      data-tone={status.tone}
      aria-label={label}
      aria-haspopup="dialog"
      onClick={panel.open}
    >
      <Icon name={ICON[status.tone]} />
      <span className="from-tablet" aria-hidden="true">
        {short}
      </span>
      {/* The red badge of the ticket: something sold more than a day ago is not on the server. */}
      {status.stale && <span className="outbox-badge" aria-hidden="true" />}
    </button>
  );
}

/** True once `on` has lasted longer than a moment, and until it stops. */
function useLasting(on: boolean, quietMs: number = QUIET_MS): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => {
      setLasting(true);
    }, quietMs);
    return () => {
      clearTimeout(timer);
      setLasting(false);
    };
  }, [on, quietMs]);
  return on && lasting;
}

/** True for a moment after something that had been said to be waiting has all gone. */
function useJustSent(said: boolean, waiting: number): boolean {
  const [done, setDone] = useState(false);
  const wasSaid = useRef(false);
  useEffect(() => {
    if (said) {
      wasSaid.current = true;
      return;
    }
    if (waiting > 0 || !wasSaid.current) return;
    wasSaid.current = false;
    const show = setTimeout(() => {
      setDone(true);
    }, 0);
    const hide = setTimeout(() => {
      setDone(false);
    }, DONE_MS);
    return () => {
      clearTimeout(show);
      clearTimeout(hide);
      setDone(false);
    };
  }, [said, waiting]);
  return done && waiting === 0;
}

/** The seconds left until a moment, counted down while there is one. */
function useSecondsUntil(at: number | null): number | null {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (at === null) return;
    const tick = () => {
      setLeft(Math.max(1, Math.ceil((at - Date.now()) / 1000)));
    };
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      setLeft(null);
    };
  }, [at]);
  return at === null ? null : left;
}

function oldestText(status: OutboxStatus, now: number): string {
  return es.outbox.ago(now - (status.oldestSince ?? now));
}

/** "N cambios guardados en este dispositivo…", for the bars that say there is no connection. */
export function OutboxSaved() {
  const status = useOutboxStatus();
  const now = useClock();
  if (status.waiting === 0) return null;
  return <>{es.outbox.savedHere(status.waiting, oldestText(status, now))}</>;
}

/**
 * The "Ver" at the end of a bar: opens the list. Only for a person who is signed in: the
 * list is in the frame, and the bar is also on the screens before it (the lock screen of a
 * paired device, #141), where it says how much waits and nothing of what.
 */
export function OutboxSee() {
  const session = useSessionState();
  if (session.status !== 'signedIn') return null;
  return (
    <button type="button" className="conn-action" aria-haspopup="dialog" onClick={panel.open}>
      {es.outbox.see}
    </button>
  );
}

/**
 * The outbox's own line in the connection bar, while the server can be reached. (With no
 * connection, the bar that says so carries the count: `OutboxSaved`.)
 */
export function OutboxBar() {
  const sync = useSync();
  const status = useOutboxStatus();
  const connection = useConnectionStatus();
  const online = connection === 'online';

  // A session to renew or an app to update is already said by the bar of the sync engine.
  const saidElsewhere = sync.problem === 'unauthenticated' || sync.problem === 'upgradeRequired';
  const attention =
    status.refused > 0
      ? 'refused'
      : status.stale
        ? 'stale'
        : saidElsewhere
          ? null
          : status.reason === 'signIn' || status.reason === 'update'
            ? status.reason
            : null;
  const stuck = useLasting(
    online && status.waiting > 0 && status.reason !== null && attention === null,
  );
  const sending = useLasting(online && status.waiting > 0 && status.reason === null);
  // Only what was said to be waiting is said to have gone.
  const justSent = useJustSent(status.waiting > 0 && (stuck || sending || !online), status.waiting);

  if (!sync.active) return null;
  if (attention !== null) {
    return (
      <div className="conn conn-danger">
        <Icon name="alert" />
        <span>
          {attention === 'refused' && (
            <>
              <b>{es.outbox.refusedBar(status.refused)}</b> {es.outbox.refusedBarDetail}
            </>
          )}
          {attention === 'stale' && <b>{es.outbox.staleBar}</b>}
          {attention === 'signIn' && <b>{es.outbox.signInBar}</b>}
          {attention === 'update' && <b>{es.outbox.updateBar}</b>}
        </span>
        <OutboxSee />
      </div>
    );
  }
  if (stuck) {
    return (
      <div className="conn conn-warn">
        <Icon name="cloudUp" />
        <span>
          <b>{es.outbox.count(status.waiting)}.</b> {es.outbox.retrying}
        </span>
        <OutboxSee />
      </div>
    );
  }
  if (sending) {
    return (
      <div className="conn conn-sync">
        <Icon name="cloudUp" />
        <span>{es.outbox.sending(status.waiting)}</span>
      </div>
    );
  }
  if (justSent && online) {
    return (
      <div className="conn conn-ok">
        <Icon name="cloudDone" />
        <span>{es.outbox.allSent}</span>
      </div>
    );
  }
  return null;
}

function nameOf(doc: Pick<WaitingDocument, 'entity' | 'folio'>): string {
  if (doc.entity === 'order') return es.outbox.entity.order(doc.folio);
  return es.outbox.entity[doc.entity];
}

const ENTITY_ICON: Readonly<Record<WaitingDocument['entity'], IconName>> = {
  order: 'receipt',
  shift: 'drawer',
  cash_movement: 'cash',
};

function Row({ doc, now, onRetry }: { doc: WaitingDocument; now: number; onRetry?: () => void }) {
  return (
    <li className="outbox-row" data-refused={doc.error !== null}>
      <span className="outbox-row-icon">
        <Icon name={ENTITY_ICON[doc.entity]} />
      </span>
      <span className="outbox-row-text">
        <b>{nameOf(doc)}</b>
        <small>
          {es.outbox.ago(now - doc.since)}
          {doc.attempts > 0 && doc.error === null && ` · ${es.outbox.attempts(doc.attempts)}`}
        </small>
        {doc.error !== null && (
          <details className="outbox-row-detail">
            <summary>{es.outbox.refusedDetail}</summary>
            <code>
              {doc.entity} {doc.id}
              {'\n'}
              {doc.error}
            </code>
          </details>
        )}
      </span>
      {onRetry !== undefined && <Button onClick={onRetry}>{es.outbox.retryRefused}</Button>}
    </li>
  );
}

function Flagged({ doc }: { doc: FlaggedDocument }) {
  return (
    <li className="outbox-row">
      <span className="outbox-row-icon">
        <Icon name="info" />
      </span>
      <span className="outbox-row-text">
        <b>{nameOf(doc)}</b>
        {doc.flags.map((flag) => (
          <small key={flag}>{es.outbox.flags[flag]}</small>
        ))}
      </span>
    </li>
  );
}

function More({ shown, total }: { shown: number; total: number }) {
  if (total <= shown) return null;
  return <p className="outbox-more">{es.outbox.andMore(total - shown)}</p>;
}

function Summary({ status, now }: { status: OutboxStatus; now: number }) {
  const { platform } = useServices();
  const sync = useSync();
  const background = platform.lifecycle.background;
  const nothing = status.waiting === 0 && status.refused === 0;
  const retryIn = useSecondsUntil(status.retryAt);
  return (
    <div className="outbox-summary" data-tone={status.tone}>
      <span className="outbox-summary-icon">
        <Icon name={ICON[status.tone]} />
      </span>
      <div className="outbox-summary-text">
        {nothing ? (
          <>
            <h3>{es.outbox.sentTitle}</h3>
            <p>
              {es.outbox.sentDetail} {es.outbox.safe[background]}
            </p>
            {sync.lastSyncedAt !== null && (
              <p className="outbox-quiet">
                {es.outbox.lastSync(formatTime(new Date(sync.lastSyncedAt).toISOString()))}
              </p>
            )}
          </>
        ) : (
          <>
            <h3>
              {status.waiting > 0
                ? es.outbox.count(status.waiting)
                : es.outbox.refusedBar(status.refused)}
              {status.stale && <span className="outbox-stale">{es.outbox.staleBadge}</span>}
            </h3>
            {status.waiting > 0 && (
              <>
                <p>
                  {es.outbox.oldest(oldestText(status, now))}{' '}
                  {es.outbox.reason[status.reason ?? 'going']}
                  {retryIn !== null && status.reason !== 'offline' && (
                    <> {es.outbox.retryIn(retryIn)}</>
                  )}
                </p>
                <p>{es.outbox.keepOpen[background]}</p>
              </>
            )}
            <p className="outbox-quiet">{es.outbox.notLost}</p>
          </>
        )}
      </div>
    </div>
  );
}

/** The list behind the button and the bar. In the frame, once. */
export function OutboxSheet() {
  const { local, pusher, sync } = useServices();
  const open = useSyncExternalStore(panel.subscribe, panel.getState);
  const { active } = useSync();
  const status = useOutboxStatus();
  const session = useSessionState();
  const now = useClock();
  const detail = useQuery({ ...localQuery(local, q.outboxDetail()), enabled: open && active });
  // The server's flags are for a manager, never for the waiter (contract 5.3, rule 13): the
  // same permission that lets a person see the flagged orders in the back office.
  const isManager =
    session.status === 'signedIn' && session.user.permissions.includes('reports.read');

  const waiting = detail.data?.waiting ?? [];
  const refused = detail.data?.refused ?? [];
  const flagged = isManager ? (detail.data?.flagged ?? []) : [];

  const sendNow = () => {
    pusher.wake('person');
    void sync.syncNow();
  };
  const retry = (only?: Pick<WaitingDocument, 'entity' | 'id'>) => {
    void local.outbox.retryRefused(only).then(sendNow);
  };

  return (
    <Sheet
      open={open}
      onClose={panel.close}
      title={es.outbox.sheetTitle}
      subtitle={es.outbox.sheetSubtitle}
      {...(status.waiting > 0 && status.reason !== 'offline'
        ? {
            footer: (
              <Button variant="primary" block disabled={status.sending} onClick={sendNow}>
                {status.sending ? es.outbox.sendingNow : es.outbox.sendNow}
              </Button>
            ),
          }
        : {})}
    >
      <div className="outbox">
        <Summary status={status} now={now} />

        {refused.length > 0 && (
          <section aria-labelledby="outbox-refused">
            <h3 id="outbox-refused" className="outbox-title">
              {es.outbox.refusedTitle}
            </h3>
            <p className="outbox-lead">{es.outbox.refusedLead}</p>
            <ul className="outbox-list">
              {refused.map((doc) => (
                <Row
                  key={`${doc.entity}:${doc.id}`}
                  doc={doc}
                  now={now}
                  onRetry={() => {
                    retry(doc);
                  }}
                />
              ))}
            </ul>
            <More shown={refused.length} total={status.refused} />
          </section>
        )}

        {waiting.length > 0 && (
          <section aria-labelledby="outbox-waiting">
            <h3 id="outbox-waiting" className="outbox-title">
              {es.outbox.waitingTitle}
            </h3>
            <ul className="outbox-list">
              {waiting.map((doc) => (
                <Row key={`${doc.entity}:${doc.id}`} doc={doc} now={now} />
              ))}
            </ul>
            <More shown={waiting.length} total={status.waiting} />
          </section>
        )}

        {flagged.length > 0 && (
          <section aria-labelledby="outbox-flagged">
            <h3 id="outbox-flagged" className="outbox-title">
              {es.outbox.flaggedTitle}
            </h3>
            <p className="outbox-lead">{es.outbox.flaggedLead}</p>
            <ul className="outbox-list">
              {flagged.map((doc) => (
                <Flagged key={`${doc.entity}:${doc.id}`} doc={doc} />
              ))}
            </ul>
          </section>
        )}
      </div>
    </Sheet>
  );
}
