import type { Order } from '@tamal/api-client';
import { useCallback, useMemo, useState } from 'react';
import type { RefundWholeBillInput } from '../../../local/orderStore';
import { type WholePart, wholeBillRefund } from '../../../local/wholeBill';
import type { Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { useManagerPin } from './useManagerPin';
import { useTipPaidOut } from './useTipPaidOut';
import { wholeRefundLines } from './wholeRefundText';

interface Props {
  order: Order;
  authority: Authority;
  /** Saves the refund; rejects with what the person is told. The PIN is already spent by then. */
  onConfirm: (input: RefundWholeBillInput) => Promise<void>;
  onClose: () => void;
}

const T = S.pos.wholeRefund;
const R = S.pos.refund;

/** #1592: a tip a payout already paid to its waiter is said before the PIN, as on 6.3's sheet. */
function TipPaidOutNote({ order, paymentId }: { order: Order; paymentId: string }) {
  const paid = useTipPaidOut(order, paymentId);
  if (paid === null) return null;
  return (
    <p className="notice" role="note" data-testid="refund-tip-paid-out">
      {R.tipPaidOut(formatCentavos(paid.tip), paid.name ?? R.unknownWaiter)}
    </p>
  );
}

/**
 * "Devolver toda la cuenta" on a closed bill (#1851, proposed, recommended default
 * "devolver-toda", waiter loop r57): what goes back, one line per payment with its tip
 * ("Tarjeta: devolver $201.25 en la terminal"), why, and one manager's PIN: about 8 taps. The bill
 * stays closed; the tablet only writes it down (one `dish_refunded` per payment). No drawer figure
 * is ever shown (a cashier counts blind).
 */
export function WholeRefundSheet({ order, authority, onConfirm, onClose }: Props) {
  const plan = useMemo(() => wholeBillRefund(order), [order]);
  const [reason, setReason] = useState<string | null>(null);
  const [done, setDone] = useState<readonly WholePart[] | null>(null);
  const formReady = plan !== null && reason !== null;

  const confirm = useCallback(
    async (who: { id: string }, keys: RefundWholeBillInput['authorizer']['keys']) => {
      if (plan === null || reason === null) return;
      await onConfirm({
        reasonCode: reason,
        expectedTotal: plan.total,
        authorizer: { staffId: who.id, keys },
      });
      setDone(plan.parts);
    },
    [onConfirm, plan, reason],
  );
  const pin = useManagerPin(authority, authority.managers, formReady, confirm);
  const { manager, ready, waitMs } = pin;

  if (done !== null) {
    return (
      <Sheet onClose={onClose} title={T.title(order.folio)} subtitle={R.doneTitle}>
        <div className="pos-item-form" role="status" data-testid="refund-whole-done">
          {wholeRefundLines(order, done, 'after').map((line) => (
            <p className="notice" key={line.paymentId}>
              {line.text}
            </p>
          ))}
          <button
            type="button"
            className="btn btn-primary btn-pos"
            data-testid="refund-whole-listo"
            onClick={onClose}
          >
            {R.done}
          </button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet onClose={onClose} title={T.title(order.folio)} subtitle={T.subtitle}>
      <div className="pos-item-form pos-void">
        {plan === null ? (
          <p className="pos-ticket-error" role="alert">
            <span>{S.pos.errors.nothing_to_refund}</span>
          </p>
        ) : authority.managers.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{R.noManagers}</span>
          </p>
        ) : (
          <>
            <div className="pos-group" role="status" data-testid="refund-whole-amounts">
              <span className="pos-label">{T.back}</span>
              {wholeRefundLines(order, plan.parts, 'before').map((line) => (
                <p className="notice" key={line.paymentId} data-testid="refund-whole-part">
                  {line.text}
                </p>
              ))}
              {plan.parts
                .filter((part) => part.tip > 0)
                .map((part) => (
                  <TipPaidOutNote key={part.paymentId} order={order} paymentId={part.paymentId} />
                ))}
            </div>
            <div className="pos-group" role="radiogroup" aria-labelledby="refund-whole-reason">
              <span className="pos-label" id="refund-whole-reason">
                {R.reason}
              </span>
              <div className="pos-quick">
                {R.reasons.map((r) => (
                  <button
                    key={r.code}
                    type="button"
                    role="radio"
                    aria-checked={reason === r.code}
                    disabled={pin.busy}
                    className="pos-chip"
                    onClick={() => {
                      setReason(r.code);
                    }}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
            {authority.managers.length > 1 && (
              <div className="pos-group" role="radiogroup" aria-labelledby="refund-whole-who">
                <span className="pos-label" id="refund-whole-who">
                  {R.who}
                </span>
                <div className="pos-quick">
                  {authority.managers.map((p) => (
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
            <section className="pos-void-pad" aria-label={R.who} data-ready={ready}>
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
        )}
      </div>
    </Sheet>
  );
}
