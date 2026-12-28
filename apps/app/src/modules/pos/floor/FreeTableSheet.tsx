import { useMemo, useState } from 'react';
import type { FloorTable } from '../../../local/queries';
import { S } from '../../../strings';
import { Sheet } from './FloorSheet';
import { holdTimes, tableMark } from './tableMarkView';
import '../floorActions.css';
import '../floorMarks.css';

const M = S.pos.floor.tableMark;

/** The longest name a hold takes (contract section 5.15). */
export const NAME_MAX = 24;

interface Props {
  floorTable: FloorTable;
  /** The person holds `pos.sell`: they may hold a table and take a hold off. */
  canHold: boolean;
  /** The person holds `pos.void`: they may take a table out of service and back. */
  canService: boolean;
  /** The location's time zone, for the hours offered. */
  timeZone: string;
  nowMs: number;
  /** A time chip was tapped: hold it at once (the hour, or none; the name, or none). */
  onHold: (heldFor: string | null, name: string | null) => void;
  onClearHold: () => void;
  /** true: Fuera de servicio. false: Volver a servicio. */
  onService: (out: boolean) => void;
  onClose: () => void;
}

/**
 * #1923 (proposed, "apartar-mesa", design 08 sections 3 and 5.1): what can be done with a free
 * table from its "⋯" or a long press, in the same list style as a taken table's actions. "Apartar"
 * turns the sheet into an optional name and the hours: the tap on an hour does it (no confirm
 * button), so holding a table is three taps. Rows a person may not use are not shown.
 */
export function FreeTableSheet({
  floorTable,
  canHold,
  canService,
  timeZone,
  nowMs,
  onHold,
  onClearHold,
  onService,
  onClose,
}: Props) {
  const { table } = floorTable;
  const [view, setView] = useState<'menu' | 'hold'>('menu');
  const [name, setName] = useState('');
  // The hours are read when the sheet opens, not on every key typed in the name.
  const [openedAt] = useState(nowMs);
  const times = useMemo(() => holdTimes(openedAt, timeZone), [openedAt, timeZone]);
  const held = table.hold?.held === true;
  const out = table.service?.out_of_service === true;

  if (view === 'hold') {
    const give = (heldFor: string | null) => {
      onHold(heldFor, name.trim() === '' ? null : name);
    };
    return (
      <Sheet onClose={onClose} title={M.title(table.label)} subtitle={M.holdSubtitle}>
        <label className="pos-hold-name">
          <span>{M.nameLabel}</span>
          <input
            type="text"
            data-testid="hold-name"
            maxLength={NAME_MAX}
            placeholder={M.namePlaceholder}
            autoComplete="off"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <div className="pos-hold-times" role="group" aria-label={M.hold}>
          {times.map((time) => (
            <button
              key={time}
              type="button"
              className="pos-chip"
              data-testid="hold-time"
              onClick={() => {
                give(time);
              }}
            >
              {time}
            </button>
          ))}
          <button
            type="button"
            className="pos-chip"
            data-testid="hold-no-time"
            onClick={() => {
              give(null);
            }}
          >
            {M.noTime}
          </button>
        </div>
        <button
          type="button"
          className="btn btn-outline btn-pos btn-block"
          onClick={() => {
            setView('menu');
          }}
        >
          {M.backToMenu}
        </button>
      </Sheet>
    );
  }

  return (
    <Sheet onClose={onClose} title={M.title(table.label)} subtitle={M.subtitle}>
      <ul className="pos-actions-list">
        {canHold && !held && tableMark(table) !== 'out' && (
          <li>
            <button
              type="button"
              className="pos-action"
              data-action="hold"
              onClick={() => {
                setView('hold');
              }}
            >
              <span>{M.hold}</span>
            </button>
          </li>
        )}
        {canHold && held && (
          <li>
            <button
              type="button"
              className="pos-action"
              data-action="clear-hold"
              onClick={onClearHold}
            >
              <span>{M.clear}</span>
            </button>
          </li>
        )}
        {canService && (
          <li>
            <button
              type="button"
              className="pos-action"
              data-action="service"
              onClick={() => {
                onService(!out);
              }}
            >
              <span>{out ? M.back : M.out}</span>
            </button>
          </li>
        )}
      </ul>
    </Sheet>
  );
}
