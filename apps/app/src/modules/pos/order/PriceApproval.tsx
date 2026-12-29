import type { PosStaff } from '@tamal/api-client';
import type { Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import '../orderSheet.css';
import { useManagerPin } from './useManagerPin';

interface Props {
  authority: Authority;
  /**
   * A right PIN: the manager and the proof key. The key is zeroed as soon as this returns, so a
   * caller that uses it later passes on a copy.
   */
  onApproved: (manager: PosStaff, keys: PinKeys) => Promise<void>;
  /** What the pad asks once a manager is picked; left out: a price (TM-2117: or a discount). */
  typePin?: (name: string) => string;
}

const T = S.pos.item;

/**
 * A manager's PIN to allow an open price under the dish's floor (#750, proposed): who, and the
 * pad. Like the void sheet, the PIN is checked on the tablet and the digits are zeroed right
 * after; nothing is shown, logged or kept.
 */
export function PriceApproval({ authority, onApproved, typePin = T.approvalTypePin }: Props) {
  const pin = useManagerPin(authority, authority.priceApprovers, true, onApproved);
  const { manager, ready, waitMs } = pin;
  return (
    <>
      <div className="pos-group" role="radiogroup" aria-labelledby="price-who">
        <span className="pos-label" id="price-who">
          {T.approvalWho}
        </span>
        <div className="pos-quick">
          {authority.priceApprovers.map((p) => (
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
                : T.approvalChoose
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
