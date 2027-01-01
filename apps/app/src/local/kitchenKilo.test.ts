import type { OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { kitchenLineView } from './kitchenDocs';

/**
 * TM-2102 (proposed, recommended default, waiter loop r115): the Cocina ticket shows a weighed
 * dish's weight and its price per kilo, as the paper comanda does, so "35 kg" stands out.
 */
const arrachera = {
  id: 'l1',
  menu_item_id: 'arrachera',
  name: 'Arrachera al kilo',
  qty: '0.350',
  price: 48000,
  sold_by_weight: true,
} as unknown as OrderLine;

describe('a weighed dish on the Cocina ticket (TM-2102)', () => {
  it('reads "0.35 kg" with "$480.00" per kilo', () => {
    const view = kitchenLineView(arrachera, new Set());
    expect(view.qty).toBe('0.35 kg');
    expect(view.perKilo).toBe('$480.00');
  });

  it('a counted dish has no price', () => {
    const tacos = { ...arrachera, qty: '2', sold_by_weight: false } as OrderLine;
    expect(kitchenLineView(tacos, new Set()).perKilo).toBeNull();
  });
});
