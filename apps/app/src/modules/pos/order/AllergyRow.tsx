import type { Allergen, LineAllergy, MenuItem } from '@tamal/api-client';
import { S } from '../../../strings';
import { allergyChoices, toggleAllergen, toggleOther } from './allergy';
import { normalizeNote } from './noteParts';

/** "Otra" is marked and the note does not say which yet: the dish cannot be added. */
export const needsOtherNote = (allergy: LineAllergy | null, note: string): boolean =>
  allergy?.other === true && normalizeNote(note) === '';

/**
 * #1547 (proposed, recommended default, design addition ERMO to confirm): the note sheet's red
 * "Alergia" row: one chip per allergen the restaurant marked on the dish, then "Otra". Each chip
 * toggles; `added` says whether the tap put the allergen on (the quick sheet then adds the dish,
 * as a quick note does). "Otra" asks for the note, so it never adds by itself.
 */
export function AllergyRow({
  item,
  allergy,
  noteId,
  onChange,
}: {
  item: MenuItem;
  allergy: LineAllergy | null;
  /** The note field "Otra" sends the waiter to. */
  noteId: string;
  onChange: (next: LineAllergy | null, added: Allergen | null) => void;
}) {
  const choices = allergyChoices(item);
  const labelId = `${noteId}-allergy`;
  return (
    <div className="pos-allergy" role="group" aria-labelledby={labelId}>
      <span className="pos-allergy-label" id={labelId}>
        {S.pos.allergy.label}
      </span>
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
