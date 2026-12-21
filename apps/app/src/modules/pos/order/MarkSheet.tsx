import type { MenuItem } from '@tamal/api-client';
import { approverMode, type Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { useManagerPin } from './useManagerPin';

const T = S.pos.menu.mark;

interface Props {
  item: MenuItem;
  /** What the dish is now: true offers "Marcar agotado", false offers "Hay de nuevo". */
  available: boolean;
  authority: Authority;
  /** Saves the mark with the manager's proof; rejects with what the person is told. */
  onConfirm: (manager: { id: string }, keys: PinKeys) => Promise<void>;
  onClose: () => void;
}

/**
 * A manager marks a dish sold out, or back (#1244, decision D4: their PIN every time, even when
 * they are the one at the screen). The sheet is only the pad: the long press that opened it is
 * the first tap and the last digit is the second, so it is 1 gesture + PIN. The PIN is typed on
 * the pad, checked on the tablet and made into one proof for this dish and this way.
 */
export function MarkSheet({ item, available, authority, onConfirm, onClose }: Props) {
  const mode = approverMode(authority.managers);
  // A failure of the save is thrown to the pad, which shows it where its own messages go.
  const pin = useManagerPin(authority, authority.managers, true, onConfirm, mode === 'pin');
  const { manager, ready, waitMs } = pin;

  return (
    <Sheet
      onClose={onClose}
      title={available ? T.outTitle(item.name) : T.backTitle(item.name)}
      subtitle={available ? T.outSub : T.backSub}
    >
      <div className="pos-item-form pos-void">
        {authority.managers.length === 0 ? (
          <p className="pos-ticket-error" role="alert">
            <span>{T.noManagers}</span>
          </p>
        ) : (
          <>
            {mode === 'pick' && (
              <div className="pos-group" role="radiogroup" aria-labelledby="mark-who">
                <span className="pos-label" id="mark-who">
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
                      ? (pin.message ?? T.typePin(manager?.display_name ?? ''))
                      : T.choose
                }
                wait={
                  waitMs > 0
                    ? {
                        caption: manager === null ? T.waitAny : S.lock.wait(manager.display_name),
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
