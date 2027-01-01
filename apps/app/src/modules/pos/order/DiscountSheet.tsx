import type { DecimalString } from '@tamal/api-client';
import { useCallback, useId, useState } from 'react';
import type { VoidInfo } from '../../../local/queries';
import { type DiscountCommandInput, PosError } from '../../../local/orderStore';
import type { Authority } from '../../../pin/authority';
import { PinPad } from '../../../screens/PinPad';
import { clock, formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../floor/FloorSheet';
import '../orderSheet.css';
import { messageOf } from '../useOrderActions';
import { type DiscountDraft, type DiscountValue, previewOff, readDraft } from './discount';
import { useManagerPin } from './useManagerPin';

const T = S.pos.discount;
const PRESETS = ['5', '10', '15', '20', '50'] as const;

/**
 * #1744: the existing guards, said for a courtesy: a unit already paid (`paid_over_total`) or a
 * closed bill (`order_not_open`, where a dish was refunded) cannot be made free.
 */
export function courtesyRefusal(error: unknown): unknown {
  if (!(error instanceof PosError)) return error;
  if (error.code === 'paid_over_total') return new PosError('courtesy_paid', error.message);
  if (error.code === 'order_not_open') return new PosError('courtesy_closed', error.message);
  return error;
}

interface Props {
  /** The dish's name, for a discount on one dish; null for the whole order. */
  dish: string | null;
  /** What the discount comes off, in centavos: the dish, or the order's dishes after their own. */
  base: number;
  /**
   * #1744: the dish's quantity and its whole units when it has 2 or more (null: one, sold by
   * weight, or the whole order). With units, Cortesía asks "¿Cuántos?" (1 at first).
   */
  qty?: DecimalString | null;
  units?: number | null;
  /** #1744: what the table's bill would come to with that discount on the dish (the preview). */
  totalWith?: (value: DiscountValue) => number | null;
  /** This person holds `pos.discount`: they give it on their own name, with no PIN. */
  canGive: boolean;
  /**
   * TM-2111: "Pedir PIN para ampliar" opens the sheet with the bill's percent and reason already
   * chosen, so the manager's PIN is the only step left.
   */
  initial?: { percent: string; reasonCode: string } | null;
  authority: Authority;
  reasons: VoidInfo['discountReasons'];
  /** Saves it; rejects with a `PosError`. A PIN is already spent by then. */
  onConfirm: (input: DiscountCommandInput) => Promise<void>;
  onClose: () => void;
}

/**
 * A discount or a courtesy (#169, proposed): the type, the value, why, and either a button (the
 * person may discount) or a manager's PIN. Like the void sheet, the PIN is checked on the tablet
 * and turned into one proof for this discount; the digits are zeroed right after.
 */
export function DiscountSheet({
  dish,
  base,
  qty = null,
  units = null,
  totalWith,
  canGive,
  initial = null,
  authority,
  reasons,
  onConfirm,
  onClose,
}: Props) {
  const formId = useId();
  const [draft, setDraft] = useState<DiscountDraft>({
    kind: 'percent',
    percent: initial?.percent ?? '',
    pesos: '',
  });
  const [reason, setReason] = useState<string | null>(initial?.reasonCode ?? null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // #1744: a dish of 2 or more asks how many units the courtesy frees; 1 at first, so a mis-tap
  // gives the least away. A dish of one never sees the stepper: no extra tap.
  const asksHowMany = draft.kind === 'courtesy' && units !== null && units > 1;
  const count = Math.min(Math.max(draft.count ?? 1, 1), units ?? 1);
  const reading = readDraft({ ...draft, count }, base, units);
  const valid = reading.ok && reason !== null;
  const off = reading.ok ? previewOff(base, reading.value, qty ?? undefined) : null;
  const total = asksHowMany && reading.ok && totalWith ? totalWith(reading.value) : null;
  // TM-2111: a manager's PIN for a percent off the whole bill allows the pesos shown, no more
  const capped = dish === null && !canGive && draft.kind === 'percent';
  const kinds =
    dish === null ? (['percent', 'amount'] as const) : (['percent', 'amount', 'courtesy'] as const);

  const submit = useCallback(
    async (authorizer: DiscountCommandInput['authorizer']) => {
      if (!reading.ok || reason === null) return;
      try {
        await onConfirm({
          ...reading.value,
          reasonCode: reason,
          ...(authorizer === undefined ? {} : { authorizer }),
        });
      } catch (error) {
        throw reading.value.kind === 'courtesy' ? courtesyRefusal(error) : error;
      }
    },
    [onConfirm, reading, reason],
  );
  const pin = useManagerPin(authority, authority.priceApprovers, valid, async (who, keys) => {
    await submit({ staffId: who.id, keys });
  });
  const { manager, ready, waitMs } = pin;

  const blocker =
    reasons.length === 0
      ? T.noReasons
      : !canGive && authority.priceApprovers.length === 0
        ? T.noManagers
        : null;

  const problem =
    reading.ok || reading.why === 'empty'
      ? null
      : reading.why === 'too_big'
        ? T.amountTooBig
        : T.invalid;

  return (
    <Sheet
      onClose={onClose}
      title={dish === null ? T.orderTitle : T.lineTitle(dish)}
      subtitle={dish === null ? T.orderSubtitle : T.lineSubtitle}
    >
      <div className="pos-item-form pos-discount">
        {blocker !== null ? (
          <p className="pos-ticket-error" role="alert">
            <span>{blocker}</span>
          </p>
        ) : (
          <>
            <div className="pos-group" role="radiogroup" aria-labelledby={`${formId}-kind`}>
              <span className="pos-label" id={`${formId}-kind`}>
                {T.kind}
              </span>
              <div className="pos-quick">
                {kinds.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    role="radio"
                    aria-checked={draft.kind === kind}
                    className="pos-chip"
                    onClick={() => {
                      setDraft({ ...draft, kind });
                    }}
                  >
                    {T[kind]}
                  </button>
                ))}
              </div>
              {draft.kind === 'courtesy' && (
                <small>{asksHowMany ? T.courtesyNoteSome(count) : T.courtesyNote}</small>
              )}
            </div>
            {asksHowMany && (
              <div className="pos-stepper-row" role="group" aria-labelledby={`${formId}-units`}>
                <span className="pos-label" id={`${formId}-units`}>
                  {T.howMany}
                </span>
                <span className="pos-stepper">
                  <button
                    type="button"
                    className="pos-step"
                    aria-label={T.fewer}
                    disabled={count <= 1}
                    onClick={() => {
                      setDraft({ ...draft, count: count - 1 });
                    }}
                  >
                    <Icon name="minus" />
                  </button>
                  <output
                    className="pos-stepper-value pos-discount-count"
                    aria-live="polite"
                    data-testid="courtesy-count"
                  >
                    {T.unitsOf(count, units)}
                  </output>
                  <button
                    type="button"
                    className="pos-step"
                    aria-label={T.more}
                    disabled={count >= units}
                    onClick={() => {
                      setDraft({ ...draft, count: count + 1 });
                    }}
                  >
                    <Icon name="plus" />
                  </button>
                </span>
              </div>
            )}
            {draft.kind === 'percent' && (
              <div className="pos-group">
                <span className="pos-label" id={`${formId}-pct`}>
                  {T.percentLabel}
                </span>
                <div className="pos-quick" role="group" aria-labelledby={`${formId}-pct`}>
                  {PRESETS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={draft.percent === p}
                      className="pos-chip"
                      onClick={() => {
                        setDraft({ ...draft, percent: p });
                      }}
                    >
                      {T.percentTag(p)}
                    </button>
                  ))}
                </div>
                <input
                  className="pos-input pos-input-number"
                  type="text"
                  inputMode="decimal"
                  aria-label={T.percentOther}
                  value={draft.percent}
                  placeholder={T.percentPlaceholder}
                  maxLength={8}
                  autoComplete="off"
                  aria-invalid={problem !== null}
                  onChange={(event) => {
                    setDraft({ ...draft, percent: event.target.value });
                  }}
                />
              </div>
            )}
            {draft.kind === 'amount' && (
              <div className="pos-group">
                <label className="pos-label" htmlFor={`${formId}-pesos`}>
                  {T.amountLabel}
                </label>
                <input
                  id={`${formId}-pesos`}
                  className="pos-input pos-input-number"
                  type="text"
                  inputMode="decimal"
                  value={draft.pesos}
                  placeholder={T.amountPlaceholder}
                  maxLength={12}
                  autoComplete="off"
                  aria-invalid={problem !== null}
                  onChange={(event) => {
                    setDraft({ ...draft, pesos: event.target.value });
                  }}
                />
              </div>
            )}
            {problem !== null && (
              <p className="pos-ticket-error" role="alert">
                <span>{problem}</span>
              </p>
            )}
            {off !== null && (
              <p className="pos-discount-preview" role="status" data-testid="discount-preview">
                {asksHowMany && total !== null
                  ? T.courtesyPreview(count, units, formatCentavos(off), formatCentavos(total))
                  : capped && reading.ok && reading.value.kind === 'percent'
                    ? T.capPreview(
                        String(Number(reading.value.percent)),
                        formatCentavos(off),
                        formatCentavos(Math.max(0, base - off)),
                      )
                    : T.preview(formatCentavos(off), formatCentavos(Math.max(0, base - off)))}
              </p>
            )}
            <div className="pos-group" role="radiogroup" aria-labelledby={`${formId}-reason`}>
              <span className="pos-label" id={`${formId}-reason`}>
                {T.reason}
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
            {canGive ? (
              <>
                {failure !== null && (
                  <p className="pos-ticket-error" role="alert">
                    <span>{failure}</span>
                  </p>
                )}
                <button
                  type="button"
                  className="btn btn-primary btn-pos btn-block"
                  disabled={!valid || saving}
                  onClick={() => {
                    setSaving(true);
                    setFailure(null);
                    submit(undefined)
                      .catch((error: unknown) => {
                        setFailure(messageOf(error));
                      })
                      .finally(() => {
                        setSaving(false);
                      });
                  }}
                >
                  {T.apply}
                </button>
              </>
            ) : (
              <>
                <div className="pos-group" role="radiogroup" aria-labelledby={`${formId}-who`}>
                  <span className="pos-label" id={`${formId}-who`}>
                    {T.who}
                  </span>
                  <div className="pos-quick">
                    {authority.priceApprovers.map((p) => (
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
                          ? (pin.message ?? T.typePin(pin.pickedName))
                          : T.choose
                    }
                    wait={
                      waitMs > 0 && manager !== null
                        ? { caption: S.lock.waitFor(pin.pickedName), time: clock(waitMs) }
                        : null
                    }
                    onDigit={pin.onDigit}
                    onErase={pin.onErase}
                  />
                </section>
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
