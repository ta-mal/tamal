import type { OrderLine } from '@tamal/api-client';
import { useCallback } from 'react';
import { approverMode, type Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { PinPad } from '../../../screens/PinPad';
import { clock, formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { useManagerPin } from './useManagerPin';

interface Props {
  line: OrderLine;
  /** How much the bill goes down by, in centavos (above 0). */
  drop: number;
  authority: Authority;
  /** Makes the change with the manager's PIN; rejects with what the person is told. */
  onConfirm: (authorizer: { staffId: string; keys: PinKeys }) => Promise<void>;
  onClose: () => void;
}

/**
 * #1831 (proposed, recommended default "cambiar-extras"): a change of extras on a sent dish that
 * lowers the bill is a discount on a dish the kitchen has, so a manager allows it with their PIN,
 * the same rule and permission as "Anular" (`pos.void`). Nothing else is asked: the reason is the
 * change itself. The digits are zeroed right after and never shown or kept.
 */
export function ChangePinSheet({ line, drop, authority, onConfirm, onClose }: Props) {
  const mode = approverMode(authority.managers);
  const confirm = useCallback(
    async (who: { id: string }, keys: PinKeys) => {
      await onConfirm({ staffId: who.id, keys });
    },
    [onConfirm],
  );
  const pin = useManagerPin(authority, authority.managers, true, confirm, mode === 'pin');
  const { manager, ready, waitMs } = pin;
  return (
    <Sheet
      onClose={onClose}
      title={S.pos.changeExtras.pinTitle(line.name)}
      subtitle={S.pos.changeExtras.pinSubtitle(formatCentavos(drop))}
    >
      <div className="pos-item-form pos-void">
        {authority.managers.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{S.pos.voidSheet.noManagers}</span>
          </p>
        ) : (
          <>
            {mode === 'pick' && (
              <div className="pos-group" role="radiogroup" aria-labelledby="change-who">
                <span className="pos-label" id="change-who">
                  {S.pos.voidSheet.who}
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
            <section className="pos-void-pad" aria-label={S.pos.voidSheet.who} data-ready={ready}>
              <PinPad
                length={pin.padSize}
                typed={pin.typed}
                disabled={!ready || pin.busy || waitMs > 0}
                shake={pin.shake}
                message={
                  pin.busy
                    ? S.lock.checking
                    : ready
                      ? (pin.message ?? S.pos.voidSheet.typePin(pin.pickedName))
                      : mode === 'pick'
                        ? S.pos.voidSheet.choose
                        : S.pos.voidSheet.chooseNoPick
                }
                wait={
                  waitMs > 0
                    ? {
                        caption:
                          pin.pickedName === ''
                            ? S.pos.voidSheet.waitAny
                            : S.lock.wait(pin.pickedName),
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
