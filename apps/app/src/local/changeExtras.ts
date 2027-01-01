import type {
  Centavos,
  LineModifier,
  ModifierGroup,
  Order,
  OrderLine,
  Station,
} from '@tamal/api-client';
import { partLine } from './comboParts';
import { lineGross, MONEY_LIMITS } from '@tamal/money';
import { CHANGE_EXTRAS_REASON } from '@tamal/tickets';
import type { KitchenStaff } from '../modules/pos/order/allergy';
import { readyLineIds, readyRemakeIds } from './kitchenRecall';
import {
  type Actor,
  changeOf,
  covered,
  findLine,
  instantOf,
  liveLineIds,
  PosError,
  recordRemake,
  requireOpen,
  saved,
  uuidv7,
} from './orderDocs';

/**
 * #1831 (proposed, recommended default "cambiar-extras", waiter loop r53): "Cambiar extras" on a
 * sent dish. A line is never rewritten, so the dish is voided and, at the same instant and by the
 * same person, a line of the same dish and quantity is added with the new extras, sent at the same
 * instant and in the same round (contract 5.3 rule 2, no `replaces_line_id`): the leftover of a
 * partial void that keeps every unit (`changeOf`). The bill takes the new price at once. Only a
 * price that goes down needs a manager's PIN (`pos.void`, like a void); the server checks the same
 * (`tamal_pos_core.flags`, `free_changes`). The kitchen reads "CAMBIO: sin aguacate" on the dish's
 * ticket, its first sent time kept; a dish the kitchen had already made goes out again as a
 * REHACER with that change (a `line_remade`, whose waste #1771 counts), and only then.
 */

/** The reason code of the void a change of extras writes (`CHANGE_EXTRAS_REASON`). */
export const CHANGE_REASON = CHANGE_EXTRAS_REASON;
/** The remake reason of a dish already made whose extras changed: the guest asked for it. */
const REMAKE_REASON = 'cliente';

/** "Aguacate" reads "aguacate" after "sin"; "BBQ" stays as it is. */
function lowered(name: string): string {
  const first = name.charAt(0);
  const second = name.charAt(1);
  return second !== '' && second === second.toLocaleUpperCase('es-MX')
    ? name
    : first.toLocaleLowerCase('es-MX') + name.slice(1);
}

function byOption(modifiers: readonly LineModifier[]): Map<string, LineModifier> {
  const found = new Map<string, LineModifier>();
  for (const modifier of modifiers) {
    const before = found.get(modifier.option_id);
    const qty = (before?.qty ?? 0) + (modifier.qty ?? 1);
    found.set(modifier.option_id, { ...(before ?? modifier), qty });
  }
  return found;
}

/**
 * What the change of extras is, in the kitchen's words: "sin aguacate", "con queso", "2 x queso",
 * the extras taken off first in the order the dish had them, then those added or taken more or
 * fewer times in the order of the new line. Empty: nothing changed.
 */
export function changeWords(
  before: Pick<OrderLine, 'modifiers'>,
  after: Pick<OrderLine, 'modifiers'>,
): string {
  const old = byOption(before.modifiers ?? []);
  const now = byOption(after.modifiers ?? []);
  const words: string[] = [];
  for (const [optionId, modifier] of old) {
    if (!now.has(optionId)) words.push(`sin ${lowered(modifier.name)}`);
  }
  for (const [optionId, modifier] of now) {
    const times = modifier.qty ?? 1;
    const was = old.get(optionId);
    const name = lowered(modifier.name);
    if (was === undefined) words.push(times > 1 ? `con ${String(times)} x ${name}` : `con ${name}`);
    else if ((was.qty ?? 1) !== times) words.push(`${String(times)} x ${name}`);
  }
  return words.join(', ');
}

/** Lower case, no accents, single spaces: "Sin  AGUACATE" and "sin aguacate" read the same. */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('es-MX')
    .replace(/\s+/g, ' ')
    .trim();
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * #1831: the extra the guest pays for that a Rehacer's words take off ("Sin aguacate", "sin el
 * queso"), or null. Rehacer never changes the price, so such a remake would leave the extra on
 * the bill: the sheet points to "Cambiar extras" instead of sending it.
 */
export function removedPricedExtra(line: OrderLine, note: string): LineModifier | null {
  const said = ` ${plain(note).replace(/[^\p{L}\p{N} ]/gu, ' ')} `;
  for (const modifier of line.modifiers ?? []) {
    if ((modifier.price_delta ?? 0) <= 0) continue;
    const name = plain(modifier.name)
      .replace(/[^\p{L}\p{N} ]/gu, ' ')
      .trim();
    if (name === '') continue;
    const pattern = new RegExp(`(?<= )sin (?:(?:el|la|los|las) )?${escaped(name)}(?= )`, 'u');
    if (pattern.test(said.replace(/\s+/g, ' '))) return modifier;
  }
  return null;
}

/** The voided dish a change of extras put `line` in place of, if `line` is one. */
export function changedFrom(order: Order, line: OrderLine): OrderLine | undefined {
  return (order.lines ?? []).find(
    (each) => each.void != null && each.id !== line.id && changeOf(order, each)?.id === line.id,
  );
}

/**
 * What the kitchen reads on a dish a change of extras made ("sin aguacate"), or null. #1725: at a
 * station with a part of a combo, only what changed in that part.
 */
export function kitchenChange(
  order: Order,
  line: OrderLine,
  at?: { stationId: string; stations: readonly Station[] },
): string | null {
  const before = changedFrom(order, line);
  if (before === undefined) return null;
  const words =
    at === undefined
      ? changeWords(before, line)
      : changeWords(
          partLine(before, at.stationId, at.stations),
          partLine(line, at.stationId, at.stations),
        );
  return words === '' ? null : words;
}

/**
 * Whether "Cambiar extras" is offered on a line: sent, still counting, a whole number of units,
 * and with no discount or manager's price (their proof is for that line's id alone).
 */
export function changeable(line: OrderLine): boolean {
  return (
    line.sent_at != null &&
    line.void == null &&
    line.superseded_by == null &&
    line.discount == null &&
    line.price_approval == null &&
    line.sold_by_weight !== true &&
    /^\d+$/.test(line.qty)
  );
}

/** The new line a change of extras adds in place of `line`, before amounts are computed. */
function changedLine(
  line: OrderLine,
  modifiers: readonly LineModifier[],
  at: string,
  actor: Actor,
): OrderLine {
  return {
    ...line,
    id: uuidv7(actor.now),
    modifiers: [...modifiers],
    held: false,
    replaces_line_id: null,
    superseded_by: null,
    created_at: at,
    created_by: actor.by,
    device_id: actor.deviceId,
    changed_at: { check: line.changed_at?.check ?? null, discount: null },
    amounts: line.amounts,
  };
}

/** How much the bill goes down by with these extras (0: it stays or goes up). */
export function priceDrop(line: OrderLine, modifiers: readonly LineModifier[]): number {
  const drop = lineGross(line) - lineGross({ ...line, modifiers: [...modifiers] });
  return drop > 0 ? drop : 0;
}

/**
 * Whether the kitchen already made this dish: a counted "Listo" or a "Lista para servir" names it,
 * or names a dish it took the place of (a change or a partial void keeps the dish).
 */
export function alreadyMade(order: Order, line: OrderLine, kitchen: KitchenStaff): boolean {
  const ids = new Set([line.id]);
  for (const each of order.lines ?? []) {
    if (each.void != null && liveLineIds(order, [each.id]).has(line.id)) ids.add(each.id);
  }
  const ready = readyLineIds(order, kitchen);
  if ([...ids].some((id) => ready.has(id))) return true;
  // Skeptic review: a REHACER's "Listo" or "Lista para servir" names the remake (`remake_ids`).
  const remakes = new Set(
    (order.events ?? [])
      .filter((event) => {
        const remade: unknown = event.data?.line_id;
        return event.kind === 'line_remade' && typeof remade === 'string' && ids.has(remade);
      })
      .map((event) => event.id),
  );
  const readyRemakes = readyRemakeIds(order, kitchen);
  if ([...remakes].some((id) => readyRemakes.has(id))) return true;
  const names = (raw: unknown, set: Set<string>) =>
    Array.isArray(raw) && raw.some((id) => typeof id === 'string' && set.has(id));
  return (order.events ?? []).some(
    (event) =>
      event.kind === 'served' &&
      (names(event.data?.line_ids, ids) || names(event.data?.remake_ids, remakes)),
  );
}

/**
 * The options of the changed dish, as `options` names them: an extra the dish keeps is copied as
 * the old line has it (its name and price when it was sold, even if the menu changed or dropped
 * it since); a new one as the menu has it now, refused when it is no longer offered. The menu's
 * groups (`groups`, the dish's own) check how many each takes. `sentTo`: where the dish goes on
 * this device, so an option made elsewhere (a combo's drink) carries its station (#1725).
 */
export function modifiersFor(
  line: OrderLine,
  options: readonly { optionId: string; qty?: number }[],
  groups: readonly ModifierGroup[],
  sentTo: string | null,
): LineModifier[] {
  const old = byOption(line.modifiers ?? []);
  const wanted = new Map<string, number>();
  for (const option of options) {
    const times = option.qty ?? 1;
    if (!Number.isSafeInteger(times) || times < 1 || times > MONEY_LIMITS.maxCount) {
      throw new PosError('invalid', 'a modifier is taken a whole number of times, from 1 up');
    }
    wanted.set(option.optionId, (wanted.get(option.optionId) ?? 0) + times);
  }
  const modifiers: LineModifier[] = [];
  for (const group of groups) {
    let taken = 0;
    const sorted = [...group.options].sort(
      (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name),
    );
    for (const option of sorted) {
      const times = wanted.get(option.id);
      if (times === undefined) continue;
      wanted.delete(option.id);
      taken += times;
      const was = old.get(option.id);
      if (was !== undefined) {
        modifiers.push({ ...was, qty: times });
        continue;
      }
      if (option.is_active === false || group.is_active === false) {
        throw new PosError('modifier_unavailable', `"${option.name}" is no longer offered`);
      }
      const own = option.station_id ?? null;
      modifiers.push({
        group_id: group.id,
        option_id: option.id,
        name: option.name,
        price_delta: option.price_delta ?? (0 as Centavos),
        qty: times,
        ...(own !== null && own !== sentTo ? { station_id: own } : {}),
      });
    }
    if (group.is_active === false) continue;
    if (taken < (group.min_select ?? 0)) {
      throw new PosError('modifiers_required', `"${group.name}" needs a choice`);
    }
    if (taken > (group.max_select ?? 1)) {
      throw new PosError('modifiers_too_many', `"${group.name}" allows ${group.max_select ?? 1}`);
    }
  }
  // An option of a group the menu no longer has stays only if the dish already had it.
  for (const [optionId, times] of wanted) {
    const was = old.get(optionId);
    if (was === undefined) {
      throw new PosError('invalid', `not an option of this dish: ${optionId}`);
    }
    modifiers.push({ ...was, qty: times });
  }
  return modifiers;
}

export interface ChangeExtrasInput {
  /** The new line's options, copied as the menu or the old line has them. */
  modifiers: readonly LineModifier[];
  /** The manager who allowed a lower price and the proof of their PIN for this void; or null. */
  authorizedBy: string | null;
  authorizationProof: string | null;
  /** The person holds `pos.void` (checked by the caller): a lower price needs no PIN then. */
  mayVoid: boolean;
  /** The kitchen already made the dish (`alreadyMade`): it goes out again as a REHACER. */
  made: boolean;
  /** Where the REHACER goes when `made`: the dish's own station; null where Enviar sends it. */
  stationId: string | null;
}

export interface ChangeExtrasResult {
  order: Order;
  /** The new line. */
  lineId: string;
  /** The REHACER of a dish already made, or null. */
  remakeId: string | null;
  /** "sin aguacate": what the kitchen reads after "CAMBIO:". */
  change: string;
}

/**
 * "Cambiar extras" on a sent dish: the void of the old line and the new line, both added by id, in
 * one save. Refuses a line that is not changeable, a change that changes nothing, a lower price
 * nobody allowed (`authorization_needed`), and one that would leave a check paid over its total.
 */
export function changeExtrasLine(
  order: Order,
  lineId: string,
  input: ChangeExtrasInput,
  actor: Actor,
): ChangeExtrasResult {
  requireOpen(order);
  const line = findLine(order, lineId);
  if (line.void != null || line.superseded_by != null) {
    throw new PosError('line_voided', `"${line.name}" is no longer on the order`);
  }
  if (line.sent_at == null) {
    throw new PosError('line_not_sent', `"${line.name}" was not sent: change it before sending`);
  }
  if (!changeable(line)) {
    throw new PosError('line_discounted', `"${line.name}" cannot change its extras: void it`);
  }
  const change = changeWords(line, { modifiers: [...input.modifiers] });
  if (change === '') throw new PosError('invalid', 'nothing changes');
  if (
    (input.authorizedBy === null) !== (input.authorizationProof === null) ||
    input.authorizedBy === '' ||
    input.authorizationProof === ''
  ) {
    throw new PosError('authorization_needed', 'a manager must allow a lower price with a PIN');
  }
  if (priceDrop(line, input.modifiers) > 0 && input.authorizedBy === null && !input.mayVoid) {
    throw new PosError('authorization_needed', 'a manager must allow a lower price with a PIN');
  }
  const at = instantOf(actor.now);
  const added = changedLine(line, input.modifiers, at, actor);
  const voided: OrderLine = {
    ...line,
    void: {
      at,
      by: actor.by,
      authorized_by: input.authorizedBy,
      ...(input.authorizationProof === null
        ? {}
        : { authorization_proof: input.authorizationProof }),
      reason_code: CHANGE_REASON,
      note: change,
      // A dish already made goes out again as a REHACER: its waste is the remake's (#1771).
      was_prepared: false,
    },
  };
  let after = covered(
    order,
    saved(order, at, {
      lines: [...(order.lines ?? []).map((each) => (each.id === lineId ? voided : each)), added],
    }),
  );
  // Skeptic review, round 2: the server must read the new line as this dish's change, or the
  // void counts whole and is flagged. A dish rung on a tablet whose clock was ahead of this one
  // (made "after" this instant) is refused here instead; nothing is saved.
  if (changeOf(after, voided)?.id !== added.id) {
    throw new PosError('change_clock', 'the dish was made after this tablet’s clock');
  }
  let remakeId: string | null = null;
  if (input.made) {
    after = recordRemake(
      after,
      added.id,
      { note: change, reasonCode: REMAKE_REASON, stationId: input.stationId },
      actor,
    );
    remakeId = after.events?.at(-1)?.id ?? null;
  }
  return { order: after, lineId: added.id, remakeId, change };
}
