import type { Allergen, LineAllergy, MenuItem } from '@tamal/api-client';
import { S } from '../../../strings';
import { allergyChoices, toggleAllergen, toggleOther } from './allergy';
import { normalizeNote, partsOf, toggleNote } from './noteParts';

/** "Otra" is marked and the note does not say which yet: the dish cannot be added. */
export const needsOtherNote = (allergy: LineAllergy | null, note: string): boolean =>
  allergy?.other === true && normalizeNote(note) === '';

/**
 * #1775: what the waiter already typed on this table, and the table's own allergy in words,
 * for the note sheet (`typedAllergies`, `dishAllergy`).
 */
export interface AllergyHints {
  typed: readonly string[];
  atTable: string | null;
}

/** A typed allergy is on the note (any case): its chip reads pressed. */
const onNote = (note: string, name: string): boolean =>
  partsOf(note).some((part) => part.toLowerCase() === name.toLowerCase());

/**
 * #1775: a chip of a typed allergy puts it on the note with "Otra" (the note says which, #1547),
 * or takes it off again; "Otra" goes off with the last word of the note.
 */
export function toggleTyped(
  allergy: LineAllergy | null,
  note: string,
  name: string,
): { allergy: LineAllergy | null; note: string } {
  if (onNote(note, name)) {
    const kept = partsOf(note).filter((part) => part.toLowerCase() !== name.toLowerCase());
    const next = kept.join(', ');
    const empty = next.trim() === '' && allergy?.other === true;
    return { allergy: empty ? toggleOther(allergy) : allergy, note: next };
  }
  return {
    allergy: allergy?.other === true ? allergy : toggleOther(allergy),
    note: toggleNote(note, name),
  };
}

/**
 * #1547 (proposed, recommended default, design addition ERMO to confirm): the note sheet's red
 * "Alergia" row: one chip per allergen the restaurant marked on the dish, then "Otra". Each chip
 * toggles; `added` says whether the tap put the allergen on (the quick sheet then adds the dish,
 * as a quick note does). "Otra" asks for the note, so it never adds by itself.
 * #1775 (proposed, recommended default, waiter loop r39): then the common allergens the dish does
 * not list, then what was typed as "Otra" on this table (one tap puts it back on the note), and
 * the table's own allergy as a line above the chips.
 */
export function AllergyRow({
  item,
  allergy,
  noteId,
  note,
  hints,
  onChange,
  onTyped,
}: {
  item: MenuItem;
  allergy: LineAllergy | null;
  /** The note field "Otra" sends the waiter to. */
  noteId: string;
  /** The note as it is in the sheet: a typed allergy's chip reads it. */
  note: string;
  hints?: AllergyHints | undefined;
  onChange: (next: LineAllergy | null, added: Allergen | null) => void;
  /** A typed allergy's chip changed both the allergy ("Otra") and the note. */
  onTyped: (next: LineAllergy | null, note: string) => void;
}) {
  const choices = allergyChoices(item);
  const labelId = `${noteId}-allergy`;
  const typed = hints?.typed ?? [];
  return (
    <div className="pos-allergy" role="group" aria-labelledby={labelId}>
      <span className="pos-allergy-label" id={labelId}>
        {S.pos.allergy.label}
      </span>
      {hints?.atTable != null && (
        <p className="pos-allergy-table" data-testid="allergy-at-table">
          {S.pos.allergy.atTable(hints.atTable)}
        </p>
      )}
      <div className="pos-allergy-chips">
        {choices.map((allergen) => {
          const on = (allergy?.allergens ?? []).includes(allergen);
          const name = S.pos.dishInfo.allergen[allergen];
          return (
            <button
              key={allergen}
              type="button"
              className="pos-chip is-allergy"
              aria-pressed={on}
              aria-label={S.pos.allergy.chip(name)}
              onClick={() => {
                onChange(toggleAllergen(allergy, allergen), on ? null : allergen);
              }}
            >
              {name}
            </button>
          );
        })}
        {typed.map((name) => {
          const on = allergy?.other === true && onNote(note, name);
          return (
            <button
              key={`typed:${name}`}
              type="button"
              className="pos-chip is-allergy is-typed"
              aria-pressed={on}
              aria-label={S.pos.allergy.typedChip(name)}
              onClick={() => {
                const next = toggleTyped(allergy, note, name);
                onTyped(next.allergy, next.note);
              }}
            >
              {name}
            </button>
          );
        })}
        <button
          type="button"
          className="pos-chip is-allergy"
          aria-pressed={allergy?.other === true}
          aria-label={S.pos.allergy.chip(S.pos.allergy.other)}
          onClick={() => {
            onChange(toggleOther(allergy), null);
            document.getElementById(noteId)?.focus();
          }}
        >
          {S.pos.allergy.other}
        </button>
      </div>
      {allergy?.other === true && <p className="pos-allergy-hint">{S.pos.allergy.otherHint}</p>}
    </div>
  );
}
