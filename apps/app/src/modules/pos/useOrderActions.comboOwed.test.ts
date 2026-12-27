import type { Order, Station } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, render } from './order/hookHarness.testing';
import { type OrderTarget, useOrderActions } from './useOrderActions';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./order/hookHarness.testing')).hooks,
}));

/**
 * #1725 (review round 3): a sent combo whose drink's ticket at Barra timed out still owes Barra.
 * When every unsent dish stays (sold out, or held back), Enviar still sends the drink.
 */
const COCINA = '00000000-0000-4000-8000-000000000700';
const BARRA = '00000000-0000-4000-8000-000000000701';
const store = vi.hoisted(() => {
  const state = { sent: [] as { orderId: string; only: readonly string[] | undefined }[] };
  const commands = {
    sendOrder: (orderId: string, only?: readonly string[]) => {
      state.sent.push({ orderId, only });
      return Promise.resolve({ sent: [{ stationName: 'Barra' }], failed: [], unprinted: [] });
    },
  };
  return { commands, state };
});

vi.mock('../../local/orderStore', async () => ({
  PosError: (await import('../../local/orderDocs')).PosError,
  useOrderCommands: () => store.commands,
}));
vi.mock('../../local/useStations', () => ({
  useStations: (): Station[] =>
    [
      { id: '00000000-0000-4000-8000-000000000700', name: 'Cocina', kind: 'kitchen' },
      { id: '00000000-0000-4000-8000-000000000701', name: 'Barra', kind: 'bar' },
    ] as Station[],
}));

const target: OrderTarget = { orderId: 'A', tableId: 'T1' };
const bill = {
  id: 'A',
  status: 'open',
  table_id: 'T1',
  lines: [
    {
      id: 'combo',
      name: 'Menú infantil',
      qty: '1',
      menu_item_id: 'm-combo',
      station_id: COCINA,
      sent_at: '2026-12-27T18:00:00Z',
      modifiers: [{ name: 'Agua de jamaica', station_id: BARRA }],
    },
    { id: 'flan', name: 'Flan', qty: '1', menu_item_id: 'm-flan', sent_at: null },
  ],
  events: [
    {
      id: 'e1',
      kind: 'sent',
      at: '2026-12-27T18:00:00Z',
      data: { station_id: COCINA, line_ids: ['combo'] },
    },
  ],
} as unknown as Order;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  mount();
  store.state.sent = [];
});

describe('Enviar with a combo part still owed (#1725)', () => {
  it('sends the drink when the only unsent dish ran out', async () => {
    const screen = () => render(() => useOrderActions(target, bill, () => undefined));
    screen();
    screen().send(new Set(['flan']));
    await settle();
    expect(store.state.sent).toEqual([{ orderId: 'A', only: ['combo'] }]);
  });

  it('a plain Enviar sends the drink and keeps a dish “En espera” back (#1714)', async () => {
    const held = {
      ...bill,
      lines: bill.lines?.map((line) => (line.id === 'flan' ? { ...line, held: true } : line)),
    } as Order;
    const screen = () => render(() => useOrderActions(target, held, () => undefined));
    screen();
    screen().send(undefined, 'ready');
    await settle();
    expect(store.state.sent).toEqual([{ orderId: 'A', only: ['combo'] }]);
  });
});
