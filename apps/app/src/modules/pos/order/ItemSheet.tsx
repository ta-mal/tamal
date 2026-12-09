import { centavos, type DecimalString, type MenuItem, type OrderLine } from '@tamal/api-client';
import { lineGross } from '@tamal/money';
import { useId, useRef, useState } from 'react';
import { es, formatCentavos } from '../../../strings';
import { Button } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../../../ui/Sheet';
import { NOTE_MAX } from '../config';
import { qtyOf, wholeQty } from './lines';
import {
  type GroupRule,
  isFull,
  isSingleChoice,
  isTaken,
  missing,
  optionsOf,
  type Selection,
  selectionOf,
  takenOptions,
  toggle,
} from './modifiers';
import type { LineDraft } from './useOrderActions';

/** What the sheet is open for: a dish to add, or a line of the order to change. */
export interface ItemSheetTarget {
  item: MenuItem;
  rules: readonly GroupRule[];
  /** The station that makes it: "Nota para cocina". */
  station: string | null;
  /** The row being changed, with its line as it is now. Left out: a new line. */
  editing?: { rowKey: string; line: OrderLine };
}

interface ItemSheetProps {
  /** Null while the sheet is closed. */
  target: ItemSheetTarget | null;
  /** How many seats to offer. 0: the seat is not asked. */
  seats: number;
  onSubmit: (draft: LineDraft, target: ItemSheetTarget) => void;
  onRemove: (rowKey: string) => void;
  onClose: () => void;
}

/** What `qty` of the dish with these options costs, by the money rules, to show on the button. */
function priceOf(target: ItemSheetTarget, selection: Selection, qty: DecimalString) {
  const { item, rules } = target;
  const zero = centavos(0);
  return lineGross({
    id: '',
    menu_item_id: item.id,
    name: item.name,
    qty,
    unit_price: item.price,
    tax_rate: item.tax_rate,
    modifiers: takenOptions(rules, selection).map((option) => ({
      group_id: '',
      option_id: option.id,
      name: option.name,
      price_delta: option.price_delta ?? zero,
      qty: 1,
    })),
    check_id: '',
    created_at: '',
    created_by: '',
    device_id: '',
    amounts: { gross: zero, discount: zero, net: zero, tax: zero },
  });
}

/** The parts of a note, as the ready-made notes add and remove them: "Sin cebolla, Bien dorado". */
const partsOf = (note: string) =>
  note
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

function toggleNote(note: string, quick: string): string {
  const parts = partsOf(note);
  const next = parts.includes(quick) ? parts.filter((part) => part !== quick) : [...parts, quick];
  return next.join(', ').slice(0, NOTE_MAX);
}

/**
 * The sheet of a dish: its option groups (the required ones first asked, each with its rule
 * in words), a note for the station, the seat, and how many. The button at the bottom says
 * what it will cost, or what is still missing.
 */
export function ItemSheet({ target, seats, onSubmit, onRemove, onClose }: ItemSheetProps) {
  if (target === null) return null;
  return (
    // Every dish starts with nothing chosen: a new form for each.
    <ItemForm
      key={target.editing?.rowKey ?? target.item.id}
      target={target}
      seats={seats}
      onSubmit={onSubmit}
      onRemove={onRemove}
      onClose={onClose}
    />
  );
}

function ItemForm({
  target,
  seats,
  onSubmit,
  onRemove,
  onClose,
}: ItemSheetProps & { target: ItemSheetTarget }) {
  const formId = useId();
  const { item, rules, station, editing } = target;
  const [selection, setSelection] = useState<Selection>(() =>
    editing === undefined ? {} : selectionOf(editing.line, rules),
  );
  const [note, setNote] = useState(editing?.line.note ?? '');
  const [seat, setSeat] = useState<number | null>(editing?.line.seat ?? null);
  // What is sold by weight keeps the quantity it came with: this sheet counts whole things.
  const weighed = editing !== undefined && wholeQty(editing.line.qty) === null;
  const [count, setCount] = useState(() =>
    editing === undefined ? 1 : (wholeQty(editing.line.qty) ?? 1),
  );
  const groupRefs = useRef(new Map<string, HTMLDivElement>());

  const qty = weighed ? editing.line.qty : qtyOf(count);
  const pending = missing(rules, selection);
  const seatChoices = Array.from({ length: Math.max(seats, seat ?? 0) }, (_, index) => index + 1);

  const submit = () => {
    const [first] = pending;
    if (first !== undefined) {
      // Not a dead button: it takes the person to what is missing.
      const group = groupRefs.current.get(first.group.id);
      group?.scrollIntoView({ block: 'center' });
      group?.querySelector('input')?.focus();
      return;
    }
    onSubmit(
      {
        menuItemId: item.id,
        options: optionsOf(rules, selection),
        note: note.trim() === '' ? null : note.trim(),
        seat,
        qty,
      },
      target,
    );
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={item.name}
      subtitle={es.pos.item.subtitle(formatCentavos(item.price), station)}
      footer={
        <>
          {editing !== undefined && (
            <span className="pos-sheet-remove">
              <Button
                icon="trash"
                onClick={() => {
                  onRemove(editing.rowKey);
                }}
              >
                {es.pos.item.remove}
              </Button>
            </span>
          )}
          <button
            type="submit"
            form={formId}
            className="btn btn-primary btn-lg pos-sheet-submit"
            aria-disabled={pending.length > 0}
          >
            {pending.length > 0 ? (
              es.pos.menu.choose(pending.map((rule) => rule.group.name))
            ) : (
              <>
                <span>{editing === undefined ? es.pos.item.add : es.pos.item.save}</span>
                <span className="num">{formatCentavos(priceOf(target, selection, qty))}</span>
              </>
            )}
          </button>
        </>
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
        {rules.map((rule) => {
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
                <em>{es.pos.item.rule(rule.min, rule.max)}</em>
              </div>
              <div className="pos-opts">
                {rule.options.map((option) => {
                  const taken = isTaken(selection, rule, option.id);
                  const delta = option.price_delta ?? 0;
                  return (
                    <label key={option.id} className="pos-opt">
                      <input
                        type={single ? 'radio' : 'checkbox'}
                        name={`${formId}-${rule.group.id}`}
                        checked={taken}
                        // A full group of several: the rest wait until one is taken off.
                        disabled={!taken && rule.max > 1 && isFull(selection, rule)}
                        onChange={() => {
                          setSelection((before) => toggle(before, rule, option.id));
                        }}
                      />
                      <span className={single ? 'pos-opt-mark' : 'pos-opt-mark is-box'}>
                        <Icon name="check" />
                      </span>
                      <span className="pos-opt-text">
                        {option.name}
                        <small className="num">
                          {delta === 0
                            ? es.pos.item.included
                            : delta > 0
                              ? es.pos.item.extra(formatCentavos(delta))
                              : formatCentavos(delta)}
                        </small>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}

        <div className="pos-group">
          <label className="pos-label" htmlFor={`${formId}-note`}>
            <span>{es.pos.item.noteFor(station)}</span>
            <em>{es.pos.item.optional}</em>
          </label>
          <div className="chips chips-wrap">
            {es.pos.item.quickNotes.map((quick) => (
              <button
                key={quick}
                type="button"
                className="chip"
                aria-pressed={partsOf(note).includes(quick)}
                onClick={() => {
                  setNote((before) => toggleNote(before, quick));
                }}
              >
                {quick}
              </button>
            ))}
          </div>
          <input
            id={`${formId}-note`}
            className="form-input"
            type="text"
            value={note}
            maxLength={NOTE_MAX}
            placeholder={es.pos.item.notePlaceholder}
            autoComplete="off"
            enterKeyHint="done"
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </div>

        {seatChoices.length > 0 && (
          <div className="pos-group" role="group" aria-labelledby={`${formId}-seat`}>
            <div className="pos-label" id={`${formId}-seat`}>
              <span>{es.pos.item.seat}</span>
              <em>{es.pos.item.optional}</em>
            </div>
            <div className="chips chips-wrap">
              <button
                type="button"
                className="chip"
                aria-pressed={seat === null}
                onClick={() => {
                  setSeat(null);
                }}
              >
                {es.pos.item.seatNone}
              </button>
              {seatChoices.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className="chip pos-seat num"
                  aria-pressed={seat === choice}
                  aria-label={es.pos.item.seatSpoken(choice)}
                  onClick={() => {
                    setSeat(choice);
                  }}
                >
                  {es.pos.item.seatN(choice)}
                </button>
              ))}
            </div>
          </div>
        )}

        {!weighed && (
          <div className="pos-stepper-row" role="group" aria-labelledby={`${formId}-qty`}>
            <span className="pos-label" id={`${formId}-qty`}>
              {es.pos.item.quantity}
            </span>
            <span className="pos-stepper">
              <button
                type="button"
                className="pos-step"
                aria-label={es.pos.item.less}
                disabled={count <= 1}
                onClick={() => {
                  setCount((before) => Math.max(1, before - 1));
                }}
              >
                <Icon name="minus" />
              </button>
              <output className="num" aria-live="polite">
                {count}
              </output>
              <button
                type="button"
                className="pos-step"
                aria-label={es.pos.item.more}
                onClick={() => {
                  setCount((before) => before + 1);
                }}
              >
                <Icon name="plus" />
              </button>
            </span>
          </div>
        )}
      </form>
    </Sheet>
  );
}
