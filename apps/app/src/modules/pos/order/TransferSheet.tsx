import type { Order } from '@tamal/api-client';
import { courtesyUnitsOf } from '@tamal/money';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Floor } from '../../../local/queries';
import {
  discountedToCopy,
  mergeNeedsManager,
  spreadsBillDiscount,
} from '../../../local/transferDocs';
import type { PinKeys } from '../../../pin/pinCrypto';
import type { Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { seatable } from '../floor/tableMarkView';
import { tipRuleText } from '../floor/tipRuleText';
import '../orderSheet.css';
import { amountLeft, orderTitle } from '../orders';
import { usePosContext } from '../PosContext';
import { messageOf } from '../useOrderActions';
import { tagOf } from './discount';
import { candidates, hasStandingPayment, joinWay, otherBlockText } from './mergeRules';
import { useManagerPin } from './useManagerPin';

const T = S.pos.transferSheet;

type Mode = 'move' | 'merge' | 'waiter';

interface Props {
  order: Order;
  floor: Floor;
  authority: Authority;
  /** The person at the screen may void what the kitchen has (`pos.void`): no manager needed to join. */
  canVoid: boolean;
  /** The person at the screen may give discounts (`pos.discount`): the discounts of the dishes join without a manager. */
  canDiscount: boolean;
  onMove: (tableId: string, label: string) => Promise<void>;
  onWaiter: (staffId: string, name: string) => Promise<void>;
  /**
   * Joins `source` into `target`. #1996: the order on screen is the source, unless it has a
   * payment that stands: then it is the target and the bill picked joins into it (`joinWay`).
   */
  onMerge: (
    source: Order,
    target: Order,
    authorizer?: { staffId: string; keys: PinKeys },
  ) => Promise<void>;
  onClose: () => void;
  /** #1242: the floor's "Unir" opens it on the join (default: the move). */
  initialMode?: Mode;
}

/**
 * One sheet for the three changes of an open order (#170): move it to a free table, join it into
 * another open order, hand it to another waiter. Each change is saved on the tablet at once and
 * written on the order's history; the sheet only chooses.
 */
export function TransferSheet(props: Props) {
  const { order, onClose } = props;
  const [mode, setMode] = useState<Mode>(props.initialMode ?? 'move');
  // #1693: an order with no table (a bar tab) moves to a free table too: a move, not a join.
  const modes: Mode[] = ['move', 'merge', 'waiter'];
  const active = mode;
  return (
    <Sheet onClose={onClose} title={orderTitle(order)} subtitle={T.subtitle}>
      <div className="pos-item-form pos-transfer">
        <div className="pos-group" role="group" aria-label={T.subtitle}>
          <div className="pos-quick">
            {modes.map((each) => (
              <button
                key={each}
                type="button"
                className="pos-chip"
                aria-pressed={active === each}
                data-mode={each}
                onClick={() => {
                  setMode(each);
                }}
              >
                {T.modes[each]}
              </button>
            ))}
          </div>
        </div>
        {active === 'move' && <MovePanel {...props} />}
        {active === 'merge' && <MergePanel {...props} />}
        {active === 'waiter' && <WaiterPanel {...props} />}
      </div>
    </Sheet>
  );
}

/** Runs a change, says why when it is refused and closes the sheet when it was saved. */
function useSaving(onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (change: () => Promise<void>) => {
      setBusy(true);
      setError(null);
      try {
        await change();
        onClose();
      } catch (failure) {
        setError(messageOf(failure));
        setBusy(false);
      }
    },
    [onClose],
  );
  return { busy, error, run };
}

function Failure({ error }: { error: string | null }) {
  return error === null ? null : (
    <p className="pos-ticket-error" role="alert">
      <span>{error}</span>
    </p>
  );
}

function MovePanel({ order, floor, onMove, onClose }: Props) {
  const [picked, setPicked] = useState<{ id: string; label: string } | null>(null);
  const { busy, error, run } = useSaving(onClose);
  const areas = floor.areas
    .map((area) => ({
      name: area.area.name,
      // #1923: a held or out-of-service table is not offered (take the hold off first)
      free: area.tables.filter((t) => seatable(t) && t.table.id !== order.table_id),
    }))
    .filter((area) => area.free.length > 0);
  return (
    <>
      <p className="pos-field-hint">{areas.length === 0 ? T.noFreeTables : T.moveHint}</p>
      {areas.map((area) => (
        <div className="pos-group" role="group" aria-label={area.name} key={area.name}>
          <span className="pos-label">{area.name}</span>
          <div className="pos-quick">
            {area.free.map(({ table }) => (
              <button
                key={table.id}
                type="button"
                className="pos-chip"
                aria-pressed={picked?.id === table.id}
                data-table-id={table.id}
                disabled={busy}
                onClick={() => {
                  setPicked({ id: table.id, label: table.label });
                }}
              >
                {table.label}
              </button>
            ))}
          </div>
        </div>
      ))}
      <Failure error={error} />
      <button
        type="button"
        className="btn btn-primary btn-pos btn-block"
        disabled={picked === null || busy}
        onClick={() => {
          if (picked !== null) void run(() => onMove(picked.id, picked.label));
        }}
      >
        {picked === null ? T.modes.move : T.moveConfirm(picked.label)}
      </button>
    </>
  );
}

/**
 * #1718 (design 5.7, principles 2 and 3): the tap on a name hands the order over, with no
 * "Pasar a …" after it: a hand-over is undone by handing it back.
 */
function WaiterPanel({ order, floor, onWaiter, onClose }: Props) {
  const { busy, error, run } = useSaving(onClose);
  const others = floor.waiters.filter((person) => person.id !== order.assigned_to);
  const now = floor.names[order.assigned_to];
  const pos = usePosContext();
  return (
    <>
      {now !== undefined && <p className="pos-field-hint">{T.waiterNow(now)}</p>}
      <p className="pos-field-hint">{others.length === 0 ? T.noWaiters : T.waiterHint}</p>
      {/* #1806 (proposed, "propina-quien-cobra"): whose the tips are, before the tap */}
      {others.length > 0 && (
        <p className="pos-field-hint pos-tip-rule" data-testid="tip-rule">
          {tipRuleText(
            order,
            pos?.permissions ?? [],
            pos?.staffId ?? null,
            (staffId) => floor.names[staffId] ?? null,
          )}
        </p>
      )}
      <div className="pos-quick" role="group" aria-label={T.modes.waiter}>
        {others.map((person) => (
          <button
            key={person.id}
            type="button"
            className="pos-chip"
            data-staff-id={person.id}
            disabled={busy}
            onClick={() => {
              void run(() => onWaiter(person.id, person.name));
            }}
          >
            {person.name}
          </button>
        ))}
      </div>
      <Failure error={error} />
    </>
  );
}

/** What to say when nobody with a PIN holds what the join needs: only the missing permission (#929). */
export function noApproverText(needsVoid: boolean, needsDiscount: boolean): string {
  if (needsVoid && needsDiscount) return T.mergeNoManagers;
  return needsDiscount ? T.mergeNoGivers : T.mergeNoVoiders;
}

function MergePanel({ order, floor, authority, canVoid, canDiscount, onMerge, onClose }: Props) {
  const [chosen, setPicked] = useState<Order | null>(null);
  const { busy, error, run } = useSaving(onClose);
  const options = useMemo(() => candidates(order, floor), [order, floor]);
  // #1996: a bill with a payment stays and the one picked joins into it (`joinWay`); a bill that
  // cannot come in (a payment of its own, a discount on all of it) is greyed and says why.
  const stays = hasStandingPayment(order);
  const reasons = useMemo(
    () => new Map(options.map((each) => [each.id, otherBlockText(order, each)])),
    [order, options],
  );
  const joinable = options.filter((each) => reasons.get(each.id) == null);
  // #1432: with one other open account there is nothing to choose: it is chosen already, so a
  // join is as many taps as a move (the sheet, "Unir cuentas", "Unir con ...").
  // The bill picked as this tablet has it now (another tablet may have added a payment or a sent
  // dish since the tap): one that cannot come in any more is no longer picked.
  const picked =
    chosen === null
      ? joinable.length === 1
        ? (joinable[0] ?? null)
        : null
      : (joinable.find((each) => each.id === chosen.id) ?? null);
  // The bill that goes away: its dishes are the ones voided and copied, so it is what needs a PIN.
  const leaving = stays ? picked : order;
  const needsVoid = leaving !== null && mergeNeedsManager(leaving, canVoid);
  const ownDiscounts = leaving !== null && !canDiscount && discountedToCopy(leaving).length > 0;
  // #2001: a discount on the whole of the bill that stays would cover the dishes that come in.
  // (A bill of this tablet's with one is blocked below, so in practice it is the bill picked.)
  const staying = stays ? order : picked;
  const billDiscount = staying?.discount ?? null;
  const asksBill =
    !canDiscount &&
    billDiscount !== null &&
    leaving !== null &&
    staying !== null &&
    spreadsBillDiscount(leaving, staying);
  const needsDiscount = ownDiscounts || asksBill;
  const needsManager = needsVoid || needsDiscount;
  // Who may allow it: whoever holds each permission the join needs (both: both).
  const approvers = useMemo(() => {
    const voiders = authority.managers;
    const givers = new Set(authority.priceApprovers.map((p) => p.id));
    if (needsVoid && needsDiscount) return voiders.filter((p) => givers.has(p.id));
    return needsDiscount ? authority.priceApprovers : voiders;
  }, [authority, needsVoid, needsDiscount]);
  const noApprover =
    needsManager && approvers.length === 0 ? noApproverText(needsVoid, needsDiscount) : null;
  // A payment that stands no longer blocks (the other bill joins into this one); one taken back
  // never did (#1301). Who may allow it depends on the bill picked when this one stays. A discount
  // on the whole bill still comes off first, also on a bill that stays: the dishes that come in
  // would fall under it, given for them by nobody (#2001).
  const blocked =
    order.split_mode === 'by_item' || order.split_mode === 'by_seat'
      ? T.mergeSplit
      : order.discount != null
        ? T.mergeDiscounted
        : stays || asksBill
          ? null
          : noApprover;
  const discountTags = {
    percent: S.pos.discount.percentTag,
    amount: S.pos.discount.amountTag,
    courtesy: S.pos.discount.courtesyTag,
    courtesyUnits: S.pos.discount.courtesyUnitsTag,
  };
  // The discounts the manager signs for, each dish with its value (they go with the copies).
  const signed = ownDiscounts ? discountedToCopy(leaving) : [];

  const merge = useCallback(
    (other: Order, authorizer?: { staffId: string; keys: PinKeys }) => {
      const way = joinWay(order, other);
      return onMerge(way.source, way.target, authorizer);
    },
    [onMerge, order],
  );
  const confirm = useCallback(
    async (who: { id: string }, keys: PinKeys) => {
      if (picked === null) return;
      await merge(picked, { staffId: who.id, keys });
      onClose();
    },
    [merge, onClose, picked],
  );
  const pin = useManagerPin(authority, approvers, picked !== null && needsManager, confirm);
  const { manager, ready, waitMs } = pin;
  // #1996, #2001: who may allow it can change with the bill picked (a discount on all of it asks
  // for `pos.discount`); a person no longer among them is let go (the one left is picked, as when
  // the sheet opens).
  const { setManager } = pin;
  useEffect(() => {
    const only = approvers.length === 1 ? (approvers[0] ?? null) : null;
    if (manager === null ? only !== null : !approvers.some((person) => person.id === manager.id)) {
      setManager(only);
    }
  }, [approvers, manager, setManager]);

  if (blocked !== null) {
    return (
      <p className="pos-ticket-error" role="alert">
        <span>{blocked}</span>
      </p>
    );
  }
  // TM-2197: a join has no Deshacer, so the pair is named before the button (or the PIN pad).
  const ask =
    picked === null ? null : (
      <p className="pos-field-hint pos-join-ask" data-testid="merge-ask">
        <strong>{T.mergeAsk(orderTitle(order), orderTitle(picked))}</strong>
      </p>
    );
  return (
    <>
      <p className="pos-field-hint">
        {options.length === 0
          ? T.noOthers
          : !stays
            ? T.mergeHint
            : joinable.length === 0
              ? T.noneJoinable
              : T.mergeHintStays}
      </p>
      {/* #1327: once the account is chosen and a manager's PIN is needed, it stands alone (with a
          way to choose again): a listing of seven takeouts pushed the keys below the screen. */}
      <div className="pos-quick" role="group" aria-label={T.modes.merge}>
        {(needsManager && picked !== null ? [picked] : options).map((each) => {
          const why = reasons.get(each.id) ?? null;
          return (
            <button
              key={each.id}
              type="button"
              className="pos-chip"
              aria-pressed={picked?.id === each.id}
              data-order-id={each.id}
              disabled={busy || pin.busy || why !== null}
              onClick={() => {
                setPicked(each);
              }}
            >
              {orderTitle(each)}
              <small>
                {why ?? `${each.folio} · ${formatCentavos(amountLeft(each) ?? each.totals.total)}`}
              </small>
            </button>
          );
        })}
        {needsManager && picked !== null && joinable.length > 1 && (
          <button
            type="button"
            className="pos-chip"
            disabled={busy || pin.busy}
            onClick={() => {
              setPicked(null);
            }}
          >
            {T.mergeChange}
          </button>
        )}
      </div>
      {needsManager && noApprover !== null ? (
        <p className="pos-ticket-error" role="alert">
          <span>{noApprover}</span>
        </p>
      ) : needsManager ? (
        <>
          {ask}
          <p className="pos-field-hint">
            {canVoid && needsVoid
              ? stays
                ? T.mergeManagerReopenedOther
                : T.mergeManagerReopened
              : asksBill && !needsVoid && !ownDiscounts
                ? T.mergeManagerBill
                : T.mergeManager}
          </p>
          {(signed.length > 0 || asksBill) && (
            <ul className="pos-field-hint" aria-label={T.mergeSigns} data-testid="merge-signs">
              {signed.map((line) => (
                <li key={line.id}>
                  {T.mergeSignsLine(
                    line.name,
                    line.discount == null
                      ? ''
                      : tagOf(line.discount, discountTags, formatCentavos, courtesyUnitsOf(line)),
                  )}
                </li>
              ))}
              {asksBill && (
                <li key="bill">
                  {T.mergeSignsBill(tagOf(billDiscount, discountTags, formatCentavos))}
                </li>
              )}
            </ul>
          )}
          <div className="pos-group" role="group" aria-labelledby="merge-who">
            <span className="pos-label" id="merge-who">
              {T.who}
            </span>
            <div className="pos-quick">
              {approvers.map((person) => (
                <button
                  key={person.id}
                  type="button"
                  className="pos-chip"
                  aria-pressed={manager?.id === person.id}
                  disabled={pin.busy}
                  onClick={() => {
                    pin.setManager(person);
                  }}
                >
                  {person.display_name}
                </button>
              ))}
            </div>
          </div>
          <section className="pos-void-pad" aria-label={T.who} data-ready={ready}>
            <PinPad
              length={manager?.pin?.digits ?? 4}
              typed={pin.typed}
              disabled={!ready || pin.busy || waitMs > 0}
              shake={pin.shake}
              message={
                pin.busy
                  ? S.lock.checking
                  : ready
                    ? (pin.message ?? T.typePin(pin.pickedName))
                    : T.choose
              }
              wait={
                waitMs > 0 && manager !== null
                  ? { caption: S.lock.waitFor(pin.pickedName), time: clock(waitMs) }
                  : null
              }
              onDigit={pin.onDigit}
              onErase={pin.onErase}
            />
          </section>
        </>
      ) : (
        <>
          {ask}
          <Failure error={error} />
          <button
            type="button"
            className="btn btn-primary btn-pos btn-block"
            disabled={picked === null || busy}
            aria-label={picked === null ? undefined : T.mergeConfirm(orderTitle(picked))}
            onClick={() => {
              if (picked !== null) void run(() => merge(picked));
            }}
          >
            {picked === null ? T.modes.merge : T.mergeYes}
          </button>
          {picked !== null && (
            <button type="button" className="btn btn-block" disabled={busy} onClick={onClose}>
              {T.mergeCancel}
            </button>
          )}
        </>
      )}
    </>
  );
}
