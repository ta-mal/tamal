import type { PosStaff } from '@tamal/api-client';
import type { Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import '../orderSheet.css';
import { useManagerPin } from '../order/useManagerPin';

interface Props {
  authority: Authority;
  /** The amount and the reason are filled in: with a manager picked the pad is ready. */
  formReady: boolean;
  /**
   * A right PIN: the manager and the proof key. The key is zeroed as soon as this returns; a
   * rejection is shown under the pad in words and the sheet stays open.
   */
  onApproved: (manager: PosStaff, keys: PinKeys) => Promise<void>;
  /** #1487: who may allow it (by default those who may record cash movements) and the words. */
  approvers?: readonly PosStaff[];
  typePin?: (name: string) => string;
  noApprovers?: string;
  /** #175: what the pad says until the form is filled in and someone is picked. */
  choose?: string;
}

const T = S.pos.cash;

/**
 * A manager's PIN to allow a cash movement for a person without `pos.cash_movement` (#1028,
 * #175): who, and the pad. The PIN is checked on the tablet and the digits are zeroed right
 * after; nothing is shown, logged or kept. With no manager who could, it says so in words.
 */
export function CashApproval({ authority, formReady, onApproved, ...words }: Props) {
  const approvers = words.approvers ?? authority.cashApprovers;
  const typePin = words.typePin ?? T.approvalTypePin;
  const pin = useManagerPin(authority, approvers, formReady, onApproved);
  const { manager, ready, waitMs } = pin;
  if (approvers.length === 0) {
    return (
      <p className="alert alert-error" role="alert" data-testid="cash-no-approvers">
        {words.noApprovers ?? T.noApprovers}
      </p>
    );
  }
  return (
    <>
      <div className="pos-group" role="radiogroup" aria-labelledby="cash-who">
        <span className="pos-label" id="cash-who">
          {T.approvalWho}
        </span>
        <div className="pos-quick">
          {approvers.map((p) => (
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
      <section className="pos-void-pad" aria-label={T.approvalWho} data-ready={ready}>
        <PinPad
          length={manager?.pin?.digits ?? 4}
          typed={pin.typed}
          disabled={!ready || pin.busy || waitMs > 0}
          shake={pin.shake}
          message={
            pin.busy
              ? S.lock.checking
              : ready
                ? (pin.message ?? typePin(pin.pickedName))
                : (words.choose ?? T.approvalChoose)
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
  );
}
