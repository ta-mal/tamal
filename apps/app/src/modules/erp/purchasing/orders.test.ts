import { describe, expect, it } from 'vitest';
import {
  decimal,
  type Ingredient,
  type PurchaseOrder,
  type PurchaseOrderLine,
  type ReorderSuggestions,
  type Supplier,
} from '@tamal/api-client';
import type { Item } from '../inventory/rules';
import {
  arrivalOf,
  askedMeanwhile,
  badArrival,
  cameMeanwhile,
  comingOf,
  orderList,
  type Row,
  sellersOf,
  shareText,
  totalOf,
} from './orders';

const item = (
  id: string,
  base: 'g' | 'ml' | 'pza',
  packs: [string, string][] = [],
  more: Partial<Ingredient> = {},
): Item => ({
  id,
  name: id,
  unit: base,
  have: 0n,
  min: null,
  max: null,
  ingredient: {
    base_unit: base,
    purchase_units: packs.map(([name, qty], n) => ({
      name,
      qty_base: decimal(qty),
      is_default: n === 0,
    })),
    ...more,
  } as Ingredient,
});
const line = (more: Partial<PurchaseOrderLine> = {}): PurchaseOrderLine => ({
  id: 'l1',
  ingredient_id: 'limon',
  ingredient_name: 'Limón',
  base_unit: 'pza',
  qty: decimal('3'),
  unit: 'caja',
  qty_base: decimal('30'),
  received_base: decimal('0'),
  pending_base: decimal('30'),
  extra_base: decimal('0'),
  ...more,
});

describe('what to ask each supplier for', () => {
  const items = [
    item('limon', 'pza', [['caja', '10']], { default_supplier_id: 'a' }),
    item('sal', 'g', [], { default_supplier_id: 'a' }),
    item('huevo', 'pza'),
  ];
  const suppliers = [
    { id: 'b', name: 'Bodega' },
    { id: 'a', name: 'Abarrotes' },
    { id: 'old', name: 'Viejo', is_active: false },
  ] as Supplier[];
  const suggestions = {
    groups: [
      {
        supplier_id: 'a',
        supplier_name: 'Abarrotes',
        lines: [
          {
            ingredient_id: 'limon',
            suggested_qty: '7',
            suggested_purchase: { qty: '1', unit_name: 'caja' },
          },
        ],
      },
      { supplier_id: null, lines: [{ ingredient_id: 'huevo', suggested_qty: '3.5' }] },
    ],
  } as unknown as ReorderSuggestions;
  const got = sellersOf(suggestions, suppliers, items);

  it('who has something missing goes first, no archived one, and nobody last', () => {
    expect(got.map((s) => s.id)).toEqual(['a', 'b', null]);
  });

  it('what is missing comes written by its pack; the rest of what they sell, blank', () => {
    expect(got[0]?.asks.map((a) => [a.item.id, a.start])).toEqual([
      ['limon', { qty: '1', unit: 'caja' }],
      ['sal', { qty: '', unit: 'kg' }],
    ]);
    expect(got[2]?.asks[0]?.start).toEqual({ qty: '4', unit: 'pza' }); // no half pieces
  });

  it('a pack named as the measure is the measure, and the litre reads "L"', () => {
    const sold = [
      item('crema', 'g', [['kg', '1000']], { default_supplier_id: 'a' }),
      item('leche', 'ml', [['l', '1000']], { default_supplier_id: 'a' }),
    ];
    const asks = sellersOf({ groups: [] } as unknown as ReorderSuggestions, suppliers, sold)[1]
      ?.asks;
    expect(asks?.map((a) => a.start.unit)).toEqual(['kg', 'L']);
    const rows = sold.map((i, n) => ({ item: i, qty: '8', unit: n === 0 ? 'kg' : 'L' }));
    expect(shareText('Hola:', rows)).toBe('Hola:\n\n- 8 kg de crema\n- 8 L de leche\n\nGracias.');
  });

  it('says what is already on its way', () => {
    const orders = [{ lines: [line({ pending_base: decimal('12') })] }, { lines: [line()] }];
    expect(comingOf(orders as PurchaseOrder[]).get('limon')).toBe(42_000_000n);
  });
});

it('adds up only when all of it has a price, and writes the message', () => {
  const rows: Row[] = [
    {
      item: item('Limón', 'pza', [['caja', '10']], { current_cost: decimal('1.2345') }),
      qty: '2',
      unit: 'caja',
    },
    { item: item('Sal', 'g'), qty: '2.5', unit: 'kg' },
  ];
  expect(totalOf(rows.slice(0, 1))).toBe(2469);
  expect(totalOf(rows)).toBeNull();
  expect(totalOf([])).toBeNull();
  expect(shareText('Hola:', rows)).toBe(
    'Hola:\n\n- 2 cajas de Limón (20 pza)\n- 2.5 kg de Sal\n\nGracias.',
  );
});

describe('what came of an order', () => {
  const box = item('limon', 'pza', [['caja', '10']]).ingredient;

  it('is what is pending, in the unit it was ordered by', () => {
    expect(arrivalOf(line(), box, true)).toEqual({ qty: '3', unit: 'caja', paid: '', iva: true });
    expect(arrivalOf(line({ pending_base: decimal('15') }), box, false).qty).toBe('1.5');
  });

  it('is in pieces when the box says it only roughly, or holds something else now', () => {
    const three = item('limon', 'pza', [['caja', '3']]).ingredient;
    const some = line({ qty: decimal('1'), qty_base: decimal('3'), pending_base: decimal('1') });
    expect(arrivalOf(some, three, false)).toMatchObject({ qty: '1', unit: 'pza' });
    expect(arrivalOf(line(), three, false)).toMatchObject({ qty: '30', unit: 'pza' });
  });

  it('needs what was paid, and leaves out no money in silence', () => {
    const came = { qty: '1', unit: 'caja', paid: '', iva: false };
    expect(badArrival(came, box)).toEqual({ paid: true });
    expect(badArrival({ ...came, paid: '0' }, box)).toEqual({}); // a gift
    expect(badArrival({ ...came, qty: '' }, box)).toEqual({});
    expect(badArrival({ ...came, qty: '', paid: '20' }, box)).toEqual({ qty: true });
  });
});

it('what is still to come goes first', () => {
  const all = ['received', 'pending', 'cancelled', 'pending'].map((status, n) => ({
    id: String(n),
    status,
  })) as PurchaseOrder[];
  expect(orderList(all).map((o) => o.id)).toEqual(['1', '3', '0', '2']);
});

describe('what somebody else did meanwhile', () => {
  const order = (more: Partial<PurchaseOrderLine>, status = 'pending') =>
    ({ status, lines: [line(more)] }) as PurchaseOrder;

  it('of an order: what came, what was taken back, or that it was cancelled', () => {
    expect(cameMeanwhile(order({}), order({}))).toBeNull();
    const some = order({ received_base: decimal('12') });
    expect(cameMeanwhile(order({}), some)).toBe('Mientras tanto llegó: 12 pza de Limón.');
    expect(cameMeanwhile(some, order({}))).toBe('Mientras tanto se quitó: 12 pza de Limón.');
    expect(cameMeanwhile(order({}), order({}, 'cancelled'))).toBe(
      'Mientras tanto se canceló este pedido.',
    );
  });

  it('of what is being ordered: only that counts', () => {
    const limes = [item('limon', 'pza')];
    const was = new Map([['limon', 5_000_000n]]);
    expect(askedMeanwhile(was, new Map([...was, ['sal', 1n]]), limes)).toBeNull();
    expect(askedMeanwhile(was, new Map([['limon', 8_000_000n]]), limes)).toBe(
      'Mientras tanto se pidió: 3 pza de limon.',
    );
    expect(askedMeanwhile(was, new Map(), limes)).toBe(
      'Mientras tanto llegó o se canceló: 5 pza de limon.',
    );
  });
});
