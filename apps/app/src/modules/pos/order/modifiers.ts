import type { MenuItem, ModifierGroup, ModifierOption, OrderLine } from '@tamal/api-client';

/**
 * The rules of a dish's modifier groups, for the sheet that asks for them: which groups a dish
 * has, what a tap on an option does, and what is still missing. The write layer checks the
 * same rules again when the line is added (`modifiers_required`, `modifiers_too_many`): this
 * is so the person sees them before tapping "Agregar", not instead of that check.
 */

export interface GroupRule {
  group: ModifierGroup;
  /** How many options must be taken at least. 0: the group is optional. */
  min: number;
  /** How many may be taken at most. Never below `min`. */
  max: number;
  /** The options on offer, in the order the manager gave them. */
  options: ModifierOption[];
}

/**
 * The options taken, by group id. A group with none taken may be absent. An option taken twice
 * (#1905, "2 de pastor") is listed twice.
 */
export type Selection = Readonly<Record<string, readonly string[]>>;

/** The groups of a dish that are in use, in the dish's own order, each with its rule. */
export function rulesOf(
  item: MenuItem,
  groups: Readonly<Record<string, ModifierGroup>>,
): GroupRule[] {
  const rules: GroupRule[] = [];
  for (const groupId of item.modifier_group_ids ?? []) {
    const group = groups[groupId];
    if (group === undefined || group.is_active === false) continue;
    const min = Math.max(0, group.min_select ?? 0);
    rules.push({
      group,
      min,
      max: Math.max(min, group.max_select ?? 1),
      options: group.options
        .filter((option) => option.is_active !== false)
        .sort(
          (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name, 'es'),
        ),
    });
  }
  return rules;
}

/** One of exactly one: drawn as a radio group, where choosing another replaces the choice. */
export function isSingleChoice(rule: GroupRule): boolean {
  return rule.min === 1 && rule.max === 1;
}

const takenIn = (selection: Selection, rule: GroupRule): readonly string[] =>
  selection[rule.group.id] ?? [];

export function isTaken(selection: Selection, rule: GroupRule, optionId: string): boolean {
  return takenIn(selection, rule).includes(optionId);
}

/** How many times the option is taken: 0, 1, or more in a group that takes several (#1905). */
export function countOf(selection: Selection, rule: GroupRule, optionId: string): number {
  return takenIn(selection, rule).filter((id) => id === optionId).length;
}

/**
 * #1905 (waiter loop r70; proposed, recommended default): in a required group that takes more
 * than one ("elige 2", "de 1 a 3"), the same option may be taken more than once, up to the
 * group's max: two of pastor. The menu has no switch for it, so every such group allows it. An
 * optional group ("Opcional, hasta 3": the extras) keeps a tap on a chosen option taking it off,
 * as "Otro extra" relies on (#1173), so a second tap never charges an extra twice by mistake.
 */
export function repeats(rule: GroupRule): boolean {
  // TODO: #1911 honour a group's own "se puede repetir" switch once the catalog has one.
  return rule.min > 0 && rule.max > 1;
}

/** True when the group is full: one more option cannot be added without dropping another. */
export function isFull(selection: Selection, rule: GroupRule): boolean {
  return takenIn(selection, rule).length >= rule.max;
}

/**
 * What a tap on an option does.
 * - Where one option fits (`max` 1), tapping another replaces it; tapping the chosen one takes
 *   it off, unless the group needs one.
 * - Where several fit, a tap adds an option; a tap on a chosen one takes it off, except in a
 *   required group (`repeats`, #1905), where it takes it once more ("2 de pastor") while the
 *   group has room; there `less` takes one off. In a full group a tap on a chosen option takes
 *   it off whole, and a tap on another changes nothing (the sheet draws the other options as
 *   unavailable, so that tap does not happen).
 */
export function toggle(selection: Selection, rule: GroupRule, optionId: string): Selection {
  const taken = takenIn(selection, rule);
  let next: readonly string[];
  if (taken.includes(optionId)) {
    if (rule.max === 1 && rule.min === 1) next = taken;
    else if (repeats(rule) && taken.length < rule.max) next = [...taken, optionId];
    else next = taken.filter((id) => id !== optionId);
  } else if (rule.max === 1) {
    next = [optionId];
  } else if (taken.length >= rule.max) {
    next = taken;
  } else {
    next = [...taken, optionId];
  }
  return next === taken ? selection : { ...selection, [rule.group.id]: next };
}

/** #1905: the "−" beside an option taken in a group of several: one fewer of it. */
export function less(selection: Selection, rule: GroupRule, optionId: string): Selection {
  const taken = takenIn(selection, rule);
  const at = taken.lastIndexOf(optionId);
  if (at < 0) return selection;
  return { ...selection, [rule.group.id]: [...taken.slice(0, at), ...taken.slice(at + 1)] };
}

/** The groups that still need a choice before the dish can be added. */
export function missing(rules: readonly GroupRule[], selection: Selection): GroupRule[] {
  return rules.filter((rule) => takenIn(selection, rule).length < rule.min);
}

/** True when the dish cannot be added without the person choosing something. */
export function needsChoice(rules: readonly GroupRule[]): boolean {
  return rules.some((rule) => rule.min > 0);
}

/**
 * The selection as the write layer takes it: the options taken, in the menu's order, each once
 * with how many times it was taken when more than one (#1905, `LineModifier.qty`).
 */
export function optionsOf(
  rules: readonly GroupRule[],
  selection: Selection,
): { optionId: string; qty?: number }[] {
  return rules.flatMap((rule) =>
    rule.options
      .filter((option) => isTaken(selection, rule, option.id))
      .map((option) => {
        const times = countOf(selection, rule, option.id);
        return times > 1 ? { optionId: option.id, qty: times } : { optionId: option.id };
      }),
  );
}

/**
 * The options a selection takes, with their names and prices, in the menu's order; an option
 * taken twice comes twice (#1905), so a sum of their prices is what the line charges for them.
 */
export function takenOptions(rules: readonly GroupRule[], selection: Selection): ModifierOption[] {
  return rules.flatMap((rule) =>
    rule.options.flatMap((option) =>
      Array.from({ length: countOf(selection, rule, option.id) }, () => option),
    ),
  );
}

/**
 * What a line already on the order chose, to edit it. An option the menu no longer offers is
 * left out: the person sees what can be sent to the kitchen now. An option taken twice (#1905)
 * comes back twice, never past the group's max (nor twice in a group of one), whichever kind of
 * group it is.
 */
export function selectionOf(
  line: Pick<OrderLine, 'modifiers'>,
  rules: readonly GroupRule[],
): Selection {
  const selection: Record<string, string[]> = {};
  for (const rule of rules) {
    const taken = (line.modifiers ?? [])
      .filter((modifier) => modifier.group_id === rule.group.id)
      .filter((modifier) => rule.options.some((option) => option.id === modifier.option_id))
      .flatMap((modifier) =>
        Array.from(
          {
            // What the line has is kept in any group of more than one, even one this sheet
            // would not repeat in, up to its max; a group of one holds one.
            length:
              rule.max > 1 ? Math.min(rule.max, Math.max(1, Math.floor(modifier.qty ?? 1))) : 1,
          },
          () => modifier.option_id,
        ),
      );
    if (taken.length > 0) selection[rule.group.id] = taken.slice(0, rule.max);
  }
  return selection;
}
