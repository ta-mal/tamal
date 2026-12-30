import type { MenuItem, ModifierGroup, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ItemSheet } from './ItemSheet';
import { rulesOf } from './modifiers';

/**
 * TM-2117 (proposed, recommended default, waiter loop r120): Cambiar on a dish with a discount
 * says so at the top of the sheet, before the waiter changes anything, and the sheet opens on
 * "Guardar" (the price has not moved yet: no PIN to ask).
 */
const tortilla = {
  id: 'tortilla',
  name: 'Tortilla',
  min_select: 1,
  max_select: 1,
  options: [
    { id: 'harina', name: 'Harina', price_delta: 500, sort_order: 0 },
    { id: 'maiz', name: 'Maíz', price_delta: 0, sort_order: 1 },
  ],
} as unknown as ModifierGroup;
const tacos = {
  id: 'tacos',
  name: 'Tacos al pastor (orden de 3)',
  category_id: 'c',
  price: 6500,
  modifier_group_ids: ['tortilla'],
} as unknown as MenuItem;
const harina = {
  id: 'l1',
  menu_item_id: 'tacos',
  name: 'Tacos al pastor (orden de 3)',
  qty: '1',
  price: 6500,
  modifiers: [{ group_id: 'tortilla', option_id: 'harina', name: 'Harina', price_delta: 500 }],
} as unknown as OrderLine;

const html = (line: OrderLine) =>
  renderToStaticMarkup(
    <ItemSheet
      target={{ item: tacos, rules: rulesOf(tacos, { tortilla }), editing: { rowKey: 'r1', line } }}
      quickNotes={[]}
      discountReasons={{ promo: 'Promoción' }}
      onSubmit={() => undefined}
      onRemove={() => undefined}
      onClose={() => undefined}
    />,
  );

const off = (discount: object) => ({ ...harina, discount }) as unknown as OrderLine;

describe('Cambiar on a dish with a discount (TM-2117)', () => {
  it('says the percent and the reason at the top', () => {
    const markup = html(off({ kind: 'percent', percent: '20', reason_code: 'promo' }));
    expect(markup).toContain('Tiene 20 % de descuento (Promoción)');
    expect(markup).toContain('Guardar');
    expect(markup).not.toContain('Pedir PIN de gerente');
  });

  it('says an amount in pesos, and a courtesy as such', () => {
    expect(html(off({ kind: 'amount', amount: 1000, reason_code: 'promo' }))).toContain(
      'Tiene $10.00 de descuento (Promoción)',
    );
    expect(html(off({ kind: 'courtesy', reason_code: 'promo' }))).toContain(
      'Es cortesía (Promoción)',
    );
  });

  it('says nothing on a dish with no discount', () => {
    expect(html(harina)).not.toContain('de descuento');
  });
});
