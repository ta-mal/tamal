import type { OrderLine, PosStaff } from '@tamal/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { VoidInfo } from '../../../local/queries';
import type { VoidDishInput } from '../../../local/orderStore';
import type { Authority } from '../../../pin/authority';
import { readClock } from '../../../pin/throttle';
import { PinPad } from '../../../screens/PinPad';
import { clock, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { messageOf } from '../useOrderActions';
import '../orderSheet.css';

interface Props {
  line: OrderLine;
  authority: Authority;
  reasons: VoidInfo['reasons'];
  /** Saves the void; rejects with what the person is told. The PIN is already spent by then. */
  onConfirm: (input: VoidDishInput) => Promise<void>;
  onClose: () => void;
}

/**
 * Voiding a dish the kitchen already has (#168): why, whether it was made (waste), and a
 * manager's PIN. The PIN is typed on the pad, checked on the tablet and turned into one proof
 * for this void; the digits are zeroed right after and never shown or kept.
 */
export function VoidSheet({ line, authority, reasons, onConfirm, onClose }: Props) {
  const [reason, setReason] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<boolean | null>(null);
  const [manager, setManager] = useState<PosStaff | null>(
    authority.managers.length === 1 ? (authority.managers[0] ?? null) : null,
  );
  const [typed, setTyped] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [shake, setShake] = useState(false);
  const [waitUntil, setWaitUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  const digits = useRef<number[]>([]);

  const ready = reason !== null && prepared !== null && manager !== null;
  const waitMs = Math.max(0, waitUntil - now);

  useEffect(() => {
    if (waitMs === 0) return;
    const t = window.setInterval(() => {
      setNow(Date.now());
    }, 500);
    return () => {
      window.clearInterval(t);
    };
  }, [waitMs]);

  // A person's wait carries over from the lock screen: read it when they are picked.
  useEffect(() => {
    digits.current = [];
    setTyped(0);
    setMessage(null);
    if (manager === null) return;
    let stopped = false;
    void authority.waitOf(manager).then((left) => {
      if (stopped) return;
      setNow(Date.now());
      setWaitUntil(Date.now() + left);
    });
    return () => {
      stopped = true;
    };
  }, [manager, authority]);

  const submit = useCallback(
    async (entered: number[]) => {
      if (reason === null || prepared === null || manager === null) return;
      setBusy(true);
      try {
        const asked = await authority.ask(manager, entered);
        if (asked.kind === 'cantCheck') {
          setMessage(S.lock.cantCheck);
        } else if (asked.kind === 'blocked') {
          setNow(readClock().wall);
          setWaitUntil(readClock().wall + asked.waitMs);
          setMessage(null);
        } else if (asked.kind === 'wrong') {
          setShake(true);
          setNow(Date.now());
          setWaitUntil(Date.now() + asked.waitMs);
          setMessage(asked.waitMs > 0 ? null : S.lock.wrong(asked.triesLeft));
        } else {
          try {
            await onConfirm({
              reasonCode: reason,
              note: null,
              wasPrepared: prepared,
              authorizer: { staffId: manager.id, keys: asked.keys },
            });
          } catch (error) {
            setMessage(messageOf(error));
          }
        }
      } catch (error) {
        // The tablet could not count or save the try: said, never a silent sheet.
        setMessage(messageOf(error));
      } finally {
        digits.current = [];
        setTyped(0);
        setBusy(false);
      }
    },
    [authority, manager, onConfirm, prepared, reason],
  );

  const onDigit = useCallback(
    (d: number) => {
      if (!ready || busy || waitMs > 0) return;
      const size = manager.pin?.digits ?? 4;
      if (digits.current.length >= size) return;
      digits.current.push(d);
      setTyped(digits.current.length);
      setShake(false);
      if (digits.current.length === size) void submit(digits.current);
    },
    [ready, busy, waitMs, manager, submit],
  );
  const onErase = useCallback(() => {
    // While the PIN is being checked the digits are not touched: that would cost a wrong try.
    if (busy) return;
    digits.current.pop();
    setTyped(digits.current.length);
  }, [busy]);

  const blocker =
    authority.managers.length === 0
      ? S.pos.voidSheet.noManagers
      : reasons.length === 0
        ? S.pos.voidSheet.noReasons
        : null;

  return (
    <Sheet
      onClose={onClose}
      title={S.pos.voidSheet.title(line.name)}
      subtitle={S.pos.voidSheet.subtitle}
    >
      <div className="pos-item-form pos-void">
        {blocker !== null ? (
          <p className="pos-ticket-error" role="alert">
            <span>{blocker}</span>
          </p>
        ) : (
          <>
            <div className="pos-group" role="radiogroup" aria-labelledby="void-reason">
              <span className="pos-label" id="void-reason">
                {S.pos.voidSheet.reason}
              </span>
              <div className="pos-quick">
                {reasons.map((r) => (
                  <button
                    key={r.code}
                    type="button"
                    role="radio"
                    aria-checked={reason === r.code}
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
            <div className="pos-group" role="radiogroup" aria-labelledby="void-prepared">
              <span className="pos-label" id="void-prepared">
                {S.pos.voidSheet.prepared}
              </span>
              <div className="pos-quick pos-void-prepared">
                {([true, false] as const).map((yes) => (
                  <button
                    key={String(yes)}
                    type="button"
                    role="radio"
                    aria-checked={prepared === yes}
                    className="pos-chip"
                    onClick={() => {
                      setPrepared(yes);
                    }}
                  >
                    {yes ? S.pos.voidSheet.preparedYes : S.pos.voidSheet.preparedNo}
                  </button>
                ))}
              </div>
            </div>
            <div className="pos-group" role="radiogroup" aria-labelledby="void-who">
              <span className="pos-label" id="void-who">
                {S.pos.voidSheet.who}
              </span>
              <div className="pos-quick">
                {authority.managers.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={manager?.id === p.id}
                    disabled={busy}
                    className="pos-chip"
                    onClick={() => {
                      setManager(p);
                    }}
                  >
                    {p.display_name}
                  </button>
                ))}
              </div>
            </div>
            <section className="pos-void-pad" aria-label={S.pos.voidSheet.who} data-ready={ready}>
              <PinPad
                length={manager?.pin?.digits ?? 4}
                typed={typed}
                disabled={!ready || busy || waitMs > 0}
                shake={shake}
                message={
                  busy
                    ? S.lock.checking
                    : ready
                      ? (message ?? S.pos.voidSheet.typePin(manager.display_name))
                      : S.pos.voidSheet.choose
                }
                wait={
                  waitMs > 0 && manager !== null
                    ? { caption: S.lock.wait(manager.display_name), time: clock(waitMs) }
                    : null
                }
                onDigit={onDigit}
                onErase={onErase}
              />
            </section>
          </>
        )}
      </div>
    </Sheet>
  );
}
