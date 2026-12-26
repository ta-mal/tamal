import { approverMode, type Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { useManagerPin } from '../order/useManagerPin';
import { K } from './kitchenStrings';

const T = S.pos.menu.mark;

interface Props {
  /** "Listo" or "Revisado". */
  what: string;
  /** Whose event it is, as the staff list names them. */
  name: string;
  authority: Authority;
  /** Saves the vouch with the manager's proof; rejects with what the person is told. */
  onConfirm: (manager: { id: string }, keys: PinKeys) => Promise<void>;
  onClose: () => void;
}

/**
 * #1580 (proposed, recommended default): a manager confirms a kitchen event the server could not
 * prove, with their PIN every time (as "Marcar agotado", decision D4). The sheet is only the pad:
 * "Confirmar" on the ticket is the first tap and the last digit the second. Only people who may
 * void (`pos.void`) are asked; the server checks the same.
 */
export function VouchSheet({ what, name, authority, onConfirm, onClose }: Props) {
  const mode = approverMode(authority.managers);
  const pin = useManagerPin(authority, authority.managers, true, onConfirm, mode === 'pin');
  const { manager, ready, waitMs } = pin;

  return (
    <Sheet onClose={onClose} title={K.vouchFor(what, name)} subtitle={K.vouchSub}>
      <div className="pos-item-form pos-void">
        {authority.managers.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{T.noManagers}</span>
          </p>
        ) : (
          <>
            {mode === 'pick' && (
              <div className="pos-group" role="radiogroup" aria-labelledby="vouch-who">
                <span className="pos-label" id="vouch-who">
                  {T.who}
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
