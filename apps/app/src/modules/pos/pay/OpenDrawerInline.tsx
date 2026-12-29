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
 * #1250): the sheet's title carries "Caja cerrada · Abrir turno" (no extra height: the sheet still
 * fits a phone with the bills and Cobrar in view, #1192), and a tap opens the block that says
 * where the cash counts and asks the float; then the bill as always. Card and the rest never see
 * it. With none open no payment here has a shift to name (`no_open_shift`, any method), so the
 * block shows at once and the charge waits for it (skeptic review R1).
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

/** The chip beside the sheet's title while another drawer is open and the float is not asked. */
export function DrawerAskChip({
  ask,
  asking,
  onAsk,
}: {
  ask: 'none' | 'elsewhere' | 'nowhere';
  asking: boolean;
  onAsk: () => void;
}) {
  if (ask !== 'elsewhere' || asking) return null;
  return (
    <button
      type="button"
      className="chip chip-warn chip-button pos-drawer-chip"
      data-testid="pay-drawer-chip"
      onClick={onAsk}
    >
      {S.home.drawerClosed}
    </button>
  );
}

export function OpenDrawerInline({
  state,
  ask,
  asking,
  onOpen,
  early = null,
}: {
  state: DrawerState | null;
  ask: 'none' | 'elsewhere' | 'nowhere';
  /** The chip was tapped: the float is asked (with no drawer anywhere it always is). */
  asking: boolean;
  onOpen: (cents: number) => Promise<unknown>;
  /** "Efectivo cobrado antes de abrir caja", shown with the float field. */
  early?: ReactNode;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  if (ask === 'none' || (ask === 'elsewhere' && !asking)) return null;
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
      {early}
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
            autoFocus={ask === 'elsewhere'}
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
      {error !== null && (
        <p className="alert alert-error pos-pay-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
