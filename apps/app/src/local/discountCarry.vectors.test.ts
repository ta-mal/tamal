import { readFileSync } from 'node:fs';
import type { OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { keepsPrice } from './discountCarry';

/**
 * #1838 "nota-en-cortesia" (waiter loop r55), read as on the server: both suites read the same
 * cases (`packages/api-contracts/vectors/discount_carry.json`, `test_discount_carry_1838.py`). A
 * new version of a line keeps its discount or courtesy only when it charges the same.
 */
type ModRow = [number, number, number];
interface Shape {
  item: number;
  qty: string;
  price: number;
  tax_rate: string;
  sold_by_weight: boolean;
  note: string | null;
  seat: number | null;
  allergy: string[] | null;
  modifiers: ModRow[];
  approved: boolean;
}
interface Case {
  name: string;
  before: Partial<Shape>;
  after: Partial<Shape>;
  keeps: boolean;
}
const V = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/discount_carry.json', import.meta.url),
    'utf-8',
  ),
) as { base: Shape; cases: Case[] };

/** `UUID(int=n)` spelled as Python spells it. */
const uuidOf = (n: number): string => {
  const hex = n.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const AT = '2026-12-01T20:00:00.000Z';

function lineOf(n: number, shape: Shape): OrderLine {
  return {
    id: uuidOf(2_000_000 + n),
    menu_item_id: uuidOf(shape.item),
    name: 'Flan napolitano',
    sold_by_weight: shape.sold_by_weight,
    qty: shape.qty,
    price: shape.price,
    price_approval: shape.approved
      ? { at: AT, authorized_by: uuidOf(13), authorization_proof: 'cHJvb2Y=' }
      : null,
    tax_rate: shape.tax_rate,
    modifiers: shape.modifiers.map(([option, delta, times]) => ({
      group_id: uuidOf(50),
      option_id: uuidOf(option),
      name: `Opción ${option}`,
      price_delta: delta,
      qty: times,
    })),
    note: shape.note,
    ...(shape.allergy === null ? {} : { allergy: { allergens: shape.allergy } }),
    seat: shape.seat,
    check_id: uuidOf(1_000_001),
    created_at: AT,
    created_by: uuidOf(11),
    device_id: uuidOf(20),
    sent_at: null,
    void: null,
    discount: null,
    replaces_line_id: null,
    superseded_by: null,
    changed_at: { check: null, discount: null },
    amounts: { gross: 0, discount: 0, net: 0, tax: 0 },
  } as unknown as OrderLine;
}

describe('which change keeps a discount (#1838, shared vectors)', () => {
  for (const c of V.cases) {
    it(c.name, () => {
      const before = { ...V.base, ...c.before };
      const after = { ...before, ...c.after };
      expect(keepsPrice(lineOf(1, before), lineOf(2, after))).toBe(c.keeps);
    });
  }

  it('reads an id in either case, as the server does', () => {
    const before = lineOf(1, { ...V.base, modifiers: [[52, 1500, 1]] });
    const upper = {
      ...before,
      menu_item_id: before.menu_item_id.toUpperCase(),
      modifiers: (before.modifiers ?? []).map((m) => ({
        ...m,
        option_id: m.option_id.toUpperCase(),
      })),
    };
    expect(keepsPrice(before, upper)).toBe(true);
  });
});
