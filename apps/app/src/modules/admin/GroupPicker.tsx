import { useId } from 'react';
import type { ModifierGroup } from '@tamal/api-client';
import { S } from '../../strings';

interface Props {
  /** Every active group the restaurant has. */
  groups: readonly ModifierGroup[];
  /** The group ids the dish asks, in the order they are asked. */
  selected: readonly string[];
  onChange: (next: string[]) => void;
}

/**
 * The modifier groups a dish asks (#158): tick the ones it uses. They are asked in the order
 * they were ticked. A group the dish still carries but that was archived stays listed, so it
 * can be unticked.
 */
export function GroupPicker({ groups, selected, onChange }: Props) {
  const id = useId();
  const known = new Set(groups.map((g) => g.id));
  const archived = selected.filter((s) => !known.has(s));
  const rows = [
    ...groups.map((g) => ({ id: g.id, label: g.name, archived: false, n: g.options.length })),
    ...archived.map((a) => ({ id: a, label: S.menu.groupArchived, archived: true, n: 0 })),
  ];
  return (
    <fieldset className="field menu-groups" aria-describedby={`${id}-hint`}>
      <legend>{S.menu.groupsLegend}</legend>
      {rows.length === 0 ? (
        <p className="hint">{S.menu.groupsNone}</p>
      ) : (
        <ul className="menu-group-pick">
          {rows.map((row) => {
            const at = selected.indexOf(row.id);
            return (
              <li key={row.id}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={at >= 0}
                    aria-describedby={at >= 0 ? `${id}-${row.id}-order` : undefined}
                    onChange={(e) => {
                      onChange(
                        e.target.checked
                          ? [...selected, row.id]
                          : selected.filter((s) => s !== row.id),
                      );
                    }}
                  />
                  <span>
                    {row.label}
                    {!row.archived && <span className="hint"> · {S.modifiers.options(row.n)}</span>}
                  </span>
                  {at >= 0 && (
                    <span className="chip" aria-hidden="true">
                      {at + 1}
                    </span>
                  )}
                </label>
                {at >= 0 && (
                  <span id={`${id}-${row.id}-order`} hidden>
                    {S.menu.groupOrder(at + 1)}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <span id={`${id}-hint`} className="hint">
        {S.menu.groupsHint}
      </span>
    </fieldset>
  );
}
