import { hasPermission } from '@tamal/api-client';
import { useId, useMemo, useState } from 'react';
import {
  CLOSED_SHOWN,
  capClosed,
  searchClosedChecks,
  shownClosed,
} from '../../../local/closedSearch';
import { useClosedChecks, useOrderCommands } from '../../../local/orderStore';
import { CLOSED_CHECKS_CAP, type ClosedCheck } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { usePosContext } from '../PosContext';
import { orderTitle } from '../orders';
import { firstNameOf } from '../order/senders';
import { printerCutOff } from '../printCutOff';
import { messageOf, type OrderTarget, printFailureText } from '../useOrderActions';

const timeOf = (iso: string | null | undefined) =>
  new Date(iso ?? '').toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

/** TM-2342: the manager who allowed a walkout, by first name; null when the tablet lacks it. */
function walkerName(id: string | null, names: Readonly<Record<string, string>>): string | null {
  const first = id === null ? '' : firstNameOf(names[id] ?? '');
  return first === '' ? null : first;
}

/**
 * "Cerrada a las 11:14" for a bill of today; "Cerrada el lun 21 a las 11:14" for an older one.
 * #1817: a take-out handed over says when it went out instead ("Entregada a las 11:30", or
 * "Entregada el lun 21 a las 11:30" on an older day).
 */
function closedText(check: ClosedCheck): string {
  const out = check.handed_out_at;
  const iso = out ?? check.closed_at;
  const at = new Date(iso);
  if (at.toDateString() === new Date().toDateString()) {
    return out === null ? S.pos.floor.closedAt(timeOf(iso)) : S.pos.floor.handedOutAt(timeOf(iso));
  }
  const day = at.toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric' });
  return out === null
    ? S.pos.floor.closedOnDay(day, timeOf(iso))
    : S.pos.floor.handedOutOnDay(day, timeOf(iso));
}

/**
 * The checks closed in the last 7 days (#727, TM-1844): where a person finds one to reopen or to
 * order again. Tapping one opens its order screen, which says it is closed and offers "Pedir lo
 * mismo" and "Reabrir cuenta".
 */
export function ClosedChecks({
  onOrder,
  names = {},
}: {
  onOrder: (target: OrderTarget) => void;
  /** Staff names by id: the waiter a search by name looks for. */
  names?: Readonly<Record<string, string>>;
}) {
  const read: ClosedCheck[] = useClosedChecks();
  // #1983: the read brings one bill past the cap only to say "Más de 3,500"; it is never drawn.
  const { all, capped } = useMemo(() => capClosed(read, CLOSED_CHECKS_CAP), [read]);
  // TM-1844: a week of bills, found by table, waiter or total.
  const [query, setQuery] = useState('');
  const found = useMemo(() => searchClosedChecks(all, query, names), [all, query, names]);
  // #1983: the week is searched whole and counted whole; Mesas draws 30 at a time and "Ver más"
  // draws the next 30, so no bill is out of reach. A new search starts on the first page again.
  const searching = query.trim() !== '';
  const [pages, setPages] = useState(1);
  const { shown: checks, more } = shownClosed(found, pages);
  const heading = useId();
  const commands = useOrderCommands();
  const pos = usePosContext();
  // Reprinting a receipt is for people who may take payments; the others see no button.
  const mayReprint = pos !== null && hasPermission(pos.permissions, 'pos.pay');
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const reprint = (order: ClosedCheck) => {
    if (commands === null || busy !== null) return;
    setBusy(order.id);
    setNote({ bad: false, text: S.pos.floor.reprinting });
    commands.reprintReceipt(order.id).then(
      (outcome) => {
        setBusy(null);
        setNote(
          outcome.ok
            ? { bad: false, text: S.pos.floor.reprinted(order.folio) }
            : {
                bad: true,
                text: printerCutOff(outcome.reason)
                  ? S.pos.floor.reprintOffline(order.folio)
                  : S.pos.floor.reprintFailed(order.folio, printFailureText(outcome.reason)),
              },
        );
      },
      (failure: unknown) => {
        setBusy(null);
        setNote({ bad: true, text: messageOf(failure) });
      },
    );
  };
  return (
    <section className="pos-area" aria-labelledby={heading}>
      <div className="pos-area-head">
        <h3 id={heading}>{S.pos.floor.closedChecks}</h3>
        <span data-testid="closed-count">
          {all.length === 0
            ? S.pos.floor.closedChecksHint
            : S.pos.floor.closedChecksCount(all.length, capped)}
        </span>
      </div>
      {all.length > 0 && (
        <div className="pos-search">
          <Icon name="search" />
          <input
            type="search"
            value={query}
            data-testid="closed-search"
            placeholder={S.pos.floor.closedChecksSearch}
            aria-label={S.pos.floor.closedChecksSearch}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            onChange={(event) => {
              setQuery(event.target.value);
              setPages(1);
            }}
          />
          {query !== '' && (
            <button
              type="button"
              className="pos-search-clear"
              onClick={() => {
                setQuery('');
                setPages(1);
              }}
            >
              <Icon name="close" />
              <span className="pos-sr">{S.pos.menu.clearSearch}</span>
            </button>
          )}
        </div>
      )}
      {checks.length === 0 ? (
        <p className="pos-detail-empty">
          {all.length === 0 ? S.pos.floor.closedChecksEmpty : S.pos.floor.closedChecksNoMatch}
        </p>
      ) : (
        <>
          {note !== null && (
            <p
              className={note.bad ? 'pos-receipt-note is-bad' : 'pos-receipt-note'}
              role={note.bad ? 'alert' : 'status'}
              data-testid="reprint-note"
            >
              {note.text}
            </p>
          )}
          <ul className="pos-card-list" data-testid="closed-checks">
            {checks.map((order) => (
              <li key={order.id}>
                <button
                  type="button"
                  className="pos-card is-closed"
                  data-order-id={order.id}
                  onClick={() => {
                    onOrder({
                      orderId: order.id,
                      tableId: order.table_id ?? null,
                      tableLabel: order.table_label ?? null,
                    });
                  }}
                >
                  <span className="pos-card-text">
                    <b>
                      {orderTitle(order)} <small className="pos-folio">{order.folio}</small>
                    </b>
                    <small>{closedText(order)}</small>
                    {order.totals.due > 0 && (
                      <small className="pos-card-owed" data-testid="closed-check-due">
                        {S.pos.floor.closedDue(formatCentavos(order.totals.due))}
                      </small>
                    )}
                    {order.walkout !== null && (
                      <small className="pos-card-owed" data-testid="closed-check-walkout">
                        {S.pos.floor.closedWalkout(
                          formatCentavos(order.walkout.amount),
                          walkerName(order.walkout.by, names),
                        )}
                      </small>
                    )}
                  </span>
                  <span className="pos-card-end">
                    <span className="pos-card-amount">{formatCentavos(order.totals.total)}</span>
                  </span>
                </button>
                {mayReprint && (
                  <button
                    type="button"
                    className="btn btn-outline btn-pos"
                    data-testid="reprint-receipt"
                    data-order-id={order.id}
                    disabled={busy !== null}
                    onClick={() => {
                      reprint(order);
                    }}
                  >
                    {S.pos.floor.reprint}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {more > 0 && (
            <div className="pos-closed-more">
              <p className="pos-field-hint" data-testid="closed-more">
                {S.pos.floor.closedChecksMore(checks.length, found.length, searching)}
              </p>
              <button
                type="button"
                className="btn btn-outline btn-pos"
                data-testid="closed-show-more"
                onClick={() => {
                  setPages((page) => page + 1);
                }}
              >
                {S.pos.floor.closedChecksShowMore(Math.min(CLOSED_SHOWN, more))}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
