import { useId, useRef, useState } from 'react';
import type { CashApproval as Approval } from '../../../local/shiftStore';
import type { Authority } from '../../../pin/authority';
import { S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import { parsePesos } from '../pay/pesos';
import { messageOf } from '../useOrderActions';
import { CashApproval } from './CashApproval';
import { openingFloatOf } from './openFloat';

const T = S.pos.cash;
const [CAPTURE, OTHER] = T.floatFixReasons;

interface Props {
  /** The person may correct alone (`pos.reopen`): "Guardar" saves, no PIN. */
  mayAlone: boolean;
  /** The tablet's PIN check, for the manager's PIN of anyone else (null only with no POS). */
  authority: Authority | null;
  onSave: (input: {
    openingFloat: number;
    reason: string;
    approval?: Approval;
  }) => Promise<unknown>;
  onClose: () => void;
}

/**
 * TM-2258 (proposed, "fondo-corregir", waiter loop r151): "Corregir fondo" on Caja. The right
 * float (empty: nothing to erase) and why, "Error de captura" already picked ("Otro" asks a short
 * text): a manager's "Corregir", the amount, "Guardar" = 3 taps. Someone who may not reopen has a
 * manager's PIN save it (`CashApproval`, those who may reopen), and the sheet shows her no amount
 * of the drawer (#1666): only what she types. It is no cash movement: the corte sums from it.
 */
export function FloatFixSheet({ mayAlone, authority, onSave, onClose }: Props) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState<string>(CAPTURE);
  const [other, setOther] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const amountId = useId();
  const otherId = useId();
  const typed = parsePesos(amount);
  const why = reason === OTHER ? other.trim() : reason;
  const ready = typed !== null && why !== '';
  const save = () => {
    if (inFlight.current) return;
    const float = openingFloatOf(amount);
    if ('error' in float) {
      setError(float.error);
      return;
    }
    if (why === '') return; // "Guardar" waits for the reason
    inFlight.current = true;
    setBusy(true);
    onSave({ openingFloat: float.cents, reason: why }).then(onClose, (failure: unknown) => {
      setError(messageOf(failure));
      setBusy(false);
      inFlight.current = false;
    });
  };
  const ask = !mayAlone && authority !== null;
  return (
    <Sheet
      title={T.floatFixTitle}
      subtitle={T.floatFixHint}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-outline btn-pos" onClick={onClose}>
            {T.cancel}
          </button>
          {mayAlone && (
            <button
              type="button"
              className="btn btn-primary btn-pos pos-submit"
              disabled={busy || why === ''}
              onClick={save}
            >
              {T.save}
            </button>
          )}
        </>
      }
    >
      <div className="cash-form">
        <label htmlFor={amountId} className="cash-label">
          {T.floatLabel}
        </label>
        <div className="pos-money">
          <span aria-hidden="true">$</span>
          <input
            id={amountId}
            className="pos-input"
            inputMode="decimal"
            autoComplete="off"
            autoFocus
            data-testid="float-fix-amount"
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value);
              setError(null);
            }}
          />
        </div>
        <div className="pos-quick" role="group" aria-label={T.reason}>
          {T.floatFixReasons.map((r) => (
            <button
              key={r}
              type="button"
              className="pos-chip"
              aria-pressed={reason === r}
              onClick={() => {
                setReason(r);
                setError(null);
              }}
            >
              {r}
            </button>
          ))}
        </div>
        {reason === OTHER && (
          <>
            <label htmlFor={otherId} className="cash-label">
              {T.floatFixOther}
            </label>
            <input
              id={otherId}
              className="pos-input"
              maxLength={120}
              placeholder={T.floatFixOtherPlaceholder}
              value={other}
              onChange={(event) => {
                setOther(event.target.value);
                setError(null);
              }}
            />
          </>
        )}
        {ask && (
          <CashApproval
            authority={authority}
            approvers={authority.reopeners}
            typePin={T.floatFixTypePin}
            noApprovers={T.floatFixNoApprovers}
            choose={T.floatFixChoose}
            formReady={ready}
            onApproved={async (manager, keys) => {
              if (typed === null || why === '') return;
              await onSave({
                openingFloat: typed,
                reason: why,
                approval: { staffId: manager.id, keys },
              });
              onClose();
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
