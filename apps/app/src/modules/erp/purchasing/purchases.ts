import type {
  ExpenseCategory,
  Ingredient,
  Purchase,
  PurchaseLine,
  PurchaseLineDecision,
  PurchaseOrder,
  PurchaseSummary,
} from '@tamal/api-client';
import {
  big,
  bigCost,
  divide,
  inBig,
  micro,
  netCost,
  per,
  qtyText,
  shownUnit,
  toBase,
  wire,
} from '../inventory/rules';
import { PURCHASING_ES as T } from './purchasingStrings';

/** The rules of a supplier's invoice, with no screen in them. Quantities are whole millionths. */

const ONE = 1_000_000n;

/** What a person (or an earlier invoice) said of a line. */
export interface Answer {
  /** Nothing left to ask. */
  done: boolean;
  what: 'ingredient' | 'other';
  /** The ingredient; null while it is not known. */
  id: string | null;
  /** Tamal's guess: it has to be confirmed. */
  guess: boolean;
  /** What one unit of the line holds, as typed, in kg, L or pieces. */
  holds: string;
  /** Not an ingredient: its expense category, or null to leave it out. */
  category: string | null;
}

/** Base units in one `unit` when the unit itself says it: a kilo is a kilo, a box has to be told. */
const measured = (i: Ingredient, unit: string): bigint | null =>
  [i.base_unit, big(i.base_unit)].includes(shownUnit(unit)) ? toBase(i, '1', unit) : null;

const known = (line: PurchaseLine, i: Ingredient): bigint | null =>
  (line.ingredient_id === i.id ? micro(line.qty_per_unit) : null) ?? toBase(i, '1', line.unit);

export const asksHolds = (line: PurchaseLine, i: Ingredient): boolean => {
  const own = measured(i, line.unit);
  return own === null || known(line, i) !== own;
};

/** Choosing an ingredient: what is known of its box comes written. */
export function pick(line: PurchaseLine, i: Ingredient | null): Partial<Answer> {
  const each = i === null ? null : known(line, i);
  const holds = i === null || each === null ? '' : inBig(wire(each), i.base_unit);
  return { what: 'ingredient', id: i?.id ?? null, guess: false, holds };
}

/** Base units of the whole line, in millionths; null while something is missing. */
export function lineQty(line: PurchaseLine, a: Answer, i: Ingredient | undefined): bigint | null {
  const typed = micro(a.holds);
  if (i === undefined || typed === null) return null;
  const base = divide((micro(line.qty) ?? 0n) * typed * per(i.base_unit), ONE);
  return base > 0n ? base : null;
}

/** One answer per line: what this supplier's words meant before comes ready. */
export function startAnswer(
  line: PurchaseLine,
  ingredients: ReadonlyMap<string, Ingredient>,
): Answer {
  const i = ingredients.get(line.ingredient_id ?? '');
  const blank: Answer = {
    done: false,
    what: 'ingredient',
    id: null,
    guess: false,
    holds: '',
    category: line.expense_category_id ?? null,
  };
  if (i === undefined) {
    const said = line.match === 'matched' && line.ingredient_id == null;
    return said ? { ...blank, what: 'other', done: true } : blank;
  }
  const a = { ...blank, ...pick(line, i), guess: line.match !== 'matched' };
  return { ...a, done: !a.guess && lineQty(line, a, i) !== null };
}

/** "20 kg", "$31.00" per kg, and "$28.00" when it cost something else. */
export function comesIn(line: PurchaseLine, a: Answer, i: Ingredient | undefined) {
  const base = lineQty(line, a, i);
  if (i === undefined || base === null) return null;
  const price = netCost(line.line_total, false, base, i.base_unit);
  const was = i.current_cost == null ? null : bigCost(i.current_cost, i.base_unit);
  return {
    qty: qtyText(base, i.base_unit),
    price,
    unit: big(i.base_unit),
    before: was === price ? null : was,
  };
}

/** The answer as the server takes it. */
export function decision(
  line: PurchaseLine,
  a: Answer,
  i: Ingredient | undefined,
): PurchaseLineDecision {
  if (a.what === 'other') return { line_id: line.id, expense_category_id: a.category };
  if (i === undefined) throw new Error('a line without an answer');
  const holds = wire((micro(a.holds) ?? 0n) * per(i.base_unit));
  return {
    line_id: line.id,
    ingredient_id: i.id,
    ...(asksHolds(line, i) ? { qty_per_unit: holds } : {}),
  };
}

/** Where the money of a line goes: `category` is undefined for an ingredient, null for what is left
 * out, and '' for an expense whose name the person may not read. */
export interface Part {
  total: number;
  category: string | null | undefined;
}
/** What was paid, split. Centavos. */
export function split(parts: readonly Part[]) {
  const add = (some: readonly Part[]) => some.reduce((sum, p) => sum + p.total, 0);
  const spent = parts.filter((p) => typeof p.category === 'string');
  return {
    goods: add(parts.filter((p) => p.category === undefined)),
    spent: add(spent),
    categories: [...new Set(spent.map((p) => p.category ?? ''))],
    out: add(parts.filter((p) => p.category === null)),
  };
}

export type Category = Pick<ExpenseCategory, 'id' | 'name'>;
/** What can vary month to month first (rent is rarely in a supplier's invoice). */
export function orderCategories(all: readonly ExpenseCategory[]): Category[] {
  const rank = (c: ExpenseCategory) => (c.kind === 'fixed' ? 1 : 0);
  return all.filter((c) => c.is_active !== false).sort((a, b) => rank(a) - rank(b));
}
/** The supplier; with none, what was bought. */
export const nameOf = (p: Purchase | PurchaseSummary): string =>
  p.supplier_name ??
  ('lines' in p
    ? (p.lines[0]?.ingredient_name ?? p.lines[0]?.description)
    : p.ingredient_names?.[0]) ??
  T.titulo;
/** "Factura A-1042" or "Escrita a mano". */
export const originOf = (p: Purchase | PurchaseSummary): string =>
  p.capture === 'cfdi' || p.folio ? T.factura(p.folio) : T.aMano;

/** How far from an invoice's date the same goods may have been typed by hand, or the other way. */
export const NEAR_DAYS = 3;

/** One ingredient of a purchase that stands. */
export interface Came {
  purchase: PurchaseSummary;
  ingredientId: string;
  qty: bigint;
}
const cameIn = (some: readonly PurchaseSummary[]): Came[] =>
  some
    .filter((p) => p.status === 'confirmed')
    .flatMap((purchase) =>
      (purchase.goods ?? []).map((g) => ({
        purchase,
        ingredientId: g.ingredient_id,
        qty: micro(g.qty) ?? 0n,
      })),
    );
export const typedByHand = (all: readonly PurchaseSummary[]): Came[] =>
  cameIn(all.filter((p) => p.capture === 'manual'));
export const withInvoice = (all: readonly PurchaseSummary[]): Came[] =>
  cameIn(all.filter((p) => p.capture !== 'manual'));

const brought = (answers: readonly Answer[]) =>
  answers.map((a) => (a.done && a.what === 'ingredient' ? a.id : null));
/** What a purchase has and the invoice does not: it stays when the invoice takes its place. */
export const notBrought = (answers: readonly Answer[], purchase: PurchaseSummary): string[] =>
  (purchase.goods ?? []).map((g) => g.ingredient_id).filter((id) => !brought(answers).includes(id));

/** By the id of what was typed by hand: is it the same goods as the invoice's? 'order': it is, and
 * it was a delivery of an order, so the invoice already counts for that one. */
export type Same = Readonly<Record<string, 'apart' | 'same' | 'order'>>;
/** What the invoice cancels: only what somebody said is the same. */
export const taken = (typed: readonly Came[], same: Same): Came[] =>
  typed.filter(({ purchase: { id } }) => same[id] === 'same' || same[id] === 'order');

/** What was typed by hand and each line may be, line by line. Asked once per purchase, at the first
 * line that is of it. */
export function twinsOf(answers: readonly Answer[], typed: readonly Came[]): Came[][] {
  const known = brought(answers);
  const asked = new Set<string>();
  return known.map((id) =>
    typed.filter(({ purchase, ingredientId }) => {
      if (ingredientId !== id || asked.has(purchase.id)) return false;
      asked.add(purchase.id);
      return true;
    }),
  );
}

/** What an invoice of this supplier may be: never of another, though nobody may have said whose. */
export const ofSupplier = <T extends { supplier_id?: string | null }>(
  all: readonly T[],
  supplier: string | null | undefined,
): T[] => all.filter((x) => x.supplier_id == null || x.supplier_id === supplier);
/** The orders this invoice may be a delivery of: they asked for something that it brings. */
export const offered = (
  answers: readonly Answer[],
  orders: readonly PurchaseOrder[],
): PurchaseOrder[] =>
  orders.filter((o) => o.lines.some((l) => brought(answers).includes(l.ingredient_id)));
/** The lines of an order as the person saw them. */
export const linesSeen = (o: PurchaseOrder) =>
  o.lines.map((l) => ({ line_id: l.id, received_base: l.received_base }));
/** Another order, or another thing received, and what was answered is asked again. */
export const seenAs = (orders: readonly PurchaseOrder[]): string =>
  JSON.stringify(orders.map((o) => [o.id, linesSeen(o)]));

/** The order that what the invoice cancels was a delivery of, while something of it is to come: a
 * cancelled or complete one takes nothing more, so nothing of it can change.
 * shortcut: the first one, when they are of two orders; name them all if one invoice of two is asked for. */
export const orderOf = (cancels: readonly Came[], orders: readonly PurchaseOrder[]) =>
  orders.find((o) => cancels.some((t) => t.purchase.purchase_order_id === o.id));

/** Of the ways to say each thing, from the shortest: the first that no other shares. */
export const tellApart = (ways: readonly (readonly string[])[]): string[] =>
  ways.map(
    (own, n) =>
      own.find((text, way) => ways.every((other, m) => m === n || other[way] !== text)) ??
      own.at(-1) ??
      '',
  );
