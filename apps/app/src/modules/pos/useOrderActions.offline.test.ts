import type { Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '../../strings';
import { mount, render } from './order/hookHarness.testing';
import { type OrderTarget, useOrderActions } from './useOrderActions';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./order/hookHarness.testing')).hooks,
}));

/**
 * TM-1563: Enviar with no internet. The order is kept on the device and goes up by itself; the
 * note says so first and never blames the printer for the missing connection. A printer fault of
 * its own (no paper) is still said, apart.
 */
const store = vi.hoisted(() => {
  const state = { reason: 'offline', offline: true };
  const commands = {
    sendOrder: () =>
      Promise.resolve({
        sent: [],
        failed: [],
        unprinted: [
          { stationId: 's1', stationName: 'Cocina', reason: state.reason, lineIds: ['l1'] },
        ],
      }),
  };
  return { commands, state };
});

vi.mock('../../local/orderStore', async () => ({
  PosError: (await import('../../local/orderDocs')).PosError,
  useOrderCommands: () => store.commands,
}));
vi.mock('../../local/useStations', () => ({ useStations: () => [] }));
vi.mock('../../local/offlineNow', () => ({ offlineNow: () => store.state.offline }));

const target: OrderTarget = { orderId: 'A', tableId: 'T1' };
const order = { id: 'A', status: 'open', table_id: 'T1', lines: [] } as unknown as Order;
const screen = () => render(() => useOrderActions(target, order, () => undefined));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Everything the note says, as the screen draws it. */
function words(): string {
  const note = screen().sendNote;
  return [
    note?.brief,
    note?.lead,
    note?.text,
    note?.tail,
    ...(note?.items ?? []).flatMap((i) => [i.title, i.why]),
  ]
    .filter((part) => part !== undefined)
    .join(' | ');
}

beforeEach(() => {
  mount();
  store.state.reason = 'offline';
  store.state.offline = true;
});

describe('Enviar with no internet (TM-1563)', () => {
  it('says the order is kept here and goes up by itself, and does not blame the printer', async () => {
    screen().send();
    await settle();
    const note = screen().sendNote;
    expect(note?.lead).toBe(S.pos.ticket.offlineSaved);
    expect(note?.brief).toBe(S.pos.ticket.offlineBrief);
    expect(words().toLowerCase()).not.toContain('impresora no responde');
    expect(words()).not.toContain(S.pos.ticket.unprintedBrief);
    expect(note?.tail).toBe(S.pos.ticket.offlineTail('cocina'));
    // The ticket did not come out: it can still be reprinted once the printer answers.
    expect(note?.items?.map((i) => i.reprint)).toEqual([true]);
  });

  it('a printer fault of its own is said apart from the connection', async () => {
    store.state.reason = 'paper_out';
    screen().send();
    await settle();
    const note = screen().sendNote;
    expect(note?.lead).toBe(S.pos.ticket.offlineSaved);
    expect(note?.tail).toContain('Se acabó el papel.');
    expect(note?.tail).toContain(S.pos.ticket.offlineTail('cocina'));
  });

  it('with internet the note is the printer’s, as before', async () => {
    store.state.offline = false;
    screen().send();
    await settle();
    const note = screen().sendNote;
    expect(note?.lead).toBeUndefined();
    expect(note?.brief).toBe(S.pos.ticket.unprintedBrief);
    expect(note?.tail).toContain('La impresora no responde.');
  });
});
