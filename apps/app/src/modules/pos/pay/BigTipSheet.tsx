import type { PosStaff } from '@tamal/api-client';
import { BIG_TIP_PCT } from '@tamal/money';
import type { Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { useManagerPin } from '../order/useManagerPin';
import '../orderSheet.css';

interface Props {
  authority: Authority;
  /**
   * A right PIN: the manager and the proof key for this one payment. The key is zeroed as soon
   * as this returns; a rejection is shown on the pad.
   */
  onApproved: (manager: PosStaff, keys: PinKeys) => Promise<void>;
  onClose: () => void;
}

const T = S.pos.pay.bigTip;

/**
 * A manager's PIN to allow a tip over 30 % of the check (#858, proposed): who, and the pad. Like
 * the discount and void sheets, the PIN is checked on the tablet and the digits are zeroed right
 * after; nothing is shown, logged or kept. Whoever holds `pos.discount` can allow it.
 */
export function BigTipSheet({ authority, onApproved, onClose }: Props) {
  const approvers = authority.priceApprovers;
  const pin = useManagerPin(authority, approvers, true, onApproved);
  const { manager, ready, waitMs } = pin;
  return (
    <Sheet onClose={onClose} title={T.title} subtitle={T.subtitle(BIG_TIP_PCT)}>
      <div className="pos-item-form pos-void" data-testid="big-tip-sheet">
        {approvers.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{T.noManagers}</span>
          </p>
        ) : (
          <>
            <div className="pos-group" role="radiogroup" aria-labelledby="big-tip-who">
              <span className="pos-label" id="big-tip-who">
                {T.who}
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
                      ? (pin.message ?? T.typePin(manager?.display_name ?? ''))
                      : T.choose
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
        <button type="button" className="btn btn-outline btn-pos" onClick={onClose}>
          {T.back}
        </button>
      </div>
    </Sheet>
  );
}
