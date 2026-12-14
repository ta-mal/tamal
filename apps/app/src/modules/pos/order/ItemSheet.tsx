import type { MenuItem, OrderLine } from '@tamal/api-client';
import { useId, useRef, useState } from 'react';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../floor/FloorSheet';
import { wholeQty } from './lines';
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
import '../orderSheet.css';

const NOTE_MAX = 80;

/** What the sheet is open for: a dish to add, or a row of the ticket to change. */
export interface ItemSheetTarget {
  item: MenuItem;
  rules: readonly GroupRule[];
  /** The row being changed, with its line as it is now. Left out: a new line. */
  editing?: { rowKey: string; line: OrderLine };
}

/** What the person chose: what `addDish` and `replaceDish` take, apart from the dish. */
export interface Choice {
  qty: number;
  options: { optionId: string }[];
  note: string | null;
}

interface ItemSheetProps {
  /** Null while the sheet is closed. */
  target: ItemSheetTarget | null;
  onSubmit: (choice: Choice, target: ItemSheetTarget) => void;
  onRemove: (rowKey: string) => void;
  onClose: () => void;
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
 * The sheet of a dish: its option groups (each with its rule in words), a note for the kitchen
 * and how many. The button at the bottom says what is still missing, or what it adds. The
 * amount on it is a preview of the menu price; the ticket's amounts are the order's.
 */
export function ItemSheet({ target, onSubmit, onRemove, onClose }: ItemSheetProps) {
  if (target === null) return null;
  return (
    // Every dish starts with nothing chosen: a new form for each.
    <ItemForm
      key={target.editing?.rowKey ?? target.item.id}
      target={target}
      onSubmit={onSubmit}
      onRemove={onRemove}
      onClose={onClose}
    />
  );
}

function ItemForm({
  target,
  onSubmit,
  onRemove,
  onClose,
}: ItemSheetProps & { target: ItemSheetTarget }) {
  const formId = useId();
  const { item, rules, editing } = target;
  const [selection, setSelection] = useState<Selection>(() =>
    editing === undefined ? {} : selectionOf(editing.line, rules),
  );
  const [note, setNote] = useState(editing?.line.note ?? '');
  // TODO: #720 a seat chooser: the edit sheet drops the line's seat.
  // What is sold by weight keeps the quantity it came with: this sheet counts whole things.
  const [count, setCount] = useState(() =>
    editing === undefined ? 1 : (wholeQty(editing.line.qty) ?? 1),
  );
  const groupRefs = useRef(new Map<string, HTMLDivElement>());

  const pending = missing(rules, selection);
  const unit =
    item.price + takenOptions(rules, selection).reduce((sum, o) => sum + (o.price_delta ?? 0), 0);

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
        qty: count,
        options: optionsOf(rules, selection),
        note: note.trim() === '' ? null : note.trim(),
      },
      target,
    );
  };

  return (
    <Sheet
      onClose={onClose}
      title={item.name}
      subtitle={formatCentavos(item.price)}
      footer={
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
            ) : (
              <>
                <span>{editing === undefined ? S.pos.item.add : S.pos.item.save}</span>
                <span>{S.pos.item.estimate(formatCentavos(unit * count))}</span>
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
                <em>{S.pos.item.rule(rule.min, rule.max)}</em>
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
                        <small>
                          {delta === 0
                            ? S.pos.item.included
                            : delta > 0
                              ? S.pos.item.extra(formatCentavos(delta))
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
            <span>{S.pos.item.note}</span>
            <em>{S.pos.item.optional}</em>
          </label>
          <div className="pos-quick">
            {S.pos.item.quickNotes.map((quick) => (
              <button
                key={quick}
                type="button"
                className="pos-chip"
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
            className="pos-input"
            type="text"
            value={note}
            maxLength={NOTE_MAX}
            placeholder={S.pos.item.notePlaceholder}
            autoComplete="off"
            enterKeyHint="done"
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </div>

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
              }}
            >
              <Icon name="plus" />
            </button>
          </span>
        </div>
      </form>
    </Sheet>
  );
}
