import type { Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '../../strings';
import { useFloorBill } from './floor/useFloorBill';
import { mount, render } from './order/hookHarness.testing';
import { failedSendNote, type OrderTarget, useOrderActions } from './useOrderActions';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./order/hookHarness.testing')).hooks,
}));

/**
 * TM-1568: a reprint, a cancellation copy or the bill tapped with no network at all. A printer on
 * the restaurant's Wi-Fi is out of reach for the same reason the internet is: the words say so
 * (yellow, as the "Sin internet" chip) and never send the waiter to check the printer. With a
 * Wi-Fi that only lacks the server, or a fault of the printer's own, the words stay the printer's.
 */
const store = vi.hoisted(() => {
  const state = {
    reason: 'offline',
    offline: 'network' as 'network' | 'server' | null,
  };
  const fail = () => Promise.resolve({ ok: false as const, reason: state.reason });
  const commands = {
    sendOrder: () =>
      Promise.resolve({
        sent: [],
        failed: [],
        unprinted: [{ stationId: 's0', stationName: 'Cocina', reason: 'offline', lineIds: ['l0'] }],
      }),
    reprintKitchen: fail,
    reprintVoid: fail,
    printBill: fail,
    billShown: () => Promise.resolve(),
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

async function after(tap: () => void) {
  tap();
  await settle();
  return screen().sendNote;
}

beforeEach(() => {
  mount();
  store.state.reason = 'offline';
  store.state.offline = 'network';
});

describe('a reprint with no network (TM-1568)', () => {
  it('"Reimprimir comanda" says the internet is out, not the printer', async () => {
    const note = await after(() => {
      screen().reprintKitchen('s1', 'Cocina');
    });
    expect(note).toEqual({ tone: 'warn', text: S.pos.ticket.reprintOffline('Cocina') });
    expect(note?.text.toLowerCase()).not.toContain('revisa la impresora');
  });

  it('"Reimprimir cancelación" says the same', async () => {
    const note = await after(() => {
      screen().reprintVoid('s1', 'Barra');
    });
    expect(note).toEqual({ tone: 'warn', text: S.pos.ticket.voidOffline('Barra') });
  });

  it('the bill says the same, and that it is on the screen', async () => {
    const note = await after(() => {
      screen().printBill();
    });
    expect(note).toEqual({ tone: 'warn', text: S.pos.ticket.billOffline });
  });

  it('out of paper is still the printer, with or without network', async () => {
    store.state.reason = 'paper_out';
    const note = await after(() => {
      screen().reprintKitchen('s1', 'Cocina');
    });
    expect(note?.tone).toBe('bad');
    expect(note?.text).toBe(S.pos.ticket.reprintFailed('Cocina', 'se acabó el papel.'));
  });

  it('under the yellow note of an offline Enviar, a reprint out of paper turns it red', async () => {
    const sent = await after(() => {
      screen().send();
    });
    expect(sent?.tone).toBe('warn');
    store.state.reason = 'paper_out';
    const note = await after(() => {
      screen().reprintKitchen('s0', 'Cocina');
    });
    expect(note?.lead).toBe(S.pos.ticket.reprintFailed('Cocina', 'se acabó el papel.'));
    expect(note?.tone).toBe('bad');
  });

  it('a Wi-Fi with no internet: a printer that does not answer is the printer', async () => {
    store.state.offline = 'server';
    const note = await after(() => {
      screen().reprintKitchen('s1', 'Cocina');
    });
    expect(note?.tone).toBe('bad');
    expect(note?.text).toBe(S.pos.ticket.reprintFailed('Cocina', 'la impresora no responde.'));
  });
});

describe('the bill printed from Mesas with no network (TM-1568)', () => {
  it('says the internet is out, yellow, as on the order screen', async () => {
    const bill = () => render(() => useFloorBill());
    await bill().again('A');
    expect(bill().note).toEqual({ tone: 'warn', text: S.pos.ticket.billOffline });
  });
});

describe('a save that failed after a send, with no network (TM-1568)', () => {
  it('the stations left without a ticket read as kept here, with no red Reimprimir', () => {
    const failure = Object.assign(new Error('No se pudo guardar.'), {
      partial: {
        sent: [],
        failed: [],
        unprinted: [{ stationId: 's1', stationName: 'Cocina', reason: 'offline', lineIds: ['l1'] }],
      },
    });
    const note = failedSendNote(failure);
    expect(note.brief).toBe(S.pos.ticket.offlineBrief);
    expect(note.items?.map((i) => i.reprint)).toEqual([false]);
    expect(note.text.toLowerCase()).not.toContain('impresora no responde');
  });
});
