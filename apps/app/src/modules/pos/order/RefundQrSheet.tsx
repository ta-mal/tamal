import { isApiError, newIdempotencyKey } from '@tamal/api-client';
import { useCallback, useState } from 'react';
import { requestQrRefund } from '../../../local/qrRefund';
import type { Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { usePosContext } from '../PosContext';
import { useManagerPin } from './useManagerPin';

const T = S.pos.qr;
const NOTE_MAX = 200;

interface Props {
  folio: string;
  paymentId: string;
  /** What is being refunded, in words: "Pago con QR $580.00". */
  what: string;
  authority: Authority;
  /** The server took the ask (`requested` or already `refunded`): the sheet closes. */
  onAsked: () => void;
  onClose: () => void;
}

/** What the person is told when the ask did not go through. */
export function refundFailure(error: unknown): string {
  if (isApiError(error)) return error.unreachable ? T.refundOffline : error.messageEs;
  return T.refundFailed;
}

/**
 * A manager's refund of a QR payment (#880): their PIN typed on the pad, checked on the tablet
 * and turned into one proof for this payment (the discount and reversal pattern). The server is
 * asked at once and the tablet saves nothing: with no network the ask fails and the payment
 * stands. The reversal comes back in a pull when the provider confirms.
 */
export function RefundQrSheet({ folio, paymentId, what, authority, onAsked, onClose }: Props) {
  const pos = usePosContext();
  const [note, setNote] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const confirm = useCallback(
    async (
      who: { id: string },
      keys: Parameters<typeof requestQrRefund>[1]['authorizer']['keys'],
    ) => {
      if (pos === null) return;
      setFailure(null);
      try {
        await requestQrRefund(pos.refundQr, {
          paymentId,
          deviceId: pos.deviceId,
          authorizer: { staffId: who.id, keys },
          note: note.trim() === '' ? null : note,
          // A new ask each time: the server holds one live refund per payment, whatever the key.
          idempotencyKey: newIdempotencyKey(),
          now: Date.now(),
        });
      } catch (error) {
        setFailure(refundFailure(error));
        return;
      }
      onAsked();
    },
    [pos, paymentId, note, onAsked],
  );
  const pin = useManagerPin(authority, authority.managers, true, confirm);
  const { manager, ready, waitMs } = pin;

  return (
    <Sheet onClose={onClose} title={T.refundTitle(folio, what)} subtitle={T.refundSubtitle}>
      <div className="pos-item-form pos-void">
        {authority.managers.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{S.pos.reversePayment.noManagers}</span>
          </p>
        ) : (
          <>
            <div className="pos-group">
              <label className="pos-label" htmlFor="refund-note">
                {T.refundNote}
              </label>
              <input
                id="refund-note"
                className="pos-input"
                type="text"
                value={note}
                maxLength={NOTE_MAX}
                placeholder={T.refundNotePlaceholder}
                autoComplete="off"
                enterKeyHint="done"
                disabled={pin.busy}
                onChange={(event) => {
                  setNote(event.target.value);
                }}
              />
            </div>
            <div className="pos-group" role="radiogroup" aria-labelledby="refund-who">
              <span className="pos-label" id="refund-who">
                {T.refundWho}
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
                      setFailure(null);
                      pin.setManager(p);
                    }}
                  >
                    {p.display_name}
                  </button>
                ))}
              </div>
            </div>
            {failure !== null && (
              <p className="pos-ticket-error" role="alert">
                <span>{failure}</span>
              </p>
            )}
            <section className="pos-void-pad" aria-label={T.refundWho} data-ready={ready}>
              <PinPad
                length={manager?.pin?.digits ?? 4}
                typed={pin.typed}
                disabled={!ready || pin.busy || waitMs > 0}
                shake={pin.shake}
                message={
                  pin.busy
                    ? S.lock.checking
                    : ready
                      ? (pin.message ?? T.refundPin(manager?.display_name ?? ''))
                      : T.refundChoose
                }
                wait={
                  waitMs > 0 && manager !== null
                    ? { caption: S.lock.wait(manager.display_name), time: clock(waitMs) }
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
