import type { DecimalString, Discount, LineAllergy, MenuItem, OrderLine } from '@tamal/api-client';
import { MONEY_LIMITS } from '@tamal/money';
import { useEffect, useId, useRef, useState } from 'react';
import { chargesTheSame, OPEN_PRICE_FLOOR, PosError, weightQty } from '../../../local/orderDocs';
import type { Authority } from '../../../pin/authority';
import type { PinKeys } from '../../../pin/pinCrypto';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../floor/FloorSheet';
import { parsePesos, pesosText } from '../pay/pesos';
import { estimateCentavos, kilosText, parseKilos, seatChoices, wholeQty } from './lines';
import { asksToConfirm, showsWeightQuestion } from './weightCheck';
import { WeightField } from './WeightField';
import { stillMarking } from './allergy';
import { type AllergyHints, AllergyRow, needsOtherNote } from './AllergyRow';
import { hasAllergenData } from './dishInfo';
import { DishInfo } from './DishInfoSheet';
import { PriceApproval } from './PriceApproval';
import { normalizeNote, toggleNote } from './noteParts';
import { NoteField, spillId, type TableNoteLink, useCloseGuard } from './NoteField';
import { quickPartOf, unitNote, unitsOf, withoutCounted } from './unitNote';
import { UnitRow } from './UnitRow';
import { QuickForm } from './QuickSheet';
import {
  type GroupRule,
  isFull,
  isSingleChoice,
  less,
  missing,
  needsChoice,
  optionsOf,
  type Selection,
  selectionOf,
  takenOptions,
  toggle,
} from './modifiers';
import { OptionChoice } from './OptionChoice';
import '../orderSheet.css';

/** What the sheet is open for: a dish to add, or a row of the ticket to change. */
export interface ItemSheetTarget {
  item: MenuItem;
  rules: readonly GroupRule[];
  /**
   * #1173 (design 08 section 5.2): the tile's "+ Extras" or "Nota" button opens the short sheet of
   * that one thing; "face" (#1174) is the face tap of a dish with a required group: only
   * those groups. Left out: the whole dish sheet (a weight, an open price, or a line being
   * changed).
   */
  mode?: 'extras' | 'note' | 'face';
  /** The row being changed, with its line as it is now. Left out: a new line. */
  editing?: { rowKey: string; line: OrderLine };
  /** #1623: the sold-out row this dish takes the place of ("Cambiar"); a new dish on that row. */
  swap?: string;
  /**
   * #1831 "Cambiar extras" on a sent dish (with `mode` "extras" and `editing`): no option tap sends
   * it; the button sends the change once one is made and says what the bill does.
   */
  sentChange?: boolean;
  /**
   * #1903: the sent dish that ran out this new dish replaces ("Cambiar" on a sent line): the old
   * one's void sheet opens, and the new dish is added once that void stands.
   */
  replacesSent?: OrderLine;
  /** The order's guests and the seats its lines already use, for the seat chooser. */
  seats?: { guests: number | null; used: readonly number[]; current?: number | null };
  /** #1775: what was typed as "Otra" on this table, and the table's allergy, for the note sheet. */
  allergyHints?: AllergyHints;
}

/** What the person chose: what `addDish` and `replaceDish` take, apart from the dish. */
export interface Choice {
  /** A count; left out for a dish sold by weight. */
  qty?: number;
  /** Kilos as text, for a dish sold by weight. */
  weightKg?: string;
  /** Centavos, for a dish at an open price. */
  unitPrice?: number;
  /** #1905: `qty` when an option was taken more than once ("2 de pastor"). */
  options: { optionId: string; qty?: number }[];
  note: string | null;
  /** #1547: the guest's allergy, marked with the note sheet's "Alergia" row. Null: none. */
  allergy: LineAllergy | null;
  seat: number | null;
  /**
   * #750 (proposed): a manager's PIN allowed a price under the dish's floor. `keys` is a copy
   * for the one proof of this line; the order commands zero it.
   */
  priceApproval?: { staffId: string; keys: PinKeys };
  /**
   * TM-2117 (proposed): Cambiar moved the price of a dish with a discount and a manager's PIN
   * allows the discount again on it. `keys` is a copy for that one proof; the commands zero it.
   */
  discountApproval?: { staffId: string; keys: PinKeys };
}

interface ItemSheetProps {
  /** Null while the sheet is closed. */
  target: ItemSheetTarget | null;
  /** #1201: the one-tap notes: the location's own, or the app's starter list. */
  quickNotes: readonly string[];
  /** Who may allow a price under the floor with their PIN. Left out: nobody. */
  authority?: Authority | null;
  /** TM-2117: this person holds `pos.discount`, so a discount goes again on their own name. */
  canDiscount?: boolean;
  /** TM-2117: the discount reasons' names by code, for what a dish's discount says. */
  discountReasons?: Readonly<Record<string, string>>;
  /** TM-2271: the table's note, where a dish note that is full goes on. Left out: no table. */
  tableNote?: TableNoteLink | null;
  onSubmit: (choice: Choice, target: ItemSheetTarget) => void;
  onRemove: (rowKey: string) => void;
  onClose: () => void;
}

/**
 * The sheet of a dish: its option groups (each with its rule in words), a note for the kitchen
 * and how many. The button at the bottom says what is still missing, or what it adds. The
 * amount on it is a preview of the menu price; the ticket's amounts are the order's.
 */
export function ItemSheet({
  target,
  quickNotes,
  authority,
  canDiscount = false,
  discountReasons = {},
  tableNote = null,
  onSubmit,
  onRemove,
  onClose,
}: ItemSheetProps) {
  if (target === null) return null;
  if (target.mode !== undefined) {
    return (
      <QuickForm
        key={`${target.mode}-${target.editing?.rowKey ?? target.item.id}`}
        target={target}
        quickNotes={quickNotes}
        tableNote={tableNote}
        onSubmit={onSubmit}
        onClose={onClose}
      />
    );
  }
  return (
    // Every dish starts with nothing chosen: a new form for each.
    <ItemForm
      key={target.editing?.rowKey ?? target.item.id}
      target={target}
      quickNotes={quickNotes}
      authority={authority ?? null}
      canDiscount={canDiscount}
      discountReasons={discountReasons}
      tableNote={tableNote}
      onSubmit={onSubmit}
      onRemove={onRemove}
      onClose={onClose}
    />
  );
}

/** TM-2117: what a dish's discount says at the top of its Cambiar sheet. */
function keptWords(discount: Discount, reasons: Readonly<Record<string, string>>): string {
  const reason = reasons[discount.reason_code] ?? discount.reason_code;
  const T = S.pos.item;
  if (discount.kind === 'courtesy') {
    return discount.qty == null
      ? T.courtesyKept(reason)
      : T.courtesyUnitsKept(discount.qty, reason);
  }
  const what =
    discount.kind === 'percent'
      ? S.pos.discount.percentTag(discount.percent ?? '')
      : formatCentavos(discount.amount ?? 0);
  return T.discountKept(what, reason);
}

function ItemForm({
  target,
  quickNotes,
  authority,
  canDiscount = false,
  discountReasons = {},
  tableNote = null,
  onSubmit,
  onRemove,
  onClose,
}: Omit<ItemSheetProps, 'authority'> & { target: ItemSheetTarget; authority: Authority | null }) {
  const formId = useId();
  const { item, rules, editing } = target;
  const [selection, setSelection] = useState<Selection>(() =>
    editing === undefined ? {} : selectionOf(editing.line, rules),
  );
  const [note, setNote] = useState(editing?.line.note ?? '');
  const [spill, setSpill] = useState('');
  /** TM-2271: a note that went past 80 still waits to be moved: nothing adds until it is. */
  const held = tableNote !== null && spill.trim() !== '';
  const guardedClose = useCloseGuard(held, `${formId}-note`, onClose);
  const [allergy, setAllergy] = useState<LineAllergy | null>(editing?.line.allergy ?? null);
  const byWeight = item.sold_by_weight === true;
  const openPrice = item.open_price === true;
  const [count, setCount] = useState(() =>
    editing === undefined || byWeight ? 1 : (wholeQty(editing.line.qty) ?? 1),
  );
  // #1865: the chip asked "¿A cuántos?" while the dish has more than one unit.
  const [askUnits, setAskUnits] = useState<string | null>(null);
  const units = byWeight ? 1 : unitsOf(item.name, count);
  // What is typed stays text until it is checked: a weight in kilos, a price in pesos.
  const [weightText, setWeightText] = useState(() =>
    editing !== undefined && byWeight ? editing.line.qty : '',
  );
  const [priceText, setPriceText] = useState(() =>
    editing !== undefined && openPrice ? pesosText(editing.line.price) : '',
  );
  // A new dish takes the seat chosen on the order's seat strip (#1201); a line keeps its own.
  const [seat, setSeat] = useState<number | null>(
    editing === undefined ? (target.seats?.current ?? null) : (editing.line.seat ?? null),
  );
  const [tried, setTried] = useState(false);
  // #750 (proposed): the PIN pad of the manager who allows a price under the floor.
  const [asking, setAsking] = useState(false);
  // TM-2102 (proposed): "¿Seguro? 35 kg = $16,800.00" is on screen, in place of the buttons.
  const [confirming, setConfirming] = useState(false);
  // TM-2117 (proposed): the PIN pad of the manager who allows the discount again at a new price.
  const [askingDiscount, setAskingDiscount] = useState(false);
  const discountPad = useRef<HTMLDivElement>(null);
  const groupRefs = useRef(new Map<string, HTMLDivElement>());
  const weightRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);

  const pending = missing(rules, selection);
  const extras = takenOptions(rules, selection).reduce((sum, o) => sum + (o.price_delta ?? 0), 0);

  // The weight and the price are checked by the order's own rules, so the sheet and the order
  // can never disagree about what is acceptable.
  const kilos = parseKilos(weightText.replace(',', '.'));
  let weightProblem: string | null = null;
  let weightValue: string | null = null;
  if (byWeight) {
    try {
      if (kilos === null) throw new PosError('weight_invalid', 'not a weight');
      weightValue = weightQty(item, kilos);
    } catch (failure) {
      const code = failure instanceof PosError ? failure.code : 'weight_invalid';
      weightProblem =
        weightText.trim() === ''
          ? S.pos.errors.weight_required
          : code === 'weight_too_small'
            ? S.pos.errors.weight_too_small
            : S.pos.errors.weight_invalid;
    }
  }
  const typedPrice = openPrice ? parsePesos(priceText) : null;
  const floor = item.min_price ?? null;
  // #788 (proposed): under 1 peso no dish takes a price, PIN or not: the plain floor.
  const plainFloor = Math.max(floor ?? 0, OPEN_PRICE_FLOOR);
  const typed = openPrice && typedPrice !== null && typedPrice >= 1 ? typedPrice : null;
  // Under the dish's own floor: a manager may allow it with their PIN, when the tablet knows one.
  // #796 (proposed): the server holds the net unit price (money-off options included) under the
  // floor too, so a typed price at the floor with such an option also waits for a manager.
  const netBelow = typed !== null && floor !== null && typed >= floor && typed + extras < floor;
  const belowFloor =
    typed !== null &&
    floor !== null &&
    typed >= OPEN_PRICE_FLOOR &&
    (typed < floor || typed + extras < floor);
  const approvers = authority !== null && authority.priceApprovers.length > 0 ? authority : null;
  const needsManager = belowFloor && approvers !== null;
  const unitPrice = openPrice ? (typedPrice ?? 0) : item.price;
  const quantity = byWeight ? weightValue : String(count);
  const charged =
    quantity === null ? null : estimateCentavos({ unit: unitPrice, extras, qty: quantity });
  const priceProblem =
    openPrice && (typedPrice === null || typedPrice < 1)
      ? priceText.trim() === ''
        ? S.pos.errors.price_required
        : S.pos.errors.price_invalid
      : typed !== null && typed < plainFloor && !needsManager
        ? // #796 item 5 (proposed): a tablet with no approver says why, instead of only the floor.
          belowFloor
          ? S.pos.item.priceNoApprover(formatCentavos(plainFloor))
          : S.pos.item.priceTooLowAt(formatCentavos(plainFloor))
        : typed !== null && belowFloor && !needsManager
          ? S.pos.item.priceNoApprover(formatCentavos(plainFloor))
          : typed !== null && charged !== null && charged < OPEN_PRICE_FLOOR
            ? S.pos.item.chargeTooLow(formatCentavos(OPEN_PRICE_FLOOR))
            : null;
  const estimate = quantity === null || priceProblem !== null ? null : charged;
  // TM-2102: the question, when this weight and what it charges look like a slip.
  const weightCheck =
    byWeight && weightValue !== null && charged !== null && asksToConfirm(weightValue, charged)
      ? S.pos.item.weightCheck(kilosText(weightValue as DecimalString), formatCentavos(charged))
      : null;

  // TM-2117 (proposed, recommended default, waiter loop r120): a dish with a discount keeps it.
  // The same dish, count and price (a note, a seat, an extra of the same price) needs nobody;
  // a new price needs the discount given again: the person's own `pos.discount`, else a
  // manager's PIN in this sheet (the PIN of a price under the floor serves: one PIN, not two).
  const kept = editing?.line.discount ?? null;
  const discountMoves =
    kept !== null &&
    editing !== undefined &&
    (quantity === null ||
      !chargesTheSame(editing.line, {
        menu_item_id: item.id,
        qty: quantity as OrderLine['qty'],
        price: unitPrice as OrderLine['price'],
        modifiers: [{ price_delta: extras, qty: 1 }] as NonNullable<OrderLine['modifiers']>,
      }));
  const discountProblem =
    kept === null || !discountMoves
      ? null
      : kept.kind === 'amount' && charged !== null && (kept.amount ?? 0) > charged
        ? S.pos.item.discountOverPrice(formatCentavos(kept.amount ?? 0))
        : kept.kind === 'courtesy' && kept.qty != null && count <= kept.qty
          ? S.pos.errors.courtesy_qty_invalid
          : !canDiscount && !needsManager && approvers === null
            ? S.pos.item.discountNoApprover
            : null;
  const needsDiscountPin =
    discountMoves && discountProblem === null && !canDiscount && !needsManager;
  const showDiscountPad = needsDiscountPin && askingDiscount && approvers !== null;
  useEffect(() => {
    if (showDiscountPad) discountPad.current?.scrollIntoView({ block: 'nearest' });
  }, [showDiscountPad]);

  const submit = () => {
    const [first] = pending;
    if (first !== undefined) {
      // Not a dead button: it takes the person to what is missing.
      const group = groupRefs.current.get(first.group.id);
      group?.scrollIntoView({ block: 'center' });
      group?.querySelector('input')?.focus();
      return;
    }
    if (weightProblem !== null || priceProblem !== null) {
      setTried(true);
      (weightProblem !== null ? weightRef : priceRef).current?.focus();
      return;
    }
    if (needsOtherNote(allergy, note)) {
      document.getElementById(`${formId}-note`)?.focus();
      return;
    }
    if (held) {
      // TM-2271: what went past 80 is never lost: it moves to the table note first.
      document.getElementById(spillId(`${formId}-note`))?.focus();
      return;
    }
    if (discountProblem !== null) {
      setTried(true);
      return;
    }
    // TM-2102 (proposed): a weight over 5 kg or a line over $2,000.00 is asked about once, so a
    // missed decimal point ("35" for "0.35") is caught before it reaches the kitchen.
    if (weightCheck !== null) {
      setConfirming(true);
      return;
    }
    proceed();
  };

  const proceed = () => {
    if (needsManager) {
      // Not an error: the manager's PIN is next.
      setAsking(true);
      return;
    }
    if (needsDiscountPin) {
      // TM-2117: the choice stays; the manager's PIN for the discount is next, in this sheet.
      setAskingDiscount(true);
      return;
    }
    onSubmit(choice(), target);
  };

  const fixWeight = () => {
    setConfirming(false);
    weightRef.current?.focus();
    weightRef.current?.select();
  };

  // #1135 (design 08 §1 rule 3): on a new line with a fixed price, the tap on the last required
  // choice adds the dish, with no "Agregar" after it. Weight, open price, a group that still
  // takes more (e.g. 1 to 3) and a line being changed keep the button. So does a dish whose
  // allergy is being marked (#1572): "Agregar" adds it whole.
  const addsOnChoice = (next: Selection): boolean =>
    editing === undefined &&
    !held &&
    !stillMarking(item, allergy) &&
    !byWeight &&
    !openPrice &&
    needsChoice(rules) &&
    missing(rules, next).length === 0 &&
    rules.every((rule) => rule.min === 0 || isFull(next, rule));
  // Required groups first, so the choice that adds the dish is the first thing in the sheet.
  const shown =
    editing === undefined
      ? [...rules].sort((a, b) => Number(b.min > 0) - Number(a.min > 0))
      : rules;
  // The price can only vary for a weight or an open price; a fixed one is exact.
  const varies = byWeight || openPrice;

  const choice = (chosen: Selection = selection): Choice => ({
    ...(byWeight ? { weightKg: weightValue ?? '' } : { qty: count }),
    ...(openPrice ? { unitPrice } : {}),
    options: optionsOf(rules, chosen),
    note: normalizeNote(note) === '' ? null : normalizeNote(note),
    allergy,
    seat,
  });

  return (
    <Sheet
      onClose={guardedClose}
      title={item.name}
      {...(openPrice
        ? {}
        : {
            subtitle: byWeight
              ? S.pos.item.perKilo(formatCentavos(item.price))
              : formatCentavos(item.price),
          })}
      footer={
        showsWeightQuestion(confirming, weightCheck !== null, held) ? (
          // TM-2102: "Corregir" takes the place of "Agregar", so a second tap by reflex lands on
          // the safe answer.
          <>
            <p className="pos-weight-check" role="alert">
              {weightCheck}
            </p>
            <button
              type="button"
              className="btn btn-outline btn-pos pos-weight-check-btn"
              onClick={() => {
                setConfirming(false);
                proceed();
              }}
            >
              {editing === undefined ? S.pos.item.weightCheckAdd : S.pos.item.weightCheckSave}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-pos pos-weight-check-btn"
              onClick={fixWeight}
            >
              {S.pos.item.weightCheckFix}
            </button>
          </>
        ) : (
          <>
            {editing !== undefined && (
              <button
                type="button"
                className="btn btn-outline btn-pos"
                onClick={() => {
                  onRemove(editing.rowKey);
                }}
              >
                <Icon name="trash" />
                {S.pos.item.remove}
              </button>
            )}
            <button
              type="submit"
              form={formId}
              className="btn btn-primary btn-pos pos-submit"
              aria-disabled={pending.length > 0}
            >
              {pending.length > 0 ? (
                S.pos.menu.choose(pending.map((rule) => rule.group.name))
              ) : needsOtherNote(allergy, note) ? (
                <span>{S.pos.allergy.writeOther}</span>
              ) : held ? (
                <span>{S.pos.item.noteFull}</span>
              ) : needsManager || needsDiscountPin ? (
                <span>{S.pos.item.askManager}</span>
              ) : (
                <>
                  <span>{editing === undefined ? S.pos.item.add : S.pos.item.save}</span>
                  {estimate !== null && (
                    <span>
                      {varies
                        ? S.pos.item.estimate(formatCentavos(estimate))
                        : formatCentavos(estimate)}
                    </span>
                  )}
                </>
              )}
            </button>
          </>
        )
      }
    >
      <form
        id={formId}
        className="pos-item-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {kept !== null && (
          // TM-2117: said before anything is changed, so a new price's PIN is no surprise.
          <p className="pos-field-hint" data-testid="item-discount-kept">
            {keptWords(kept, discountReasons)}
          </p>
        )}
        {tried && discountProblem !== null && (
          <p className="pos-field-error" role="alert">
            {discountProblem}
          </p>
        )}
        {/* #1544: what the dish has, when the restaurant wrote it (the card's "i" shows it always). */}
        {((item.description ?? '').trim() !== '' || hasAllergenData(item)) && (
          <DishInfo item={item} />
        )}
        {byWeight && (
          <WeightField
            id={`${formId}-weight`}
            inputRef={weightRef}
            value={weightText}
            error={tried ? weightProblem : null}
            onChange={(typed) => {
              setWeightText(typed);
              // Another weight is another thing to ask about, and another charge to allow: a PIN
              // pad already open closes, so the new weight goes through the question first.
              setConfirming(false);
              setAsking(false);
              setAskingDiscount(false);
            }}
          />
        )}
        {openPrice && (
          <div className="pos-group">
            <label className="pos-label" htmlFor={`${formId}-price`}>
              <span>{byWeight ? S.pos.item.priceKilo : S.pos.item.price}</span>
            </label>
            <input
              id={`${formId}-price`}
              ref={priceRef}
              className="pos-input pos-input-number"
              type="text"
              inputMode="decimal"
              value={priceText}
              placeholder={S.pos.item.pricePlaceholder}
              autoComplete="off"
              maxLength={12}
              aria-invalid={tried && priceProblem !== null}
              aria-describedby={tried && priceProblem !== null ? `${formId}-price-err` : undefined}
              onChange={(event) => {
                setPriceText(event.target.value);
                // Another price is another thing to allow.
                setAsking(false);
                setAskingDiscount(false);
                setConfirming(false);
              }}
            />
            {tried && priceProblem !== null && (
              <p className="pos-field-error" id={`${formId}-price-err`} role="alert">
                {priceProblem}
              </p>
            )}
            {needsManager && (
              <p className="pos-field-hint" role="status">
                {netBelow
                  ? S.pos.item.netNeedsManager(formatCentavos(item.min_price ?? 0))
                  : S.pos.item.priceNeedsManager(formatCentavos(item.min_price ?? 0))}
              </p>
            )}
            {needsManager && asking && (
              <PriceApproval
                authority={approvers}
                onApproved={(manager, keys) => {
                  // The pad zeroes its key when this returns; the order command needs its own.
                  onSubmit(
                    {
                      ...choice(),
                      priceApproval: {
                        staffId: manager.id,
                        keys: { proofKey: Uint8Array.from(keys.proofKey) },
                      },
                    },
                    target,
                  );
                  return Promise.resolve();
                }}
              />
            )}
          </div>
        )}
        {/* How many comes first (#1144): on a phone the groups, the note and the seats push it
            under the fold, and it is the one thing every dish asks. */}
        {!byWeight && (
          <div className="pos-stepper-row" role="group" aria-labelledby={`${formId}-qty`}>
            <span className="pos-label" id={`${formId}-qty`}>
              {S.pos.item.quantity}
            </span>
            <span className="pos-stepper">
              <button
                type="button"
                className="pos-step"
                aria-label={S.pos.item.less}
                disabled={count <= 1}
                onClick={() => {
                  setCount((before) => Math.max(1, before - 1));
                  setAskUnits(null);
                  setNote((before) => withoutCounted(before, quickNotes));
                }}
              >
                <Icon name="minus" />
              </button>
              <output className="pos-stepper-value" aria-live="polite">
                {count}
              </output>
              <button
                type="button"
                className="pos-step"
                aria-label={S.pos.item.more}
                onClick={() => {
                  setCount((before) => before + 1);
                  setAskUnits(null);
                  setNote((before) => withoutCounted(before, quickNotes));
                }}
              >
                <Icon name="plus" />
              </button>
            </span>
          </div>
        )}
        {shown.map((rule) => {
          const single = isSingleChoice(rule);
          const labelId = `${formId}-${rule.group.id}`;
          return (
            <div
              key={rule.group.id}
              className="pos-group"
              role={single ? 'radiogroup' : 'group'}
              aria-labelledby={labelId}
              aria-required={single ? true : undefined}
              ref={(element) => {
                if (element) groupRefs.current.set(rule.group.id, element);
                else groupRefs.current.delete(rule.group.id);
              }}
            >
              <div className="pos-label" id={labelId}>
                <span>{rule.group.name}</span>
                <em>{S.pos.item.rule(rule.min, rule.max)}</em>
              </div>
              <div className="pos-opts">
                {rule.options.map((option) => (
                  <OptionChoice
                    key={option.id}
                    rule={rule}
                    option={option}
                    selection={selection}
                    name={`${formId}-${rule.group.id}`}
                    showIncluded
                    onToggle={() => {
                      setSelection(toggle(selection, rule, option.id));
                    }}
                    // A tap or click adds the dish; the arrow keys only move through the
                    // options (`detail` is 0 for a key), then "Agregar" adds it.
                    onTap={(event) => {
                      if (event.detail === 0) return;
                      const next = toggle(selection, rule, option.id);
                      if (addsOnChoice(next)) onSubmit(choice(next), target);
                    }}
                    onLess={() => {
                      setSelection(less(selection, rule, option.id));
                    }}
                  />
                ))}
              </div>
            </div>
          );
        })}

        <div className="pos-group">
          <label className="pos-label" htmlFor={`${formId}-note`}>
            <span>{S.pos.item.note}</span>
            <em>{S.pos.item.optional}</em>
          </label>
          <AllergyRow
            item={item}
            allergy={allergy}
            noteId={`${formId}-note`}
            note={note}
            hints={target.allergyHints}
            onChange={(next) => {
              setAllergy(next);
            }}
            onTyped={(next, text) => {
              setAllergy(next);
              setNote(text);
            }}
          />
          <div className="pos-quick">
            {quickNotes.map((quick) => (
              <button
                key={quick}
                type="button"
                className="pos-chip"
                aria-pressed={quickPartOf(note, quick) !== undefined}
                onClick={() => {
                  const own = quickPartOf(note, quick);
                  // #1865: on more than one unit a chip first asks how many.
                  if (own === undefined && units > 1) {
                    setAskUnits(quick);
                    return;
                  }
                  setAskUnits(null);
                  setNote((before) => toggleNote(before, own ?? quick));
                }}
              >
                {quick}
              </button>
            ))}
          </div>
          {askUnits !== null && (
            <UnitRow
              units={units}
              onPick={(picked) => {
                setAskUnits(null);
                setNote((before) => toggleNote(before, unitNote(askUnits, picked, units)));
              }}
            />
          )}
          <NoteField
            id={`${formId}-note`}
            note={note}
            onNote={setNote}
            spill={spill}
            onSpill={setSpill}
            link={tableNote}
          />
        </div>

        <div className="pos-group">
          <div className="pos-label" id={`${formId}-seat`}>
            <span>{S.pos.item.seat}</span>
            <em>{S.pos.item.optional}</em>
          </div>
          <div className="pos-quick" role="group" aria-labelledby={`${formId}-seat`}>
            <button
              type="button"
              className="pos-chip"
              aria-pressed={seat === null}
              onClick={() => {
                setSeat(null);
              }}
            >
              {S.pos.item.noSeat}
            </button>
            {seatChoices({
              guests: target.seats?.guests ?? null,
              used: target.seats?.used ?? [],
              current: seat,
            }).map((n) => (
              <button
                key={n}
                type="button"
                className="pos-chip"
                aria-pressed={seat === n}
                aria-label={S.pos.item.seatSpoken(n)}
                onClick={() => {
                  setSeat(n);
                }}
              >
                {n}
              </button>
            ))}
            {(seat ?? 0) < MONEY_LIMITS.maxCount && (
              <button
                type="button"
                className="pos-chip"
                aria-label={S.pos.item.moreSeats}
                onClick={() => {
                  setSeat((before) =>
                    Math.min(
                      MONEY_LIMITS.maxCount,
                      Math.max(
                        before ?? 0,
                        ...seatChoices({
                          guests: target.seats?.guests ?? null,
                          used: target.seats?.used ?? [],
                          current: before,
                        }),
                      ) + 1,
                    ),
                  );
                }}
              >
                +
              </button>
            )}
          </div>
        </div>
        {showDiscountPad && (
          // TM-2117: one PIN keeps the discount on the new price; Cancelar leaves the dish as it was.
          <div ref={discountPad} data-testid="item-discount-pin">
            <PriceApproval
              authority={approvers}
              typePin={S.pos.item.discountTypePin}
              onApproved={(manager, keys) => {
                // The pad zeroes its key when this returns; the order command needs its own.
                onSubmit(
                  {
                    ...choice(),
                    discountApproval: {
                      staffId: manager.id,
                      keys: { proofKey: Uint8Array.from(keys.proofKey) },
                    },
                  },
                  target,
                );
                return Promise.resolve();
              }}
            />
          </div>
        )}
      </form>
    </Sheet>
  );
}
