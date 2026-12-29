import type { OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { kitchenLineView } from './kitchenDocs';

/**
 * #1905 (waiter loop r70): Cocina reads an option taken twice as it reads a dish, the count
 * first: "2 Paquete" with "+ 2 Pastor" under it, never "2 x Pastor".
 */

const line = {
  id: 'l1',
  menu_item_id: 'paquete',
  name: 'Paquete 2 tacos + agua',
  qty: '1',
  price: 9900,
  modifiers: [
    { group_id: 'tacos', option_id: 'pastor', name: 'Pastor', price_delta: 0, qty: 2 },
    { group_id: 'agua', option_id: 'horchata', name: 'Horchata', price_delta: 0, qty: 1 },
  ],
} as unknown as OrderLine;

describe('an option taken twice on the Cocina ticket (#1905)', () => {
  it('reads "2 Pastor", and an option taken once only its name', () => {
    expect(kitchenLineView(line, new Set()).modifiers).toEqual(['2 Pastor', 'Horchata']);
  });
});
