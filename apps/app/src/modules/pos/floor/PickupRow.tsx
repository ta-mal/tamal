import type { Order } from '@tamal/api-client';
import { useId, useMemo, useState } from 'react';
import { useAwaitingPickup, useOrderCommands } from '../../../local/orderStore';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { orderTitle } from '../orders';
import { messageOf, type OrderTarget } from '../useOrderActions';
import { type KitchenWaitOptions, kitchenWaitOf } from './kitchenWait';
import { groupTotal, paidMethods, type PickupGroup, pickupGroups } from './pickupGroups';
import '../floorPickup.css';

/**
 * #1817 (approved by ERMO 2026-12-27, waiter loop r49, "para-llevar-en-mesas"): Mesas' "Para
 * llevar" row, near the top. A take-out paid before pickup stays here until "Entregar" (one tap,
 * no PIN), with the kitchen's state ("En cocina 4 min", then "Listo"). "+ Agregar" opens a new
 * bill under the same name, paid on its own: the paid one is never reopened. Unpaid take-outs
 * stay in "Sin mesa" as before. Nothing shows while none waits.
 */
export function PickupRow({
  now,
  kitchen,
  onOrder,
}: {
  now: number;
  kitchen: KitchenWaitOptions;
  onOrder: (target: OrderTarget) => void;
}) {
  const awaiting: Order[] = useAwaitingPickup();
  const groups = useMemo(() => pickupGroups(awaiting), [awaiting]);
  const commands = useOrderCommands();
  const heading = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  if (groups.length === 0 && note === null) return null;

  const handOut = (group: PickupGroup) => {
    if (commands === null || busy !== null) return;
    setBusy(group.lead.id);
    setNote(null);
    const name = orderTitle(group.lead);
    commands.handOut(group.orders.map((order) => order.id)).then(
      () => {
        setBusy(null);
        setNote({ bad: false, text: S.pos.floor.pickupHandedOut(name) });
      },
      (failure: unknown) => {
        setBusy(null);
        setNote({ bad: true, text: messageOf(failure) });
      },
    );
  };

  return (
    <section className="pos-area pos-pickup-row" aria-labelledby={heading}>
      <div className="pos-area-head">
        <h3 id={heading}>{S.pos.floor.pickupRow}</h3>
        <span>{S.pos.floor.pickupRowHint}</span>
      </div>
      {note !== null && (
        <p
          className={note.bad ? 'pos-receipt-note is-bad' : 'pos-receipt-note'}
          role={note.bad ? 'alert' : 'status'}
          data-testid="pickup-note"
        >
          {note.text}
        </p>
      )}
      {groups.length > 0 && (
        <ul className="pos-card-list" data-testid="pickup-row">
          {groups.map((group) => (
            <PickupCard
              key={group.lead.id}
              group={group}
              now={now}
              kitchen={kitchen}
              busy={busy !== null}
              onOpen={() => {
                onOrder({ orderId: group.lead.id, tableId: null, tableLabel: null });
              }}
              onAdd={() => {
                onOrder({
                  orderId: null,
                  tableId: null,
                  channel: 'takeout',
                  name: group.lead.name ?? null,
                  addOnOf: group.lead.id,
                });
              }}
              onHandOut={() => {
                handOut(group);
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function PickupCard({
  group,
  now,
  kitchen,
  busy,
  onOpen,
  onAdd,
  onHandOut,
}: {
  group: PickupGroup;
  now: number;
  kitchen: KitchenWaitOptions;
  busy: boolean;
  onOpen: () => void;
  onAdd: () => void;
  onHandOut: () => void;
}) {
  const { lead, orders } = group;
  const wait = kitchenWaitOf(orders, now, kitchen);
  const methods = paidMethods(orders)
    .map((method) => S.pos.floor.pickupMethods[method])
    .join(' · ');
  const title = orderTitle(lead);
  return (
    <li className="pos-pickup" data-order-id={lead.id}>
      <button
        type="button"
        className={`pos-card is-settled${wait?.state === 'ready' ? ' is-ready' : ''}`}
        data-testid="pickup-card"
        onClick={onOpen}
      >
        <span className="pos-card-badge" aria-hidden="true">
          <Icon name="bag" />
        </span>
        <span className="pos-card-text">
          <b>
            {title}{' '}
            <small className="pos-folio">{orders.map((order) => order.folio).join(' + ')}</small>
          </b>
          <small className="pos-pickup-paid">{S.pos.floor.pickupPaid(methods)}</small>
          {wait?.state === 'waiting' && (
            <span
              className={`pos-pill pos-pickup-kitchen${wait.slow ? ' is-slow' : ''}`}
              data-testid="pickup-kitchen"
            >
              <Icon name="clock" />
              {S.pos.kitchen.waiting(wait.minutes)}
            </span>
          )}
          {wait?.state === 'held' && (
            <span className="pos-pill pos-pickup-kitchen" data-testid="pickup-kitchen">
              <Icon name="clock" />
              {S.pos.kitchen.held}
            </span>
          )}
          {wait?.state === 'ready' && (
            <span className="pos-pill is-ready pos-pickup-kitchen" data-testid="pickup-kitchen">
              <Icon name="check" />
              {S.pos.floor.pickupReady}
            </span>
          )}
        </span>
        <span className="pos-card-end">
          <span className="pos-card-amount">{formatCentavos(groupTotal(orders))}</span>
        </span>
      </button>
      <div className="pos-pickup-actions">
        <button
          type="button"
          className="btn btn-outline btn-pos"
          data-testid="pickup-add"
          aria-label={S.pos.floor.pickupAddLabel(title)}
          disabled={busy}
          onClick={onAdd}
        >
          {S.pos.floor.pickupAdd}
        </button>
        <button
          type="button"
          className="btn btn-primary btn-pos"
          data-testid="pickup-hand-out"
          aria-label={S.pos.floor.pickupHandOutLabel(title)}
          disabled={busy}
          onClick={onHandOut}
        >
          {S.pos.floor.pickupHandOut}
        </button>
      </div>
    </li>
  );
}
