import type { DecimalString, DiscountScope, OrderLine } from '@tamal/api-client';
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
import {
  type DiscountDraft,
  type DiscountValue,
  linesOff,
  previewOff,
  readDraft,
} from './discount';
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

/** TM-2277: another dish of the order the waiter may tick to give it the same discount. */
export interface OtherDish {
  id: string;
  name: string;
  line: Pick<OrderLine, 'amounts' | 'qty'>;
}

interface Props {
  /** The dish's name, for a discount on one dish; null for the whole order. */
  dish: string | null;
  /** What the discount comes off, in centavos: the dish, or the order's dishes after their own. */
  base: number;
  /**
   * TM-2277: the whole order only: what a percent for one group of dishes comes off ("Solo
   * comida": the food after its own discounts). Left out: `base` for every group.
   */
  baseOf?: (scope: DiscountScope | null) => number;
  /**
   * TM-2277: a dish only: the order's other dishes that may take the same discount. Ticking them
   * gives each its own discount with one manager PIN (a percent or a whole courtesy).
   */
  others?: readonly OtherDish[];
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
  initial?: { percent: string; reasonCode: string; scope?: DiscountScope | null } | null;
  authority: Authority;
  reasons: VoidInfo['discountReasons'];
  /**
   * Saves it; rejects with a `PosError`. A PIN is already spent by then. `also`: the other dishes
   * ticked (TM-2277), empty for one dish or the whole order.
   */
  onConfirm: (input: DiscountCommandInput, also: readonly string[]) => Promise<void>;
  onClose: () => void;
}

const SCOPES = [null, 'food', 'drinks'] as const;

/**
 * A discount or a courtesy (#169, proposed): the type, the value, why, and either a button (the
 * person may discount) or a manager's PIN. Like the void sheet, the PIN is checked on the tablet
 * and turned into one proof for this discount; the digits are zeroed right after.
 */
export function DiscountSheet({
  dish,
  base,
  baseOf,
  others = [],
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
  // TM-2277: "Todo · Solo comida · Solo bebidas" (the whole bill's percent only), and the other
  // dishes ticked for the same discount (a dish only).
  const [scope, setScope] = useState<DiscountScope | null>(initial?.scope ?? null);
  const [also, setAlso] = useState<readonly string[]>([]);
  const ticked = others.filter((o) => also.includes(o.id));
  const several = dish !== null && ticked.length > 0;

  // #1744: a dish of 2 or more asks how many units the courtesy frees; 1 at first, so a mis-tap
  // gives the least away. A dish of one never sees the stepper: no extra tap. TM-2277: several
  // dishes take a whole courtesy each ("¿Cuántos?" is for one dish).
  const asksHowMany = !several && draft.kind === 'courtesy' && units !== null && units > 1;
  const count = Math.min(Math.max(draft.count ?? 1, 1), units ?? 1);
  // A group is only for a percent on the whole bill: never sent with an amount.
  const showsScope = dish === null && draft.kind === 'percent';
  const group = showsScope ? scope : null;
  const groupBase = dish === null && baseOf !== undefined ? baseOf(group) : base;
  const reading = readDraft(
    { ...draft, count },
    draft.kind === 'percent' ? groupBase : base,
    asksHowMany ? units : null,
  );
  const valid = reading.ok && reason !== null;
  const off = reading.ok
    ? previewOff(groupBase, reading.value, qty ?? undefined) +
      (several
        ? linesOff(
            ticked.map((o) => o.line),
            reading.value,
          )
        : 0)
    : null;
  const total = asksHowMany && reading.ok && totalWith ? totalWith(reading.value) : null;
  // TM-2111: a manager's PIN for a percent off the whole bill allows the pesos shown, no more
  const capped = dish === null && !canGive && draft.kind === 'percent';
  const kinds =
    dish === null
      ? (['percent', 'amount'] as const)
      : several
        ? (['percent', 'courtesy'] as const)
        : (['percent', 'amount', 'courtesy'] as const);

  const submit = useCallback(
    async (authorizer: DiscountCommandInput['authorizer']) => {
      if (!reading.ok || reason === null) return;
      try {
        await onConfirm(
          {
            ...reading.value,
            ...(group === null ? {} : { scope: group }),
            reasonCode: reason,
            ...(authorizer === undefined ? {} : { authorizer }),
          },
          several ? ticked.map((o) => o.id) : [],
        );
      } catch (error) {
        throw reading.value.kind === 'courtesy' ? courtesyRefusal(error) : error;
      }
    },
    [onConfirm, reading, reason, group, several, ticked],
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

  /** What the discount takes and what is left: the bill's whole `base` minus it. */
  const previewText = (taken: number): string => {
    const gone = formatCentavos(taken);
    const left = formatCentavos(Math.max(0, base - taken));
    if (asksHowMany && total !== null) {
      return T.courtesyPreview(count, units, gone, formatCentavos(total));
    }
    // TM-2277: "2 platillos · −$32.00"
    if (several) return T.linesPreview(1 + ticked.length, gone);
    if (reading.ok && reading.value.kind === 'percent' && (capped || group !== null)) {
      const percent = String(Number(reading.value.percent));
      if (group === null) return T.capPreview(percent, gone, left);
      // TM-2277: "20 % de la comida = $32.00 sobre lo pedido ahora · quedaría en $173.00"
      const words = T.scopeGroup[group];
      return capped
        ? T.scopedCapPreview(percent, words, gone, left)
        : T.scopedPreview(percent, words, gone, left);
    }
    return T.preview(gone, left);
  };

  const problem =
    reading.ok || reading.why === 'empty'
      ? null
      : reading.why === 'too_big'
        ? T.amountTooBig
        : T.invalid;

  return (
    <Sheet
      onClose={onClose}
      title={
        dish === null ? T.orderTitle : several ? T.linesTitle(1 + ticked.length) : T.lineTitle(dish)
      }
      subtitle={dish === null ? T.orderSubtitle : T.lineSubtitle}
    >
      <div className="pos-item-form pos-discount">
        {blocker !== null ? (
          <p className="pos-ticket-error" role="alert">
            <span>{blocker}</span>
          </p>
        ) : (
          <>
            {dish !== null && others.length > 0 && (
              <div className="pos-group" role="group" aria-labelledby={`${formId}-also`}>
                <span className="pos-label" id={`${formId}-also`}>
                  {T.also}
                </span>
                <div className="pos-quick" data-testid="discount-also">
                  {others.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      role="checkbox"
                      aria-checked={also.includes(o.id)}
                      disabled={pin.busy || saving}
                      className="pos-chip"
                      onClick={() => {
                        const next = also.includes(o.id)
                          ? also.filter((each) => each !== o.id)
                          : [...also, o.id];
                        setAlso(next);
                        // several dishes take a percent or a whole courtesy, never an amount
                        if (next.length > 0 && draft.kind === 'amount') {
                          setDraft({ ...draft, kind: 'percent' });
                        }
                      }}
                    >
                      {o.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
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
            {showsScope && (
              <div className="pos-group" role="radiogroup" aria-labelledby={`${formId}-scope`}>
                <span className="pos-label" id={`${formId}-scope`}>
                  {T.scope}
                </span>
                <div className="pos-quick">
                  {SCOPES.map((each) => (
                    <button
                      key={each ?? 'all'}
                      type="button"
                      role="radio"
                      aria-checked={scope === each}
                      disabled={pin.busy || saving}
                      className="pos-chip"
                      onClick={() => {
                        setScope(each);
                      }}
                    >
                      {T.scopes[each ?? 'all']}
                    </button>
                  ))}
                </div>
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
                {previewText(off)}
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
