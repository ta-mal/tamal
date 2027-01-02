import type { DecimalString, Order } from '@tamal/api-client';
import { formatLineQty, formatPercent } from '@tamal/tickets';
import { useEffect, useMemo, useState } from 'react';
import { localDb } from '../../../local/store';
import { readTipPresets } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../bill.css';
import '../orderSheet.css';
import { billView } from './billView';
import { FacturaAsk } from './FacturaAsk';
import { seatCheckName } from './seatChecks';

/**
 * #1131 (ERMO decided 2026-12-19): "Cuenta" always opens the bill on the screen, so the waiter
 * can turn the tablet to the guest; the paper comes out too when there is a printer. Every figure
 * is one the order carries; the tip suggestions are `@tamal/money`'s.
 */
export function BillSheet({
  order,
  checkId,
  weightItems,
  offMenuItems,
  note,
  busy,
  onPrintAgain,
  printLabel,
  onClose,
}: {
  order: Order;
  /** One check of a split; left out, the whole order. */
  checkId?: string | undefined;
  weightItems?: ReadonlySet<string> | undefined;
  /** #1930: the hidden "Fuera de menú" items, so two such dishes stay two rows. */
  offMenuItems?: ReadonlySet<string> | undefined;
  /** What the print did, in words: "Cuenta impresa." or why no paper came out. */
  note: { tone: 'ok' | 'warn' | 'bad'; text: string } | null;
  busy: boolean;
  onPrintAgain: () => void;
  /** The print button's words when the bill was not printed yet (#1242); default: "Imprimir otra vez". */
  printLabel?: string | undefined;
  onClose: () => void;
}) {
  const T = S.pos.ticket;
  const [presets, setPresets] = useState<DecimalString[]>([]);
  useEffect(() => {
    let stopped = false;
    void localDb()
      .then(readTipPresets)
      .then(
        (found) => {
          if (!stopped) setPresets(found as DecimalString[]);
        },
        () => undefined,
      );
    return () => {
      stopped = true;
    };
  }, []);
  const view = useMemo(
    () => billView(order, checkId, presets, weightItems, offMenuItems),
    [order, checkId, presets, weightItems, offMenuItems],
  );
  // #1429: a check of a split by seat is "Asiento 2", as the strip and Cobrar name it.
  const seatTitle = useMemo(() => {
    const check = checkId === undefined ? undefined : order.checks.find((c) => c.id === checkId);
    return check === undefined ? null : seatCheckName(order, check);
  }, [order, checkId]);
  // The check a factura is asked for: the one on screen, or the order's only one.
  const factureCheck =
    checkId ?? (order.checks.length === 1 ? (order.checks[0]?.id ?? null) : null);
  return (
    <Sheet
      onClose={onClose}
      title={
        view.part !== null
          ? S.pos.split.partOf(view.part.part, view.part.parts)
          : view.seq === null
            ? T.billSheetTitle
            : (seatTitle ?? T.billSheetCheck(view.seq))
      }
      subtitle={`${view.destination} · ${order.folio}`}
      footer={
        <>
          {/* "Listo" comes first and never moves: "Imprimir otra vez" joins after it when a late
              print result says the paper did not come out, so a tap on "Listo" in that moment
              still lands on it. */}
          <button type="button" className="btn btn-primary btn-pos" onClick={onClose}>
            {T.billClose}
          </button>
          {/* TM-1568: with no network (yellow) too, to print once it is back. */}
          {note !== null && note.tone !== 'ok' && (
            <button
              type="button"
              className="btn btn-outline btn-pos"
              disabled={busy}
              onClick={onPrintAgain}
              data-testid="bill-print-again"
            >
              {printLabel ?? T.billPrintAgain}
            </button>
          )}
        </>
      }
    >
      <div className="pos-bill" data-testid="bill-sheet">
        <ul className="pos-bill-lines">
          {view.rows.map((row) => (
            <li key={row.id}>
              <span>
                {/* #1618: "½ Guacamole", or "½ de 2 Guacamole", for a dish checks share. */}
                {row.share === null
                  ? formatLineQty({ qty: row.qty, menu_item_id: row.menuItemId }, weightItems)
                  : row.qty === '1'
                    ? row.share
                    : `${row.share} de ${formatLineQty({ qty: row.qty, menu_item_id: row.menuItemId }, weightItems)}`}{' '}
                {row.name}
                {row.choices.length > 0 && (
                  <small className="pos-bill-extra" data-testid="bill-row-choices">
                    {row.choices.join(', ')}
                  </small>
                )}
                {row.extras.map((extra, at) => (
                  <small key={`${String(at)}-${extra}`} className="pos-bill-extra">
                    + {extra}
                  </small>
                ))}
                {row.note !== null && (
                  <small className="pos-bill-extra" data-testid="bill-row-note">
                    “{row.note}”
                  </small>
                )}
                {row.unsent && (
                  <small className="pos-bill-extra pos-bill-unsent" data-testid="bill-row-unsent">
                    {T.billRowUnsent}
                  </small>
                )}
              </span>
              <span className="pos-bill-money">{formatCentavos(row.gross)}</span>
            </li>
          ))}
          {/* #1429: the shared dishes are a row of the lines, with their names. */}
          {view.shared !== null && (
            <li data-testid="bill-shared">
              <span>{T.billShared(view.shared.names.join(', '), view.shared.checks)}</span>
              <span className="pos-bill-money">{formatCentavos(view.shared.amount)}</span>
            </li>
          )}
        </ul>
        {/* #1304: the sums, the tips and the notice stay in view whatever the lines' number: beside
            the lines on a wide screen, under them (pinned) on a narrow one. */}
        <div className="pos-bill-close">
          <dl className="pos-bill-sums">
            {view.tableTotal !== null && (
              <div data-testid="bill-table-total">
                <dt>{T.billTableTotal}</dt>
                <dd className="pos-bill-money">{formatCentavos(view.tableTotal)}</dd>
              </div>
            )}
            {view.discount > 0 && (
              <div>
                <dt>{T.billDiscount}</dt>
                <dd className="pos-bill-money">−{formatCentavos(view.discount)}</dd>
              </div>
            )}
            <div className="pos-bill-half">
              <dt>{T.billSubtotal}</dt>
              <dd className="pos-bill-money">{formatCentavos(view.subtotal)}</dd>
            </div>
            <div className="pos-bill-half">
              <dt>{T.billTax}</dt>
              <dd className="pos-bill-money">{formatCentavos(view.tax)}</dd>
            </div>
            <div className="pos-bill-total">
              <dt>{T.billTotal}</dt>
              <dd className="pos-bill-money" data-testid="bill-total">
                {formatCentavos(view.total)}
              </dd>
            </div>
            {view.balance !== null && (
              <>
                <div data-testid="bill-paid-row">
                  <dt>{T.billPaid}</dt>
                  <dd className="pos-bill-money" data-testid="bill-paid">
                    {formatCentavos(view.balance.paid)}
                  </dd>
                </div>
                <div className="pos-bill-due">
                  <dt>{T.billDue}</dt>
                  <dd className="pos-bill-money" data-testid="bill-due">
                    {formatCentavos(view.balance.due)}
                  </dd>
                </div>
              </>
            )}
            {view.credit !== null && (
              <>
                {view.credit.paid !== null && (
                  <div>
                    <dt>{T.billPaid}</dt>
                    <dd className="pos-bill-money">{formatCentavos(view.credit.paid)}</dd>
                  </div>
                )}
                <div>
                  <dt>{T.billCredit}</dt>
                  <dd className="pos-bill-money">−{formatCentavos(view.credit.taken)}</dd>
                </div>
                <div className="pos-bill-due">
                  <dt>{T.billDue}</dt>
                  <dd className="pos-bill-money" data-testid="bill-due">
                    {formatCentavos(view.credit.due)}
                  </dd>
                </div>
              </>
            )}
          </dl>
          {view.tips.length > 0 && (
            <section aria-label={T.billTips} className="pos-bill-tips" data-testid="bill-tips">
              <h3>{T.billTips}</h3>
              <ul>
                {view.tips.map((tip) => (
                  <li key={tip.percent}>
                    {T.billTipLine(formatPercent(tip.percent), formatCentavos(tip.amount))}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {note !== null && (
            <p
              className={`pos-send-note is-${note.tone}`}
              role={note.tone === 'ok' ? 'status' : 'alert'}
            >
              {note.text}
            </p>
          )}
          {/* #1904: "Pide factura" saves the guest's data for a manager (was #1558's hint). */}
          <FacturaAsk orderId={order.id} checkId={factureCheck} />
        </div>
      </div>
    </Sheet>
  );
}
