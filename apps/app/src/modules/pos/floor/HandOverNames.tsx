import { S } from '../../../strings';
import { Sheet } from './FloorSheet';
import '../floorActions.css';

interface Person {
  id: string;
  name: string;
}

interface Props {
  title: string;
  subtitle: string;
  /** #1806: whose the tips are, said before the tap (`S.pos.floor.actions.tipRule`). */
  tipRule: string;
  /** The list's accessible name. */
  label: string;
  people: readonly Person[];
  disabled: boolean;
  error: string | null;
  /** Said when nobody is on the list. */
  empty?: string;
  onPick: (person: Person) => void;
  /** "Volver" to the sheet this one came from, when there is one. */
  onBack?: () => void;
  onClose: () => void;
}

/**
 * A hand-over's names (design 08 section 5.7): the people on shift as large name buttons; the tap
 * on one hands the table, or all of a waiter's tables, over (Deshacer undoes it). #1806
 * (proposed, recommended default "propina-quien-cobra"): above the names, one line says that the
 * tips already paid stay with who held the tables and the ones paid from now on go to who is
 * tapped.
 */
export function HandOverNames({
  title,
  subtitle,
  tipRule,
  label,
  people,
  disabled,
  error,
  empty,
  onPick,
  onBack,
  onClose,
}: Props) {
  return (
    <Sheet onClose={onClose} title={title} subtitle={subtitle}>
      <p className="pos-tip-rule" data-testid="tip-rule">
        {tipRule}
      </p>
      <ul className="pos-actions-list" aria-label={label}>
        {people.map((person) => (
          <li key={person.id}>
            <button
              type="button"
              className="pos-action is-name"
              data-staff-id={person.id}
              disabled={disabled}
              onClick={() => {
                onPick(person);
              }}
            >
              {person.name}
            </button>
          </li>
        ))}
      </ul>
      {people.length === 0 && empty !== undefined && <p className="mine-note">{empty}</p>}
      {error !== null && (
        <p className="pos-ticket-error" role="alert">
          <span>{error}</span>
        </p>
      )}
      {onBack !== undefined && (
        <button type="button" className="btn btn-outline btn-pos btn-block" onClick={onBack}>
          {S.pos.floor.actions.back}
        </button>
      )}
    </Sheet>
  );
}
