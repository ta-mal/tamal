import type { Order, OrderLine } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PosError } from '../../local/orderDocs';
import { S } from '../../strings';
import { mount, render } from './order/hookHarness.testing';
import { type OrderTarget, useOrderActions } from './useOrderActions';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./order/hookHarness.testing')).hooks,
}));

/**
 * TM-2117 (waiter loop r120): a refusal's red banner went on standing next to "Descuento quitado."
 * after the waiter did what it asked. A change that goes through clears it.
 */
const line = {
  id: 'L1',
  name: 'Tacos',
  menu_item_id: 'tacos',
  qty: '1',
  price: 6500,
  modifiers: [],
  sent_at: null,
  void: null,
  superseded_by: null,
  created_at: '2026-12-29T19:00:00.000Z',
  discount: { kind: 'percent', percent: '20', reason_code: 'promo' },
} as unknown as OrderLine;
const bill = { id: 'O1', status: 'open', table_id: 'T1', lines: [line] } as unknown as Order;
const commands = vi.hoisted(() => ({
  replaceDish: () => Promise.reject(new Error('set in the test')),
  removeLineDiscount: () => Promise.resolve({}),
}));

vi.mock('../../local/orderStore', async () => ({
  PosError: (await import('../../local/orderDocs')).PosError,
  useOrderCommands: () => commands,
}));
vi.mock('../../local/useStations', () => ({ useStations: () => [] }));

const target: OrderTarget = { orderId: 'O1', tableId: 'T1' };
const screen = () => render(() => useOrderActions(target, bill, () => undefined));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mount();
});

describe('the red banner of a refused change (TM-2117)', () => {
  it('clears once the discount is taken off', async () => {
    commands.replaceDish = () => Promise.reject(new PosError('line_discounted', 'refused'));
    commands.removeLineDiscount = () => Promise.resolve(bill);
    const rowKey = 'L1';
    screen().replace(rowKey, {
      options: [],
      note: null,
      allergy: null,
      seat: null,
      qty: 2,
    });
    await settle();
    expect(screen().error).toBe(S.pos.errors.line_discounted);
    await screen().removeDiscount(line);
    await settle();
    expect(screen().error).toBeNull();
  });
});
