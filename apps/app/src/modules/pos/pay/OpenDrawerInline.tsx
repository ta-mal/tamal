import { type KeyboardEvent, type ReactNode, useId, useState } from 'react';
import type { DrawerState } from '../../../local/drawerState';
import { S } from '../../../strings';
import { messageOf } from '../useOrderActions';
import { parsePesos } from './pesos';

const T = S.pos.pay;

/**
 * #1954 (proposed, recommended default "caja-cerrada", waiter loop r83): Cobrar in cash on a
 * tablet whose own drawer is not open, for who may open it (`pos.shift`). With another drawer
 * of the location open the cash still goes through and counts there (contract 03 section 5.5,
 * #1250), and the sheet says so with "Abrir turno" beside it: Abrir turno, the float, Abrir
 * turno, then the bill as always; card and the rest never see it. With none open no payment
 * here has a shift to name (`no_open_shift`, any method), so the float is asked at once and the
 * charge waits for it (skeptic review R1).
 */
export function drawerAsk(
  state: DrawerState | null,
  mayOpen: boolean,
  cash: boolean,
): 'none' | 'elsewhere' | 'nowhere' {
  if (!mayOpen || state === null || state.mine) return 'none';
  if (state.other === null) return 'nowhere';
  return cash ? 'elsewhere' : 'none';
}

export function OpenDrawerInline({
  state,
  ask,
  onOpen,
  early = null,
}: {
  state: DrawerState | null;
  ask: 'none' | 'elsewhere' | 'nowhere';
  onOpen: (cents: number) => Promise<unknown>;
  /** "Efectivo cobrado antes de abrir caja", shown with the float field. */
  early?: ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  if (ask === 'none') return null;
  const open = ask === 'nowhere' || asking;
  const submit = async () => {
    const cents = parsePesos(text);
    if (cents === null) {
      setError(S.pos.errors.invalid_amount);
      return;
    }
    setBusy(true);
    try {
      await onOpen(cents);
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  };
  const enter = (event: KeyboardEvent<HTMLInputElement>) => {
    // the pay sheet is a form: Enter here opens the drawer, it never takes the payment
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void submit();
  };
  return (
    <div className="pos-group pos-pay-row pos-drawer-ask" data-testid="pay-drawer-closed">
      <p className="pos-drawer-line" role="status">
        {ask === 'nowhere'
          ? T.drawerClosedNone
          : T.drawerClosedElsewhere(state?.other?.name ?? null)}
      </p>
      {/* cash already taken into another drawer is said before the float is counted, so it
          is never counted into this drawer's float (security review R1) */}
      {open && early}
      {open ? (
        <div className="pos-drawer-open">
          <label className="pos-label" htmlFor={id}>
            <span>{S.pos.cash.floatLabel}</span>
          </label>
          <span className="pos-money">
            <span aria-hidden="true">$</span>
            <input
              id={id}
              className="pos-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              autoFocus={asking}
              value={text}
              onKeyDown={enter}
              onChange={(event) => {
                setText(event.target.value);
                setError(null);
              }}
            />
          </span>
          <button
            type="button"
            className="btn btn-primary btn-pos"
            aria-disabled={busy}
            onClick={() => {
              if (!busy) void submit();
            }}
          >
            {T.drawerOpen}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-outline btn-pos"
          onClick={() => {
            setAsking(true);
          }}
        >
          {T.drawerOpen}
        </button>
      )}
      {error !== null && (
        <p className="alert alert-error pos-pay-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
