import type { Station } from '@tamal/api-client';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { kitchenNow, splitClosedSend } from '../../../local/kitchenClose';
import type { OrderCommands } from '../../../local/orderStore';
import { onServerClock } from '../../../local/serverClock';
import { useKitchenClose } from '../../../local/useKitchenClose';
import { approverMode, type Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { KC } from '../kitchen/closeStrings';
import type { OrderActions } from '../useOrderActions';
import { pieces, type TicketRow, unsentRows } from './lines';
import { useManagerPin } from './useManagerPin';
import '../kitchen/kitchenClose.css';

type Send = OrderActions['send'];
type Which = Parameters<Send>[1];

interface Asking {
  orderId: string;
  out: ReadonlySet<string> | undefined;
  which: Which;
  keep: ReadonlySet<string> | undefined;
  /** The dishes for a kitchen station: they need the manager's PIN. */
  pin: TicketRow[];
  /** The dishes that go only to a bar: they go as before. */
  free: TicketRow[];
  /** Asked from a Cobrar: no "Enviar solo barra" (nobody pays for a dish that will not be made). */
  payFlow?: boolean;
}

/**
 * The rows a send with these arguments takes, as `useOrderActions.send` works them out: unsent,
 * not sold out (`out`), not another waiter's draft (`keep`), of the kind `which` asks for.
 */
function goingRows(
  rows: readonly TicketRow[],
  out: ReadonlySet<string> | undefined,
  which: Which,
  keep: ReadonlySet<string> | undefined,
): TicketRow[] {
  const mine = unsentRows(rows).filter((row) => keep?.has(row.key) !== true);
  const anyReady = mine.some((row) => row.line.held !== true && out?.has(row.key) !== true);
  const pick = which === 'waiting' && anyReady ? 'ready' : (which ?? 'ready');
  return mine.filter(
    (row) =>
      out?.has(row.key) !== true &&
      (pick === 'all' || (pick === 'waiting') === (row.line.held === true)),
  );
}

/**
 * #1837 (proposed, recommended default "ultima-llamada"): Enviar while the kitchen reads closed
 * (on this tablet's estimate of the server's clock). A dish for a kitchen station needs a
 * manager's PIN (`pos.sold_out`); one that goes only to a bar goes as before. When any dish of the
 * send needs it, Enviar opens "La cocina cerró" with those dishes: **Pedir PIN de gerente** (the
 * PIN adds `kitchen_closed_allowed` naming them, then everything goes), **Enviar solo barra (N)**
 * (only when bar dishes are among them) and **Cancelar**. Open or in last call, Enviar is as it
 * was. Taps for the waiter after the close: Enviar, Pedir PIN de gerente, then the PIN.
 */
export function useKitchenClosedSend({
  orderId,
  rows,
  stations,
  commands,
  authority,
  send,
  onCancel,
  soldOutKeys,
}: {
  /** The rows whose dish ran out: they never go, so they are never held for the PIN. */
  soldOutKeys?: ReadonlySet<string>;
  orderId: string | null;
  rows: readonly TicketRow[];
  stations: readonly Station[];
  commands: OrderCommands | null;
  authority: Authority | undefined;
  send: Send;
  /** The waiter kept the dishes ("Cancelar"): an "Enviar y cobrar" waiting for it stops. */
  onCancel: () => void;
}): { send: Send; sendForPay: Send; node: ReactNode; held: number } {
  const kitchen = useKitchenClose();
  const [asking, setAsking] = useState<Asking | null>(null);
  const kinds = useMemo(() => new Map(stations.map((s) => [s.id, s.kind])), [stations]);
  const { doc } = kitchen;
  // The unsent kitchen dishes a closed kitchen holds back (in pieces; 0 while open): Cobrar
  // reads it to ask this sheet before it lets such a dish go (#1837).
  const held = useMemo(
    () =>
      kitchen.now.state === 'closed'
        ? pieces(
            splitClosedSend(
              unsentRows(rows).filter((row) => soldOutKeys?.has(row.key) !== true),
              'closed',
              kinds,
            ).pin,
          )
        : 0,
    [kitchen.now.state, rows, soldOutKeys, kinds],
  );

  const guard = useCallback(
    (payFlow: boolean): Send =>
      (out, which, keep) => {
        // Read at the tap: the close may have come since the screen last drew.
        const state = kitchenNow(doc, onServerClock(Date.now())).state;
        if (state !== 'closed' || orderId === null) {
          send(out, which, keep);
          return;
        }
        const split = splitClosedSend(goingRows(rows, out, which, keep), state, kinds);
        if (split.pin.length === 0) {
          send(out, which, keep);
          return;
        }
        setAsking({ orderId, out, which, keep, pin: split.pin, free: split.free, payFlow });
      },
    [doc, orderId, rows, kinds, send],
  );
  const guarded = useMemo(() => guard(false), [guard]);
  // #1837 (proposed): in the pay flow (any Cobrar) the sheet offers only the PIN and "Cancelar":
  // a guest must not pay for a dish the kitchen will not make, so the waiter takes it off the
  // bill or gets a manager's PIN. Enviar on the order screen keeps "Enviar solo barra".
  const guardedForPay = useMemo(() => guard(true), [guard]);

  const node =
    asking === null ? null : (
      <KitchenClosedSheet
        asking={asking}
        authority={authority}
        onAllow={async (manager, keys) => {
          if (commands === null) throw new Error('no order commands');
          await commands.allowKitchenClosed(
            asking.orderId,
            asking.pin.map((row) => row.line.id),
            { staffId: manager.id, keys },
          );
          setAsking(null);
          send(asking.out, asking.which, asking.keep);
        }}
        onBarOnly={() => {
          setAsking(null);
          const keep = new Set([...(asking.keep ?? []), ...asking.pin.map((row) => row.key)]);
          send(asking.out, asking.which, keep);
        }}
        onClose={() => {
          setAsking(null);
          onCancel();
        }}
      />
    );
  return { send: guarded, sendForPay: guardedForPay, node, held };
}

/** "2 × Taco al pastor"; a dish by weight by its name alone. */
const dishText = (row: TicketRow) =>
  row.weight ? row.line.name : `${String(Number(row.line.qty))} × ${row.line.name}`;

export function KitchenClosedSheet({
  asking,
  authority,
  onAllow,
  onBarOnly,
  onClose,
}: {
  asking: Asking;
  authority: Authority | undefined;
  onAllow: (manager: { id: string }, keys: PinKeys) => Promise<void>;
  onBarOnly: () => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<'list' | 'pin'>('list');
  if (step === 'pin' && authority !== undefined) {
    return <AllowPinSheet authority={authority} onAllow={onAllow} onClose={onClose} />;
  }
  const bar = pieces(asking.free);
  return (
    <Sheet onClose={onClose} title={KC.sendTitle}>
      <div className="pos-item-form" data-testid="kitchen-closed-send">
        <p className="pos-kitchen-closed-lead">{KC.sendLead}</p>
        <ul className="pos-kitchen-closed-list" data-testid="kitchen-closed-dishes">
          {asking.pin.map((row) => (
            <li key={row.key}>{dishText(row)}</li>
          ))}
        </ul>
        <button
          type="button"
          className="btn btn-primary btn-pos"
          disabled={authority === undefined}
          onClick={() => {
            setStep('pin');
          }}
        >
          {KC.askPin}
        </button>
        {bar > 0 && asking.payFlow !== true && (
          <button type="button" className="btn btn-outline btn-pos" onClick={onBarOnly}>
            {KC.barOnly(bar)}
          </button>
        )}
        <button type="button" className="btn btn-outline btn-pos" onClick={onClose}>
          {KC.cancel}
        </button>
      </div>
    </Sheet>
  );
}

const T = S.pos.menu.mark;

/** The pad of someone who holds `pos.sold_out`; the last digit allows and sends. */
function AllowPinSheet({
  authority,
  onAllow,
  onClose,
}: {
  authority: Authority;
  onAllow: (manager: { id: string }, keys: PinKeys) => Promise<void>;
  onClose: () => void;
}) {
  const people = authority.soldOutApprovers;
  const mode = approverMode(people);
  const pin = useManagerPin(authority, people, true, onAllow, mode === 'pin');
  const { manager, ready, waitMs } = pin;
  return (
    <Sheet onClose={onClose} title={KC.pinTitle}>
      <div className="pos-item-form pos-void" data-testid="kitchen-closed-pin">
        {people.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{T.noManagers}</span>
          </p>
        ) : (
          <>
            {mode === 'pick' && (
              <div className="pos-group" role="radiogroup" aria-labelledby="kitchen-closed-who">
                <span className="pos-label" id="kitchen-closed-who">
                  {T.who}
                </span>
                <div className="pos-quick">
                  {people.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      role="radio"
                      aria-checked={manager?.id === p.id}
                      disabled={pin.busy}
                      className="pos-chip"
                      onClick={() => {
                        pin.setManager(p);
                      }}
                    >
                      {p.display_name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <section className="pos-void-pad" aria-label={T.who} data-ready={ready}>
              <PinPad
                length={pin.padSize}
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
                  waitMs > 0
                    ? {
                        caption: pin.pickedName === '' ? T.waitAny : S.lock.wait(pin.pickedName),
                        time: clock(waitMs),
                      }
                    : null
                }
                onDigit={pin.onDigit}
                onErase={pin.onErase}
              />
            </section>
          </>
        )}
      </div>
    </Sheet>
  );
}
