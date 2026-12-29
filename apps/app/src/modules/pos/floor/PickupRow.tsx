import type { Order } from '@tamal/api-client';
import { useEffect, useId, useMemo, useState } from 'react';
import { useAwaitingPickup, useOrderCommands } from '../../../local/orderStore';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { orderTitle } from '../orders';
import { messageOf, type OrderTarget } from '../useOrderActions';
import { type KitchenWaitOptions, kitchenWaitOf } from './kitchenWait';
import { Sheet } from './FloorSheet';
import {
  groupTotal,
  type HandOutAsk,
  handOutAsk,
  owedLine,
  paidLine,
  type PickupGroup,
  pickupGroups,
} from './pickupGroups';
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
  const groups = useMemo(
    () => readyFirst(pickupGroups(awaiting), now, kitchen),
    [awaiting, now, kitchen],
  );
  const commands = useOrderCommands();
  const heading = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [all, setAll] = useState(false);
  // #2168: the bag (its lead's id) whose Entregar is asking "¿Cobrar ahora o entregar sin
  // cobrar?". The bag and what it owes are read live: another tablet may charge, reopen or hand
  // it out while the question is up, and then the question goes.
  const [askingId, setAskingId] = useState<string | null>(null);
  const asking = useMemo(() => liveAsk(groups, askingId), [groups, askingId]);
  useEffect(() => {
    if (askingId !== null && asking === null) setAskingId(null);
  }, [askingId, asking]);
  if (groups.length === 0 && note === null && asking === null) return null;

  /** `owing`: what the bag still owed when "Entregar sin cobrar" was tapped (#2168). */
  const handOut = (group: PickupGroup, owing: number | null = null) => {
    if (commands === null || busy !== null) return;
    setBusy(group.lead.id);
    setNote(null);
    const name = orderTitle(group.lead);
    commands.handOut(group.orders.map((order) => order.id)).then(
      (done) => {
        setBusy(null);
        const whole = done.length >= group.orders.length;
        const said =
          owing === null
            ? S.pos.floor.pickupHandedOut(name)
            : S.pos.floor.pickupHandedOutOwing(name, formatCentavos(owing));
        setNote({ bad: !whole, text: whole ? said : S.pos.floor.pickupHandedOutPart(name) });
      },
      (failure: unknown) => {
        setBusy(null);
        setNote({ bad: true, text: messageOf(failure) });
      },
    );
  };

  return (
    <section className={`pos-area pos-pickup-row${all ? ' is-all' : ''}`} aria-labelledby={heading}>
      <div className="pos-area-head">
        <h3 id={heading}>{S.pos.floor.pickupRow}</h3>
        <span>{S.pos.floor.pickupRowHint}</span>
        {/* As "Sin mesa" (#1300): the first bag (CSS), one line, so the tables stay in the first
            screen; this opens the rest in place. */}
        {groups.length > 1 && (
          <button
            type="button"
            className="btn btn-outline pos-elsewhere-all"
            data-testid="pickup-all"
            aria-expanded={all}
            onClick={() => {
              setAll(!all);
            }}
          >
            {all ? S.pos.floor.elsewhereFewer : S.pos.floor.elsewhereAll(groups.length)}
          </button>
        )}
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
                // #2168: a bag that still owes asks once; a paid one (or $0.00) goes at once
                if (handOutAsk(group.orders) === null) handOut(group);
                else setAskingId(group.lead.id);
              }}
            />
          ))}
        </ul>
      )}
      {asking !== null && (
        <Sheet
          title={S.pos.floor.pickupOwesAsk(formatCentavos(asking.ask.due))}
          onClose={() => {
            setAskingId(null);
          }}
          footer={
            <>
              <button
                type="button"
                className="btn btn-outline btn-pos"
                data-testid="pickup-owes-hand-out"
                onClick={() => {
                  setAskingId(null);
                  handOut(asking.group, asking.ask.due);
                }}
              >
                {S.pos.floor.pickupOwesHandOut}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-pos pos-submit"
                data-testid="pickup-owes-pay"
                onClick={() => {
                  const order = asking.ask.payOn;
                  setAskingId(null);
                  onOrder({
                    orderId: order.id,
                    tableId: null,
                    tableLabel: null,
                    reopenToPay: true,
                  });
                }}
              >
                {S.pos.floor.pickupOwesPay}
              </button>
            </>
          }
        >
          <p className="pos-sheet-sub" data-testid="pickup-owes-bag">
            {orderTitle(asking.group.lead)} ·{' '}
            {asking.group.orders.map((order) => order.folio).join(' + ')}
          </p>
        </Sheet>
      )}
    </section>
  );
}

/** #2168: the asked bag as it is now, with what it owes now; null once it no longer owes or waits. */
function liveAsk(
  groups: readonly PickupGroup[],
  leadId: string | null,
): { group: PickupGroup; ask: HandOutAsk } | null {
  const group = leadId === null ? undefined : groups.find((each) => each.lead.id === leadId);
  const ask = group === undefined ? null : handOutAsk(group.orders);
  return group === undefined || ask === null ? null : { group, ask };
}

/** The bags the kitchen marked Listo first (the guest may be at the counter), then the newest. */
function readyFirst(
  groups: readonly PickupGroup[],
  now: number,
  kitchen: KitchenWaitOptions,
): PickupGroup[] {
  const ready = (group: PickupGroup) =>
    kitchenWaitOf(group.orders, now, kitchen)?.state === 'ready';
  const closedAt = (group: PickupGroup) =>
    Math.max(...group.orders.map((order) => Date.parse(order.closed_at ?? '') || 0));
  return groups
    .map((group) => ({ group, ready: ready(group), at: closedAt(group) }))
    .sort((a, b) => Number(b.ready) - Number(a.ready) || b.at - a.at)
    .map(({ group }) => group);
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
  const title = orderTitle(lead);
  const owed = owedLine(orders);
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
          <small className="pos-pickup-paid">{paidLine(orders)}</small>
          {owed !== null && (
            <small className="pos-card-owed" data-testid="pickup-due">
              {owed}
            </small>
          )}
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
          className="btn btn-outline"
          data-testid="pickup-add"
          aria-label={S.pos.floor.pickupAddLabel(title)}
          disabled={busy}
          onClick={onAdd}
        >
          {S.pos.floor.pickupAdd}
        </button>
        <button
          type="button"
          className="btn btn-primary"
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
