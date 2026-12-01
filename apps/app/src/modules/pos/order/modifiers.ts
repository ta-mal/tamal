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

/** The options taken, by group id. A group with none taken may be absent. */
export type Selection = Readonly<Record<string, readonly string[]>>;

/** The groups of a dish that are in use, in the dish's own order, each with its rule. */
export function rulesOf(item: MenuItem, groups: readonly ModifierGroup[]): GroupRule[] {
  const rules: GroupRule[] = [];
  for (const groupId of item.modifier_group_ids ?? []) {
    const group = groups.find((each) => each.id === groupId);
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

/** True when the group is full: one more option cannot be added without dropping another. */
export function isFull(selection: Selection, rule: GroupRule): boolean {
  return takenIn(selection, rule).length >= rule.max;
}

/**
 * What a tap on an option does.
 * - Where one option fits (`max` 1), tapping another replaces it; tapping the chosen one takes
 *   it off, unless the group needs one.
 * - Where several fit, a tap adds or takes off; adding to a full group changes nothing (the
 *   sheet draws the other options as unavailable, so that tap does not happen).
 */
export function toggle(selection: Selection, rule: GroupRule, optionId: string): Selection {
  const taken = takenIn(selection, rule);
  let next: readonly string[];
  if (taken.includes(optionId)) {
    next = rule.max === 1 && rule.min === 1 ? taken : taken.filter((id) => id !== optionId);
  } else if (rule.max === 1) {
    next = [optionId];
  } else if (taken.length >= rule.max) {
    next = taken;
  } else {
    next = [...taken, optionId];
  }
  return next === taken ? selection : { ...selection, [rule.group.id]: next };
}

/** The groups that still need a choice before the dish can be added. */
export function missing(rules: readonly GroupRule[], selection: Selection): GroupRule[] {
  return rules.filter((rule) => takenIn(selection, rule).length < rule.min);
}

/** True when the dish cannot be added without the person choosing something. */
export function needsChoice(rules: readonly GroupRule[]): boolean {
  return rules.some((rule) => rule.min > 0);
}

/** The selection as the write layer takes it: the options taken, in the menu's order. */
export function optionsOf(
  rules: readonly GroupRule[],
  selection: Selection,
): { optionId: string }[] {
  return rules.flatMap((rule) =>
    rule.options
      .filter((option) => isTaken(selection, rule, option.id))
      .map((option) => ({ optionId: option.id })),
  );
}

/** The options a selection takes, with their names and prices, in the menu's order. */
export function takenOptions(rules: readonly GroupRule[], selection: Selection): ModifierOption[] {
  return rules.flatMap((rule) =>
    rule.options.filter((option) => isTaken(selection, rule, option.id)),
  );
}

/**
 * What a line already on the order chose, to edit it. An option the menu no longer offers is
 * left out: the person sees what can be sent to the kitchen now.
 */
export function selectionOf(
  line: Pick<OrderLine, 'modifiers'>,
  rules: readonly GroupRule[],
): Selection {
  const selection: Record<string, string[]> = {};
  for (const rule of rules) {
    const taken = (line.modifiers ?? [])
      .filter((modifier) => modifier.group_id === rule.group.id)
      .map((modifier) => modifier.option_id)
      .filter((optionId) => rule.options.some((option) => option.id === optionId));
    if (taken.length > 0) selection[rule.group.id] = taken.slice(0, rule.max);
  }
  return selection;
}
