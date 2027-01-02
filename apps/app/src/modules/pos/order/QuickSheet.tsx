import type { LineAllergy } from '@tamal/api-client';
import { useId, useRef, useState } from 'react';
import { stillMarking } from './allergy';
import { AllergyRow, needsOtherNote } from './AllergyRow';
import { formatCentavos, S } from '../../../strings';
import { Sheet } from '../floor/FloorSheet';
import type { Choice, ItemSheetTarget } from './ItemSheet';
import { wholeQty } from './lines';
import { extrasDelta, sameOptions, signedCentavos } from './changeExtrasSheet'; // #1831
import {
  countOf,
  type GroupRule,
  isFull,
  isSingleChoice,
  less,
  missing,
  optionsOf,
  type Selection,
  selectionOf,
  toggle,
} from './modifiers';
import { OptionChoice } from './OptionChoice';
import { normalizeNote, toggleNote } from './noteParts';
import { NoteField, spillId, type TableNoteLink, useCloseGuard } from './NoteField';
import { quickPartOf, unitNote, unitsOf } from './unitNote';
import { UnitRow } from './UnitRow';
import '../orderSheet.css';

/**
 * #1174: with mode "face" it is the compact sheet of a face tap on a dish with a required group:
 * only those groups, and the last required choice adds the dish.
 *
 * The short sheet behind a dish tile's "+ Extras" or "Nota" button (#1173, design 08 section
 * 5.2). The tap that chooses is the tap that adds: an extra, or a ready-made note, adds the dish
 * and closes the sheet. A dish with a required group shows it first and adds nothing until it is
 * chosen, so no path puts a line on the order without its required options. The slow path (a
 * typed note, or the keyboard) ends with the button at the bottom.
 */
export function QuickForm({
  target,
  quickNotes,
  tableNote = null,
  onSubmit,
  onClose,
}: {
  target: ItemSheetTarget;
  /** TM-2271: the table's note, where a note that is full goes on. */
  tableNote?: TableNoteLink | null;
  /** #1201: the location's quick notes, or the app's starter list. */
  quickNotes: readonly string[];
  onSubmit: (choice: Choice, target: ItemSheetTarget) => void;
  onClose: () => void;
}) {
  const formId = useId();
  const { item, rules, editing, mode } = target;
  const [selection, setSelection] = useState<Selection>(() =>
    editing === undefined ? {} : selectionOf(editing.line, rules),
  );
  const [note, setNote] = useState(editing?.line.note ?? '');
  const [spill, setSpill] = useState('');
  const [allergy, setAllergy] = useState<LineAllergy | null>(editing?.line.allergy ?? null);
  const groupRefs = useRef(new Map<string, HTMLDivElement>());

  const required = rules.filter((rule) => rule.min > 0);
  const optional = rules.filter((rule) => rule.min === 0);
  const shown: readonly GroupRule[] = mode === 'extras' ? [...required, ...optional] : required;
  const pending = missing(rules, selection);
  /** TM-2271: a note that went past 80 still waits to be moved: nothing adds until it is. */
  const held = tableNote !== null && spill.trim() !== '';
  const guardedClose = useCloseGuard(held, `${formId}-note`, onClose);

  /** Every required group is complete, and none that still takes more is left half done. */
  const complete = (sel: Selection) =>
    missing(rules, sel).length === 0 && required.every((rule) => isFull(sel, rule));
  /**
   * What this sheet is for has been chosen: an extra, or a note or an allergy (#1547; "Otra" only
   * with the note that says which). A line being changed has it.
   */
  // #1831: a sent dish whose extras change: what the bill does, and whether anything changed.
  const sent = target.sentChange === true && editing !== undefined ? editing.line : null;
  const delta = (sel: Selection) =>
    sent === null ? 0 : extrasDelta(sent, rules, optionsOf(rules, sel));
  const changed = (sel: Selection) =>
    sent !== null &&
    !sameOptions(optionsOf(rules, selectionOf(sent, rules)), optionsOf(rules, sel));
  const chosen = (sel: Selection, text: string, marked: LineAllergy | null = allergy) =>
    !needsOtherNote(marked, text) &&
    !held &&
    (sent === null || changed(sel)) &&
    (editing !== undefined ||
      mode === 'face' ||
      (mode === 'extras'
        ? optional.some((rule) => (sel[rule.group.id] ?? []).length > 0)
        : normalizeNote(text) !== '' || marked !== null));

  const choice = (sel: Selection, text: string, marked: LineAllergy | null = allergy): Choice => ({
    qty: editing === undefined ? 1 : (wholeQty(editing.line.qty) ?? 1),
    options: optionsOf(rules, sel),
    note: normalizeNote(text) === '' ? null : normalizeNote(text),
    allergy: marked,
    seat: editing === undefined ? (target.seats?.current ?? null) : (editing.line.seat ?? null),
  });

  /** #1865: a chip asks "¿A cuántos?" on a dish of more than one unit; this is the chip asked. */
  const [asking, setAsking] = useState<string | null>(null);
  const units = unitsOf(item.name, editing === undefined ? 1 : (wholeQty(editing.line.qty) ?? 1));

  /**
   * A quick note was added or taken off. The chip that is tapped is the one that adds, once the
   * required group is chosen; before that, or taking a chip off, it only marks the note. So it
   * does while the waiter marks an allergy (#1572): "Agregar" adds it whole.
   */
  const noteChanged = (next: string, adding: boolean) => {
    setNote(next);
    if (adding && !stillMarking(item, allergy) && complete(selection) && chosen(selection, next)) {
      onSubmit(choice(selection, next), target);
    }
  };

  const submit = () => {
    const [first] = pending;
    if (first !== undefined) {
      // Not a dead button: it takes the person to what is missing.
      const group = groupRefs.current.get(first.group.id);
      group?.scrollIntoView({ block: 'center' });
      group?.querySelector('input')?.focus();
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
    if (!chosen(selection, note)) return;
    onSubmit(choice(selection, note), target);
  };

  const label =
    pending.length > 0
      ? S.pos.menu.choose(pending.map((rule) => rule.group.name))
      : needsOtherNote(allergy, note)
        ? S.pos.allergy.writeOther
        : held
          ? S.pos.item.noteFull
          : sent !== null
            ? !changed(selection)
              ? S.pos.changeExtras.noChange
              : delta(selection) === 0
                ? S.pos.changeExtras.send
                : S.pos.changeExtras.sendWith(signedCentavos(delta(selection)))
            : !chosen(selection, note)
              ? mode === 'extras'
                ? S.pos.item.pickExtra
                : S.pos.item.writeNote
              : editing === undefined
                ? S.pos.item.add
                : S.pos.item.save;

  return (
    <Sheet
      onClose={guardedClose}
      title={sent !== null ? S.pos.changeExtras.buttonLine(sent.name) : item.name}
      subtitle={
        sent !== null
          ? S.pos.changeExtras.subtitle
          : mode === 'face'
            ? formatCentavos(item.price)
            : mode === 'extras'
              ? S.pos.item.extrasTitle
              : S.pos.item.note
      }
      footer={
        <button
          type="submit"
          form={formId}
          className="btn btn-primary btn-pos pos-submit"
          aria-disabled={pending.length > 0 || !chosen(selection, note)}
        >
          <span>{label}</span>
        </button>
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
              <div className="pos-opts is-chips">
                {rule.options.map((option) => (
                  <OptionChoice
                    key={option.id}
                    rule={rule}
                    option={option}
                    selection={selection}
                    name={`${formId}-${rule.group.id}`}
                    showIncluded={false}
                    onToggle={() => {
                      setSelection(toggle(selection, rule, option.id));
                    }}
                    // A tap or click may add the dish; the arrow keys only move through the
                    // options (`detail` is 0 for a key), then the button adds it.
                    onTap={(event) => {
                      if (event.detail === 0) return;
                      const next = toggle(selection, rule, option.id);
                      // Only a tap that adds an option adds the dish (#1905: a second Pastor
                      // too); taking one off, or a required choice on a line being changed,
                      // only marks the sheet.
                      const adding =
                        countOf(next, rule, option.id) > countOf(selection, rule, option.id);
                      const counts = editing === undefined || rule.min === 0;
                      // #1547, #1572: a waiter marking a dish's allergens (two or more to
                      // choose from, or "Otra") adds it with "Agregar", never half marked by
                      // an option's tap.
                      if (
                        adding &&
                        counts &&
                        // #1831: a change of a sent dish goes only with its button.
                        sent === null &&
                        !stillMarking(item, allergy) &&
                        complete(next) &&
                        chosen(next, note)
                      ) {
                        onSubmit(choice(next, note), target);
                      }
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

        {mode === 'extras' && optional.length > 0 && sent === null && (
          <p className="pos-extras-hint">{S.pos.item.extrasHint}</p>
        )}

        {mode === 'note' && (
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
              // #1775: a typed allergy marks "Otra" with its word: "Agregar" adds it (#1572).
              onTyped={(next, text) => {
                setAllergy(next);
                setNote(text);
              }}
              onChange={(next, added) => {
                setAllergy(next);
                // #1547: like a quick note, the allergen tapped on adds the dish, once the required
                // group is chosen, when it is the dish's only one. With two or more the waiter
                // marks each the guest has, then "Agregar": a first tap never sends half the
                // allergy. Taking one off, "Otra" or a line being changed only mark it.
                if (
                  added !== null &&
                  !stillMarking(item, next) &&
                  editing === undefined &&
                  complete(selection) &&
                  chosen(selection, note, next)
                ) {
                  onSubmit(choice(selection, note, next), target);
                }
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
                    // #1865: on a dish of more than one unit a chip first asks how many.
                    if (own === undefined && units > 1) {
                      setAsking(quick);
                      return;
                    }
                    setAsking(null);
                    noteChanged(toggleNote(note, own ?? quick), own === undefined);
                  }}
                >
                  {quick}
                </button>
              ))}
            </div>
            {asking !== null && (
              <UnitRow
                units={units}
                onPick={(count) => {
                  setAsking(null);
                  noteChanged(toggleNote(note, unitNote(asking, count, units)), true);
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
        )}
      </form>
    </Sheet>
  );
}
