import { useId, useRef, useState } from 'react';
import type { Centavos } from '@tamal/api-client';
import type { CashApproval as Approval } from '../../../local/shiftStore';
import { dropChoices } from '../../../local/safeDrop';
import type { Authority } from '../../../pin/authority';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { parsePesos } from '../pay/pesos';
import { messageOf } from '../useOrderActions';
import { CashApproval } from './CashApproval';

const T = S.pos.cash;

interface Props {
  /** The drawer's cash now (the desk's `expected`, "Debía haber" at the close); null: too big. */
  cashNow: Centavos | null;
  /** The float that stands: "Todo menos fondo" leaves it in the drawer. */
  float: Centavos;
  /**
   * #1666 (proposed, "conteo-ciego"): the person may see what the drawer should hold
   * (`maySeeDrawerCash`, `pos.reopen`). Without it the sheet shows no figure of the drawer.
   */
  seesCash: boolean;
  /** Set for a person without `pos.cash_movement`: a manager's PIN saves it (#1028). */
  authority: Authority | null;
  onSave: (input: { amount: number; approval?: Approval }) => Promise<unknown>;
  /** #1666: a drop saved by one who does not see the drawer was more than it held. */
  onSavedOver?: () => void;
  onClose: () => void;
}

/**
 * #1656 (proposed, recommended default "retiro-fuerte", waiter loop r19): "Retiro a caja fuerte".
 * The amount is a chip ($500, $1,000, $2,000, or all but the float) or typed, then Confirmar:
 * 3 taps, no reason to pick, nothing to type. A drop of more than the drawer holds is said in
 * words and still saved (the server stores it and the corte flags it).
 *
 * #1666 (proposed, recommended default "conteo-ciego"; design 08 section 6.2): for someone who
 * may not see the drawer (a cashier) the sheet keeps the count blind: no "Efectivo en caja
 * ahora", no "Todo menos fondo" (#1669, proposed, "retiro-contado": she counts what she takes
 * out and picks or types that amount, so the drop is what reached the safe), and
 * no warning while typing (a warning that came and went with the amount would tell the drawer by
 * trying amounts): a drop of more than the drawer held is said in words, with no amount, after
 * it is saved (`onSavedOver`).
 */
export function SafeDropSheet({
  cashNow,
  float,
  seesCash,
  authority,
  onSave,
  onSavedOver,
  onClose,
}: Props) {
  // the chip tapped, by key: "Todo menos fondo" follows the drawer while the sheet is open
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const otherId = useId();
  // #1669 (proposed, "retiro-contado"): "Todo menos fondo" only for one who sees the drawer: a
  // cashier would know the drawer the moment it is saved, and it records the expected cash less
  // the float, so a shortage would move into the safe; she drops what she counts instead.
  // TODO: #1674 a manager's "Todo menos fondo" still moves a shortage into the safe
  const choices = dropChoices(seesCash ? cashNow : null, float).map((c) => ({
    ...c,
    key: c.rest ? 'rest' : String(c.amount),
  }));
  const chip = choices.find((c) => c.key === picked);
  const amount = chip?.amount ?? (typed.trim() === '' ? null : parsePesos(typed));
  const ready = amount !== null && amount > 0;
  const over = ready && cashNow !== null && amount > cashNow;
  const saved = () => {
    if (over && !seesCash) onSavedOver?.();
    onClose();
  };
  const save = () => {
    if (!ready || inFlight.current) {
      if (!ready) setError(S.pos.errors.invalid_amount);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    onSave({ amount }).then(saved, (failure: unknown) => {
      setError(messageOf(failure));
      setBusy(false);
      inFlight.current = false;
    });
  };
  return (
    <Sheet
      title={T.safeDrop}
      {...(seesCash
        ? { subtitle: `${T.cashNow}: ${cashNow === null ? '—' : formatCentavos(cashNow)}` }
        : {})}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-outline btn-pos" onClick={onClose}>
            {T.cancel}
          </button>
          {authority === null && (
            <button
              type="button"
              className="btn btn-primary btn-pos pos-submit"
              disabled={busy || !ready}
              onClick={save}
            >
              {T.safeDropConfirm}
            </button>
          )}
        </>
      }
    >
      <div className="cash-form">
        <div className="pos-quick cash-drop-chips" role="group" aria-label={T.amount}>
          {choices.map((choice) => (
            <button
              key={choice.key}
              type="button"
              className="pos-chip"
              aria-pressed={picked === choice.key}
              onClick={() => {
                setPicked(choice.key);
                setTyped('');
                setError(null);
              }}
            >
              {choice.rest ? T.safeDropRest : formatCentavos(choice.amount)}
              {choice.rest && <small>{formatCentavos(choice.amount)}</small>}
            </button>
          ))}
        </div>
        <label htmlFor={otherId} className="cash-label">
          {T.safeDropOther}
        </label>
        <div className="pos-money">
          <span aria-hidden="true">$</span>
          <input
            id={otherId}
            className="pos-input"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setPicked(null);
              setError(null);
            }}
          />
        </div>
        <p className="cash-note">
          {seesCash ? T.safeDropHint : `${T.safeDropCount} ${T.safeDropHint}`}
        </p>
        {over && seesCash && (
          <p className="alert alert-warning" role="status" data-testid="safe-drop-over">
            {T.safeDropOver(formatCentavos(cashNow))}
          </p>
        )}
        {authority !== null && (
          <CashApproval
            authority={authority}
            formReady={ready}
            onApproved={async (manager, keys) => {
              if (!ready) return;
              await onSave({ amount, approval: { staffId: manager.id, keys } });
              saved();
            }}
          />
        )}
        {error !== null && (
          <p className="alert alert-error pos-pay-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}
