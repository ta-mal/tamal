import type { Order } from '@tamal/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { S } from '../../strings';
import { mount, render } from './order/hookHarness.testing';
import { failedSendNote, type OrderTarget, useOrderActions } from './useOrderActions';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./order/hookHarness.testing')).hooks,
}));

/** The order commands: `sendOrder` fails the way a save that failed half-way does (#1148). */
const store = vi.hoisted(() => {
  const state = { failure: new Error('unset'), confirmed: 0 };
  const commands = {
    sendOrder: () => Promise.reject(state.failure),
    confirmSent: () => {
      state.confirmed += 1;
      return Promise.resolve();
    },
  };
  return { commands, state };
});

vi.mock('../../local/orderStore', async () => ({
  PosError: (await import('../../local/orderDocs')).PosError,
  useOrderCommands: () => store.commands,
}));
vi.mock('../../local/useStations', () => ({ useStations: () => [] }));

const target: OrderTarget = { orderId: 'A', tableId: 'T1' };
const order = { id: 'A', status: 'open', table_id: 'T1', lines: [] } as unknown as Order;
const onSent = vi.fn();
const screen = () =>
  render(() => useOrderActions(target, order, () => undefined, undefined, onSent));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A save that failed after the other stations were done, with what they did. */
function failedHalfWay(partial: { sent?: unknown[]; failed?: unknown[]; unprinted?: unknown[] }) {
  return Object.assign(new Error('disk full'), {
    partial: { sent: [], failed: [], unprinted: [], ...partial },
  });
}

beforeEach(() => {
  mount();
  store.state.confirmed = 0;
  onSent.mockReset();
});

describe('Enviar whose save fails half-way (#1148)', () => {
  it('shows the error above the stations sent without a ticket', async () => {
    store.state.failure = failedHalfWay({
      unprinted: [{ stationId: 's1', stationName: 'Cocina', reason: 'paper_out', lineIds: ['l1'] }],
    });
    screen().send();
    await settle();
    const note = screen().sendNote;
    // The entries are what the screen draws: the error must be its lead line, not only `text`.
    expect(note?.items?.map((i) => i.stationName)).toEqual(['Cocina']);
    expect(note?.lead).toBe(S.pos.errors.unknown);
  });

  it('asks about a ticket that may have come out, and never sends the waiter to Mesas', async () => {
    const maybe = { stationId: 's2', stationName: 'Barra', reason: 'timeout', lineIds: ['l2'] };
    store.state.failure = failedHalfWay({
      sent: [{ stationName: 'Cocina', lines: 1 }],
      failed: [maybe],
    });
    screen().send();
    await settle();
    const shown = screen();
    expect(shown.unsure).toEqual([maybe]);
    expect(shown.sendNote).toEqual({ tone: 'bad', text: S.pos.errors.unknown });
    // "Sí, salió": the question is answered, but a dish was not saved, so the order stays.
    shown.confirmUnsure();
    await settle();
    expect(store.state.confirmed).toBe(1);
    expect(screen().unsure).toEqual([]);
    expect(onSent).not.toHaveBeenCalled();
  });

  it('says only the error when no station was sent without a ticket', () => {
    const failure = failedHalfWay({
      failed: [{ stationId: 's3', stationName: 'Barra', reason: 'timeout', lineIds: ['l3'] }],
    });
    expect(failedSendNote(failure)).toEqual({ tone: 'bad', text: S.pos.errors.unknown });
  });

  it('keeps the error and its entries when the question about a ticket is dismissed (#1195)', async () => {
    const maybe = { stationId: 's2', stationName: 'Barra', reason: 'timeout', lineIds: ['l2'] };
    store.state.failure = failedHalfWay({
      failed: [maybe],
      unprinted: [{ stationId: 's1', stationName: 'Cocina', reason: 'paper_out', lineIds: ['l1'] }],
    });
    screen().send();
    await settle();
    screen().dismissUnsure();
    const note = screen().sendNote;
    expect(note?.lead).toBe(S.pos.errors.unknown);
    expect(note?.items?.map((i) => i.stationName).sort()).toEqual(['Barra', 'Cocina']);
  });
});
