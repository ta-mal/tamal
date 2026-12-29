import type { Order, OrderLine, Station } from '@tamal/api-client';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemakeDishInput } from '../../../local/orderStore';
import { ClosedAccount } from './ClosedAccount';
import { ClosedBill } from './ClosedBill';
import { mount, render } from './hookHarness.testing';
import { RemakeSheet } from './RemakeSheet';

/**
 * #2095 (waiter loop r113): "Rehacer" on a closed (paid) bill opens the remake sheet, sends the
 * dish again and says the bill is still paid. Before, the order screen kept the tapped dish in its
 * state but drew the sheet only on an open order, so the tap did nothing.
 */

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hookHarness.testing')).hooks,
}));

const QUESADILLA = { id: 'l2', name: 'Quesadilla', station_id: 'c' } as OrderLine;
const CORONA = { id: 'l4', name: 'Cerveza Corona', station_id: 'b' } as OrderLine;
const STATIONS = [
  { id: 'c', name: 'Cocina', kind: 'kitchen' },
  { id: 'b', name: 'Barra', kind: 'bar' },
] as Station[];
const sent: [OrderLine, RemakeDishInput][] = [];
let answer: Promise<string | null> = Promise.resolve(null);

/** A closed bill that still owes `due` centavos (0: paid in full). */
const closedOwing = (due: number) =>
  ({
    id: 'o1',
    status: 'closed',
    totals: { due },
    lines: [],
    payments: [],
    events: [],
  }) as unknown as Order;
let order = closedOwing(0);

const props = (remake: boolean) => ({
  order,
  names: {},
  onReopen: () => undefined,
  quickNotes: ['Bien caliente'],
  stations: STATIONS,
  remake: remake
    ? (line: OrderLine, input: RemakeDishInput) => {
        sent.push([line, input]);
        return answer;
      }
    : null,
});

const screen = (remake = true) => render(() => ClosedBill(props(remake)));

type Found = ReactElement<Record<string, unknown>>;

/** Every element of `type` in the tree the component drew (its own children, not theirs). */
function all(node: ReactNode, type: unknown): Found[] {
  if (Array.isArray(node)) return node.flatMap((each: ReactNode) => all(each, type));
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  const own = node.type === type ? [node as Found] : [];
  return [...own, ...all(node.props.children, type)];
}

const account = (tree: ReactNode): Found => {
  const [found] = all(tree, ClosedAccount);
  if (found === undefined) throw new Error('no closed account drawn');
  return found;
};

const tapRehacer = (line: OrderLine) => {
  (account(screen()).props.onRemake as (line: OrderLine) => void)(line);
};

beforeEach(() => {
  mount();
  sent.length = 0;
  answer = Promise.resolve(null);
  order = closedOwing(0);
});

describe('"Rehacer" on a closed bill (#2095)', () => {
  it('a tap on "Rehacer" opens the remake sheet for that dish', () => {
    expect(all(screen(), RemakeSheet)).toHaveLength(0);
    tapRehacer(QUESADILLA);
    const [sheet] = all(screen(), RemakeSheet);
    expect(sheet?.props.line).toBe(QUESADILLA);
    expect(sheet?.props.stations).toBe(STATIONS);
    expect(sheet?.props.quickNotes).toEqual(['Bien caliente']);
  });

  it('"Enviar a cocina" sends the remake, closes the sheet and says the bill is still paid', async () => {
    tapRehacer(QUESADILLA);
    const [sheet] = all(screen(), RemakeSheet);
    const input = { note: 'Bien caliente', reasonCode: 'cliente' };
    await (sheet?.props.onConfirm as (input: RemakeDishInput) => Promise<void>)(input);
    expect(sent).toEqual([[QUESADILLA, input]]);
    const after = screen();
    expect(all(after, RemakeSheet)).toHaveLength(0);
    expect(account(after).props.remakeNote).toEqual({
      bad: false,
      text: 'Se mandó a cocina otra vez. La cuenta sigue pagada.',
    });
  });

  it('a drink made at the bar names the bar', async () => {
    tapRehacer(CORONA);
    const [sheet] = all(screen(), RemakeSheet);
    await (sheet?.props.onConfirm as (input: RemakeDishInput) => Promise<void>)({
      note: null,
      reasonCode: null,
    });
    expect(account(screen()).props.remakeNote).toEqual({
      bad: false,
      text: 'Se mandó a Barra otra vez. La cuenta sigue pagada.',
    });
  });

  it('a closed bill that still owes (#1988, "Falta cobrar") is not called paid', async () => {
    order = closedOwing(8500);
    tapRehacer(QUESADILLA);
    const [sheet] = all(screen(), RemakeSheet);
    await (sheet?.props.onConfirm as (input: RemakeDishInput) => Promise<void>)({
      note: null,
      reasonCode: null,
    });
    expect(account(screen()).props.remakeNote).toEqual({
      bad: false,
      text: 'Se mandó a cocina otra vez.',
    });
  });

  it('a ticket that did not come out is said, as a problem', async () => {
    answer = Promise.resolve('El rehacer quedó guardado, pero no salió el ticket. Avisa a cocina.');
    tapRehacer(QUESADILLA);
    const [sheet] = all(screen(), RemakeSheet);
    await (sheet?.props.onConfirm as (input: RemakeDishInput) => Promise<void>)({
      note: null,
      reasonCode: null,
    });
    expect(account(screen()).props.remakeNote).toEqual({
      bad: true,
      text: 'El rehacer quedó guardado, pero no salió el ticket. Avisa a cocina.',
    });
  });

  it('a remake the tablet refused keeps the sheet open (it says why) and says nothing else', async () => {
    answer = Promise.reject(new Error('refused'));
    tapRehacer(QUESADILLA);
    const [sheet] = all(screen(), RemakeSheet);
    await expect(
      (sheet?.props.onConfirm as (input: RemakeDishInput) => Promise<void>)({
        note: null,
        reasonCode: null,
      }),
    ).rejects.toThrow('refused');
    const after = screen();
    expect(all(after, RemakeSheet)).toHaveLength(1);
    expect(account(after).props.remakeNote ?? null).toBeNull();
  });

  it('closing the sheet sends nothing; a person who may not sell gets no "Rehacer"', () => {
    tapRehacer(QUESADILLA);
    const [sheet] = all(screen(), RemakeSheet);
    (sheet?.props.onClose as () => void)();
    expect(all(screen(), RemakeSheet)).toHaveLength(0);
    expect(sent).toEqual([]);
    mount();
    expect(account(screen(false)).props.onRemake).toBeUndefined();
  });
});
