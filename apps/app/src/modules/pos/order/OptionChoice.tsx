import type { ModifierOption } from '@tamal/api-client';
import { type MouseEvent, useRef } from 'react';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import {
  countOf,
  type GroupRule,
  isFull,
  isSingleChoice,
  repeats,
  type Selection,
} from './modifiers';

/**
 * One option of a dish's group, in the dish sheet and the short sheets. #1905 (waiter loop r70):
 * in a group that takes more than one, a second tap takes the option again: its mark shows the
 * count ("2") instead of the check, and a "−" beside it takes one off.
 */
export function OptionChoice({
  rule,
  option,
  selection,
  name,
  showIncluded,
  onToggle,
  onTap,
  onLess,
  frozen = false,
}: {
  rule: GroupRule;
  option: ModifierOption;
  selection: Selection;
  /** The radio group's or the checkboxes' shared name. */
  name: string;
  /** The dish sheet says "Incluido" under a free option; the short sheets say nothing. */
  showIncluded: boolean;
  onToggle: () => void;
  /** A tap or click (not a key): it may add the dish. */
  onTap: (event: MouseEvent<HTMLInputElement>) => void;
  onLess: () => void;
  /** #1838: on a line with a discount or courtesy, what costs something stays as it is. */
  frozen?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const single = isSingleChoice(rule);
  const times = countOf(selection, rule, option.id);
  const taken = times > 0;
  const delta = option.price_delta ?? 0;
  const label = (
    <label className="pos-opt">
      <input
        ref={inputRef}
        type={single ? 'radio' : 'checkbox'}
        name={name}
        checked={taken}
        // A full group of several: the rest wait until one is taken off.
        disabled={frozen || (!taken && rule.max > 1 && isFull(selection, rule))}
        onChange={onToggle}
        onClick={onTap}
      />
      <span className={single ? 'pos-opt-mark' : 'pos-opt-mark is-box'}>
        {times > 1 ? <span className="pos-opt-count">{times}</span> : <Icon name="check" />}
      </span>
      <span className="pos-opt-text">
        {option.name}
        {(delta !== 0 || showIncluded) && (
          <small>
            {delta === 0
              ? S.pos.item.included
              : delta > 0
                ? S.pos.item.extra(formatCentavos(delta))
                : formatCentavos(delta)}
          </small>
        )}
      </span>
    </label>
  );
  if (!repeats(rule)) return label;
  // A group of several keeps one shape whether or not the option is taken, so a tap never
  // rebuilds the checkbox under the finger (or takes the keyboard's focus away).
  return (
    <div className="pos-opt-cell">
      {label}
      {taken && (
        <button
          type="button"
          className="pos-opt-less"
          aria-label={S.pos.item.oneLess(option.name)}
          disabled={frozen}
          onClick={() => {
            // The last one off takes the "−" away: the focus goes to the option, not the page.
            if (times === 1) inputRef.current?.focus();
            onLess();
          }}
        >
          <Icon name="minus" />
        </button>
      )}
    </div>
  );
}
