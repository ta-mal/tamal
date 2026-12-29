import type { Order } from '@tamal/api-client';
import { formatLineQty } from '@tamal/tickets';
import { useMemo } from 'react';
import { useVoidInfo } from '../../../local/orderStore';
import { formatCentavos, S } from '../../../strings';
import { clockOf } from './clock';
import { voidedRows } from './lines';
import { allowedName } from './voidTrail';

/**
 * #1970 (proposed, recommended default "anulaciones-del-dia"; waiter loop r90): a closed bill
 * keeps the dishes taken off after they were sent, struck through under "Anulados", each with who
 * took it off, who allowed it, when and why, in the open order's own words, read-only and with
 * no tap: once the bill is paid this is where a manager asks about it. Nothing when it had none.
 */
export function ClosedVoids({
  order,
  names,
  weightItems,
}: {
  order: Order;
  names: Readonly<Record<string, string>>;
  weightItems?: ReadonlySet<string> | undefined;
}) {
  // the location's words and clock are read only for a bill that has a void to show
  if (voidedRows(order).length === 0) return null;
  return <WithVoidInfo order={order} names={names} weightItems={weightItems} />;
}

function WithVoidInfo({
  order,
  names,
  weightItems,
}: {
  order: Order;
  names: Readonly<Record<string, string>>;
  weightItems?: ReadonlySet<string> | undefined;
}) {
  const info = useVoidInfo();
  const reasons = useMemo(
    () => Object.fromEntries(info.reasons.map((r) => [r.code, r.label])),
    [info.reasons],
  );
  return (
    <ClosedVoidsList
      order={order}
      names={names}
      reasons={reasons}
      timeZone={info.timeZone}
      weightItems={weightItems}
    />
  );
}

/** The list itself, from what it is given (the hook-free half, for tests). */
export function ClosedVoidsList({
  order,
  names,
  reasons,
  timeZone,
  weightItems,
}: {
  order: Order;
  names: Readonly<Record<string, string>>;
  reasons: Readonly<Record<string, string>>;
  timeZone: string | null;
  weightItems?: ReadonlySet<string> | undefined;
}) {
  const voided = useMemo(() => voidedRows(order), [order]);
  if (voided.length === 0) return null;
  const T = S.pos.ticket;
  return (
    <div className="pos-closed-voids" data-testid="closed-voids">
      <h3 className="pos-closed-sub pos-voided-title">{T.voided}</h3>
      <ul className="pos-bill-lines" aria-label={T.voided}>
        {voided.map((line) => {
          const gone = line.void;
          const code = gone?.reason_code ?? '';
          const reason = Object.hasOwn(reasons, code) ? (reasons[code] ?? code) : code;
          const by =
            gone == null ? '' : Object.hasOwn(names, gone.by) ? (names[gone.by] ?? '') : '';
          return (
            <li key={line.id} className="is-voided" data-void-line={line.id}>
              <span>
                <s>
                  {formatLineQty({ qty: line.qty, menu_item_id: line.menu_item_id }, weightItems)}{' '}
                  {line.name}
                </s>
                <small className="pos-bill-extra">
                  {T.voidedBy(
                    by === '' ? '?' : by,
                    allowedName(gone?.authorized_by, names),
                    clockOf(gone?.at, timeZone),
                  )}
                </small>
                <small className="pos-bill-extra">
                  {T.voidedWhy(reason, gone?.was_prepared === true)}
                </small>
                {gone?.note != null && gone.note.trim() !== '' && (
                  <small className="pos-bill-extra">{T.voidedNote(gone.note)}</small>
                )}
              </span>
              <s className="pos-bill-money">{formatCentavos(line.amounts.gross)}</s>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
