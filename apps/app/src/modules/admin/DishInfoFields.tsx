import { useId } from 'react';
import type { Allergen } from '@tamal/api-client';
import { S } from '../../strings';
import { ALLERGENS, inOrder, MAX_DESCRIPTION } from './menuForm';

interface Props {
  description: string;
  allergens: readonly Allergen[];
  /** The description is over `MAX_DESCRIPTION` characters. */
  invalid: boolean;
  onChange: (change: { description?: string; allergens?: Allergen[] }) => void;
}

/**
 * #1544: what the dish has ("Qué lleva") and the allergens it contains, as the waiters read them
 * on the POS when a guest asks. None ticked: the POS says the restaurant has not said, never
 * "free of".
 */
export function DishInfoFields({ description, allergens, invalid, onChange }: Props) {
  const id = useId();
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-description`}>{S.menu.description}</label>
        <textarea
          id={`${id}-description`}
          className="menu-description"
          rows={2}
          maxLength={MAX_DESCRIPTION + 40}
          value={description}
          aria-invalid={invalid}
          aria-describedby={`${id}-description-hint`}
          onChange={(e) => {
            onChange({ description: e.target.value });
          }}
        />
        <span id={`${id}-description-hint`} className={invalid ? 'field-error' : 'hint'}>
          {invalid ? S.menu.descriptionError : S.menu.descriptionHint}
        </span>
      </div>
      <fieldset className="field menu-groups" aria-describedby={`${id}-allergens-hint`}>
        <legend>{S.menu.allergensLegend}</legend>
        <ul className="menu-group-pick menu-allergen-pick">
          {ALLERGENS.map((a) => (
            <li key={a}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={allergens.includes(a)}
                  onChange={(e) => {
                    onChange({
                      allergens: e.target.checked
                        ? inOrder([...allergens, a])
                        : allergens.filter((x) => x !== a),
                    });
                  }}
                />
                <span>{S.pos.dishInfo.allergen[a]}</span>
              </label>
            </li>
          ))}
        </ul>
        <span id={`${id}-allergens-hint`} className="hint">
          {S.menu.allergensHint}
        </span>
      </fieldset>
    </>
  );
}
