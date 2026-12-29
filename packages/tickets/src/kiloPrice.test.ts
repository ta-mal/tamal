import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { kiloPriceText } from './index';
import { SAMPLE_TICKETS } from './samples';

/**
 * TM-2102 (proposed, recommended default, waiter loop r115): a dish sold by weight prints its
 * price per kilo under the line, on the bill and on the kitchen ticket, so "35 kg" for "0.35"
 * can be caught against the menu's price.
 */
const printed = (id: 'bill' | 'kitchen'): string[] =>
  ticketToText(composeTicket(SAMPLE_TICKETS[id](), { columns: 48, codePage: 'cp850' }));

describe('the price per kilo of a weighed dish (TM-2102)', () => {
  it('prints "$320.00 por kilo" under "0.75 kg Carnitas por kilo" on the bill', () => {
    const lines = printed('bill');
    const at = lines.findIndex((each) => each.startsWith('0.75 kg Carnitas por kilo'));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines[at]).toMatch(/\$240\.00$/);
    expect(lines[at + 1]?.trim()).toBe('$320.00 por kilo');
  });

  it('and on the kitchen ticket, under the weight', () => {
    const lines = printed('kitchen');
    const at = lines.findIndex((each) => each.startsWith('0.75 kg Carnitas por kilo'));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines[at + 1]?.trim()).toBe('$320.00 por kilo');
  });

  it('a counted dish has no price per kilo', () => {
    expect(printed('bill').filter((each) => each.includes('por kilo'))).toHaveLength(2);
    const count = { qty: '2', menu_item_id: 'gringa', price: 6500 } as const;
    expect(kiloPriceText(count as never)).toBeNull();
    expect(kiloPriceText(count as never, new Set(['gringa']))).toBe('$65.00');
    expect(kiloPriceText({ ...count, qty: '0.350', price: 48000 } as never)).toBe('$480.00');
  });

  it('counts the paid options per kilo, so weight times it is the line (review round 1)', () => {
    const kilo = { qty: '0.500', menu_item_id: 'arrachera', price: 48000, sold_by_weight: true };
    const options = [
      { price_delta: 5000, qty: 1 },
      { price_delta: 1000, qty: 2 },
      { price_delta: -500 },
      { price_delta: 0 },
    ];
    expect(kiloPriceText({ ...kilo, modifiers: options } as never)).toBe('$545.00');
  });
});
