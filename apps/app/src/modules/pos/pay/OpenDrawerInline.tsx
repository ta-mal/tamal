import { type KeyboardEvent, useId, useState } from 'react';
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
 * turno, then the bill as always. With none open a charge here has no drawer at all, so the
 * float is asked at once and the cash part waits for it. Card and the rest never see this.
 */
export function drawerAsk(
  state: DrawerState | null,
  mayOpen: boolean,
  cash: boolean,
): 'none' | 'elsewhere' | 'nowhere' {
  if (!cash || !mayOpen || state === null || state.mine) return 'none';
  return state.other === null ? 'nowhere' : 'elsewhere';
}

export function OpenDrawerInline({
  state,
  ask,
  onOpen,
}: {
  state: DrawerState | null;
  ask: 'none' | 'elsewhere' | 'nowhere';
  onOpen: (cents: number) => Promise<unknown>;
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
