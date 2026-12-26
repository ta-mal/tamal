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
 * its own (no paper, or a printer that does not answer while the Wi-Fi works) is still said.
 */
const store = vi.hoisted(() => {
  const state = {
    stations: [['Cocina', 'offline']] as [string, string][],
    offline: 'network' as 'network' | 'server' | null,
  };
  const commands = {
    sendOrder: () =>
      Promise.resolve({
        sent: [],
        failed: [],
        unprinted: state.stations.map(([stationName, reason], n) => ({
          stationId: `s${String(n)}`,
          stationName,
          reason,
          lineIds: [`l${String(n)}`],
        })),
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

async function send() {
  screen().send();
  await settle();
  return screen().sendNote;
}

beforeEach(() => {
  mount();
  store.state.stations = [['Cocina', 'offline']];
  store.state.offline = 'network';
});

describe('Enviar with no internet (TM-1563)', () => {
  it('says the order is kept here and goes up by itself, and does not blame the printer', async () => {
    const note = await send();
    expect(note?.lead).toBe(S.pos.ticket.offlineSaved);
    expect(note?.brief).toBe(S.pos.ticket.offlineBrief);
    expect(words().toLowerCase()).not.toContain('impresora no responde');
    expect(words()).not.toContain(S.pos.ticket.unprintedBrief);
    expect(note?.tail).toBe(S.pos.ticket.offlineTail('cocina'));
    // TM-1568: no red box and no "Reimprimir" beside it: with no network the printer is out of
    // reach, a tap would fail the same way. The order's own "Reimprimir comanda" stays for later.
    expect(note?.tone).toBe('warn');
    expect(note?.items?.map((i) => i.reprint)).toEqual([false]);
  });

  it('a phone with no printer of its own: yellow, no "Reimprimir" either (TM-1568)', async () => {
    store.state.stations = [
      ['Cocina', 'no_printer'],
      ['Barra', 'offline'],
    ];
    const note = await send();
    expect(note?.tone).toBe('warn');
    expect(note?.items?.map((i) => i.reprint)).toEqual([false, false]);
  });

  it('a printer fault of its own is said apart from the connection', async () => {
    store.state.stations = [['Cocina', 'paper_out']];
    const note = await send();
    expect(note?.lead).toBe(S.pos.ticket.offlineSaved);
    expect(note?.tail).toContain('Se acabó el papel.');
    expect(note?.tail).toContain(S.pos.ticket.offlineTail('cocina'));
    // A printer it can reach and fix: red, with its "Reimprimir".
    expect(note?.tone).toBe('bad');
    expect(note?.items?.map((i) => i.reprint)).toEqual([true]);
  });

  it('one station cut off and one out of paper: the paper is said on its own station', async () => {
    store.state.stations = [
      ['Cocina', 'offline'],
      ['Barra', 'paper_out'],
    ];
    const note = await send();
    const why = Object.fromEntries((note?.items ?? []).map((i) => [i.stationName, i.why]));
    expect(why).toEqual({ Cocina: undefined, Barra: 'Se acabó el papel.' });
    // Only the printer it can reach keeps its "Reimprimir"; the note stays red for it.
    expect(note?.items?.map((i) => i.reprint)).toEqual([false, true]);
    expect(note?.tone).toBe('bad');
    expect(note?.tail).toBe(S.pos.ticket.offlineTail('cocina y barra'));
  });

  it('the Wi-Fi works but the server does not answer: a printer that does not answer is the printer', async () => {
    store.state.offline = 'server';
    const note = await send();
    expect(note?.lead).toBe(S.pos.ticket.offlineSaved);
    expect(note?.tail).toContain('La impresora no responde.');
    expect(note?.tone).toBe('bad');
    expect(note?.items?.map((i) => i.reprint)).toEqual([true]);
  });

  it('with internet the note is the printer’s, as before', async () => {
    store.state.offline = null;
    const note = await send();
    expect(note?.lead).toBeUndefined();
    expect(note?.brief).toBe(S.pos.ticket.unprintedBrief);
    expect(note?.tail).toContain('La impresora no responde.');
  });
});
