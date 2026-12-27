import type { Allergen, Order } from '@tamal/api-client';
import { tableAllergyOf } from '@tamal/tickets';
import { useEffect, useId, useRef, useState } from 'react';
import { ALLERGENS } from '../../../local/allergyDocs';
import { useOrderCommands } from '../../../local/orderStore';
import { S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { Sheet } from '../floor/FloorSheet';
import { COMMON_ALLERGENS, dishAllergy } from './allergy';
import { NOTE_MAX } from './noteParts';
import '../orderSheet.css';
import './tableAllergy.css';

const T = S.pos.tableAllergy;

/** The table's allergy in words ("Cacahuate, Fresa"), or null when none is marked. */
export function tableAllergyText(order: Pick<Order, 'events'> | null): string | null {
  const table = order === null ? null : tableAllergyOf(order);
  return table === null ? null : (dishAllergy({}, table)?.text ?? null);
}

/**
 * #1775 (proposed, recommended default, waiter loop r39): "Alergia" in the order's header. It
 * opens a sheet with the common allergens, the rest of the list and "Otra" with a field; "Marcar
 * alergia" adds one `table_allergy` mark, and every dish of the table (sent or not) shows it on
 * Cocina and the kitchen paper. Marked, the header button reads "Alergia: Cacahuate" in red and
 * opens the same sheet to add more; nothing takes a mark off (the safe side).
 */
// TODO: #1781 show the waiter that the kitchen checked the table's allergy.
export function TableAllergyButton({
  order,
  pending = false,
}: {
  order: Order;
  pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const text = tableAllergyText(order);
  return (
    <>
      <button
        type="button"
        className={`pos-table-allergy${text === null ? '' : ' is-marked'}`}
        data-testid="table-allergy"
        disabled={pending}
        aria-label={text === null ? T.title : T.banner(text)}
        title={text === null ? T.title : T.banner(text)}
        onClick={() => {
          setOpen(true);
        }}
      >
        <Icon name="alert" />
        <span>{text === null ? T.open : T.marked(text)}</span>
      </button>
      {open && (
        <TableAllergySheet
          order={order}
          already={text}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

/** The chips of the sheet: the common allergens first, then the rest of the list. */
const CHOICES: readonly Allergen[] = [
  ...COMMON_ALLERGENS,
  ...ALLERGENS.filter((a) => !COMMON_ALLERGENS.includes(a)),
];

function TableAllergySheet({
  order,
  already,
  onClose,
}: {
  order: Order;
  already: string | null;
  onClose: () => void;
}) {
  const commands = useOrderCommands();
  const formId = useId();
  const [chosen, setChosen] = useState<readonly Allergen[]>([]);
  const [other, setOther] = useState(false);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (other) field.current?.focus();
  }, [other]);
  const words = other ? typed.trim() : '';
  const ready = chosen.length > 0 || words !== '';
  const save = async () => {
    if (!ready || saving || commands === null) return;
    setSaving(true);
    setError(null);
    try {
      await commands.markTableAllergy(order.id, {
        allergens: chosen,
        other: words === '' ? null : words,
      });
      onClose();
    } catch {
      setError(T.failed);
      setSaving(false);
    }
  };
  return (
    <Sheet
      onClose={onClose}
      title={T.title}
      subtitle={T.sub}
      footer={
        <button
          type="submit"
          form={formId}
          className="btn btn-primary btn-pos pos-submit"
          aria-disabled={!ready || saving}
        >
          <span>{ready ? T.save : T.pickOne}</span>
        </button>
      }
    >
      <form
        id={formId}
        className="pos-item-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {already !== null && (
          <p className="pos-table-allergy-already" data-testid="table-allergy-already">
            {T.already(already)}
          </p>
        )}
        <div className="pos-allergy" role="group" aria-label={T.title}>
          <div className="pos-allergy-chips">
            {CHOICES.map((allergen) => {
              const on = chosen.includes(allergen);
              const name = S.pos.dishInfo.allergen[allergen];
              return (
                <button
                  key={allergen}
                  type="button"
                  className="pos-chip is-allergy"
                  aria-pressed={on}
                  onClick={() => {
                    setChosen(on ? chosen.filter((a) => a !== allergen) : [...chosen, allergen]);
                  }}
                >
                  {name}
                </button>
              );
            })}
            <button
              type="button"
              className="pos-chip is-allergy"
              aria-pressed={other}
              onClick={() => {
                setOther(!other);
              }}
            >
              {T.other}
            </button>
          </div>
        </div>
        {other && (
          <div className="pos-group">
            <label className="pos-label" htmlFor={`${formId}-other`}>
              {T.otherLabel}
            </label>
            <input
              id={`${formId}-other`}
              ref={field}
              className="pos-input"
              type="text"
              value={typed}
              maxLength={NOTE_MAX}
              placeholder={T.otherPlaceholder}
              autoComplete="off"
              enterKeyHint="done"
              onChange={(event) => {
                setTyped(event.target.value);
              }}
            />
          </div>
        )}
        <p className="pos-table-allergy-keep">{T.keep}</p>
        {error !== null && (
          <p className="pos-table-allergy-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Sheet>
  );
}
