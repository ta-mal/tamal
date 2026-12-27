import type { Order } from '@tamal/api-client';
import { useEffect, useMemo, useState } from 'react';
import { heldOrders } from '../../../local/handOverAll';
import type { Floor, FloorTable } from '../../../local/queries';
import { formatCentavos, S } from '../../../strings';
import { messageOf } from '../useOrderActions';
import { orderTitle } from '../orders';
import { openOrdersOf } from './floor';
import { Sheet } from './FloorSheet';
import { type ActionId, actionRows } from './tableActions';
import '../floorActions.css';

const A = S.pos.floor.actions;

interface Props {
  floorTable: FloorTable;
  floor: Floor;
  canSell: boolean;
  who: (staffId: string) => string | null;
  /** A row that is not "Cambiar mesero" was tapped: the floor takes it from here. */
  onAct: (action: Exclude<ActionId, 'waiter'>, order: Order) => void;
  /** A name was tapped: the order goes to that person. */
  onHandOver: (order: Order, staffId: string, name: string) => Promise<void>;
  /**
   * #1718: whether "Pasar todas sus mesas a…" is offered for the holder's orders
   * (`handOverAll.mayHandOverAll`); and the signed-in person, whose own row says "mis mesas".
   */
  mayHandAll?: (holder: string) => boolean;
  me?: string | null;
  /** #1718: a name was tapped in "Pasar todas sus mesas a…": every order goes to that person. */
  onHandOverAll?: (orders: readonly Order[], staffId: string, name: string) => Promise<void>;
  onClose: () => void;
}

/**
 * #1242 (design 08 sections 3 and 5.7): what can be done with a table without opening its order.
 * One tap on a row does it, or starts it; a greyed row says why. "Cambiar mesero" turns the same
 * sheet into the names of the people on shift: tapping one hands the table over.
 */
export function ActionsSheet({
  floorTable,
  floor,
  canSell,
  who,
  onAct,
  onHandOver,
  mayHandAll,
  me = null,
  onHandOverAll,
  onClose,
}: Props) {
  const { orders } = floorTable;
  const [chosenId, setChosenId] = useState<string | null>(
    orders.length === 1 ? (orders[0]?.id ?? null) : null,
  );
  const [view, setView] = useState<'menu' | 'waiter' | 'all'>('menu');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const order = orders.find((each) => each.id === chosenId) ?? null;
  // #1718: every open order of the holder, offered when there is more than this one to hand.
  const holder = order?.assigned_to ?? null;
  const held = useMemo(
    () =>
      holder === null || onHandOverAll === undefined || mayHandAll?.(holder) !== true
        ? []
        : heldOrders(openOrdersOf(floor), holder),
    [holder, floor, mayHandAll, onHandOverAll],
  );
  // The table was closed or emptied by another tablet while the sheet was up.
  useEffect(() => {
    if (orders.length === 0) onClose();
  }, [orders.length, onClose]);

  const title = S.pos.floor.actions.title(floorTable.table.label);
  if (order === null) {
    return (
      <Sheet onClose={onClose} title={title} subtitle={A.chooseOrder}>
        <ul className="pos-actions-list">
          {orders.map((each) => (
            <li key={each.id}>
              <button
                type="button"
                className="pos-action"
                data-order-id={each.id}
                onClick={() => {
                  setChosenId(each.id);
                }}
              >
                <span>{orderTitle(each)}</span>
                <small>
                  {each.folio} · {formatCentavos(each.totals.total)}
                </small>
              </button>
            </li>
          ))}
        </ul>
      </Sheet>
    );
  }

  if (view === 'waiter') {
    // TODO: #1620 a third person (not the holder, not a manager) is offered only herself, or asked a manager's PIN.
    const others = floor.waiters.filter((person) => person.id !== order.assigned_to);
    const now = who(order.assigned_to);
    return (
      <Sheet
        onClose={onClose}
        title={title}
        subtitle={now === null ? A.waiterPick : `${A.waiterNow(now)} ${A.waiterPick}`}
      >
        <ul className="pos-actions-list" aria-label={A.waiter}>
          {others.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                className="pos-action is-name"
                data-staff-id={person.id}
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  setError(null);
                  onHandOver(order, person.id, person.name).catch((failure: unknown) => {
                    setError(messageOf(failure));
                    setBusy(false);
                  });
                }}
              >
                {person.name}
              </button>
            </li>
          ))}
        </ul>
        {error !== null && (
          <p className="pos-ticket-error" role="alert">
            <span>{error}</span>
          </p>
        )}
        <button
          type="button"
          className="btn btn-outline btn-pos btn-block"
          onClick={() => {
            setView('menu');
          }}
        >
          {A.back}
        </button>
      </Sheet>
    );
  }

  const holderName = who(order.assigned_to) ?? '';
  const heldList = A.tableList(held.map((each) => orderTitle(each)));
  if (view === 'all' && onHandOverAll !== undefined) {
    // #1718: the tap on a name hands every one of them over (no confirm: Deshacer undoes it).
    const others = floor.waiters.filter((person) => person.id !== order.assigned_to);
    return (
      <Sheet
        onClose={onClose}
        title={A.handAllTitle(holderName)}
        subtitle={`${heldList}. ${A.handAllPick}`}
      >
        <ul className="pos-actions-list" aria-label={A.handAll}>
          {others.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                className="pos-action is-name"
                data-staff-id={person.id}
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  setError(null);
                  onHandOverAll(held, person.id, person.name).catch((failure: unknown) => {
                    setError(messageOf(failure));
                    setBusy(false);
                  });
                }}
              >
                {person.name}
              </button>
            </li>
          ))}
        </ul>
        {error !== null && (
          <p className="pos-ticket-error" role="alert">
            <span>{error}</span>
          </p>
        )}
        <button
          type="button"
          className="btn btn-outline btn-pos btn-block"
          onClick={() => {
            setView('menu');
          }}
        >
          {A.back}
        </button>
      </Sheet>
    );
  }

  return (
    <Sheet onClose={onClose} title={title} subtitle={`${orderTitle(order)} · ${order.folio}`}>
      <ul className="pos-actions-list">
        {actionRows(order, floor, canSell).map((row) => (
          <li key={row.id}>
            <button
              type="button"
              className="pos-action"
              data-action={row.id}
              disabled={row.reason !== null}
              onClick={() => {
                if (row.id === 'waiter') setView('waiter');
                else onAct(row.id, order);
              }}
            >
              <span>{row.label}</span>
              {row.reason !== null && <small>{row.reason}</small>}
            </button>
          </li>
        ))}
        {held.length > 1 && floor.waiters.some((person) => person.id !== order.assigned_to) && (
          <li>
            <button
              type="button"
              className="pos-action"
              data-action="waiter-all"
              onClick={() => {
                setView('all');
              }}
            >
              <span>{order.assigned_to === me ? A.handAllMine : A.handAll}</span>
              <small>{A.handAllWhich(holderName, heldList)}</small>
            </button>
          </li>
        )}
      </ul>
    </Sheet>
  );
}
