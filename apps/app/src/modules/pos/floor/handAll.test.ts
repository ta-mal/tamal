import { describe, expect, it } from 'vitest';
import type { Order } from '@tamal/api-client';
import { PosError } from '../../../local/orderDocs';
import { id } from '../../../local/fixtures.testing';
import { S } from '../../../strings';
import { handOverAll, undoFailure } from './handAll';

/**
 * #1718 "pasar-todas": what the floor shows after every table of a waiter goes to another, and
 * after its Deshacer. The floor's `say` clears the error line, as the real one does, so a table
 * that did not move must be said after the toast (review round 1).
 */
const D = S.pos.floor.done;
const ANA = id(315);
const BETO = id(316);
const order = (n: number): Order => ({ id: id(900 + n), assigned_to: ANA }) as unknown as Order;

function floor(orders: Order[], failOn: ReadonlySet<string> = new Set()) {
  const state = new Map(orders.map((o) => [o.id, { ...o }]));
  let failure: string | null = null;
  let toast: { text: string; undo: () => Promise<void> } | null = null;
  let closed = false;
  return {
    deps: {
      current: () => [...state.values()],
      changeWaiter: (orderId: string, staffId: string) => {
        if (failOn.has(orderId)) return Promise.reject(new PosError('not_open', 'cerrada'));
        const o = state.get(orderId);
        if (o !== undefined) state.set(orderId, { ...o, assigned_to: staffId });
        return Promise.resolve();
      },
      say: (next: { text: string; undo: () => Promise<void> }) => {
        failure = null;
        toast = next;
      },
      setFailure: (text: string | null) => {
        failure = text;
      },
      close: () => {
        closed = true;
      },
    },
    state,
    failure: () => failure,
    toast: () => toast,
    closed: () => closed,
  };
}

describe('"Pasar todas sus mesas a…" on the floor (#1718)', () => {
  it('hands every one over and the toast counts them', async () => {
    const f = floor([order(1), order(2), order(3)]);
    await handOverAll(f.deps, [order(1), order(2), order(3)], BETO, 'Beto');
    expect([...f.state.values()].map((o) => o.assigned_to)).toEqual([BETO, BETO, BETO]);
    expect(f.toast()?.text).toBe(D.handedAll(3, 'Beto'));
    expect(f.failure()).toBeNull();
    expect(f.closed()).toBe(true);
  });

  it('#1806: the toast says whose the next tips are, or that a manager must confirm', async () => {
    const f = floor([order(1), order(2)]);
    await handOverAll(f.deps, [order(1), order(2)], BETO, 'Beto');
    expect(f.toast()?.text).toBe(
      '2 mesas pasaron a Beto. Las propinas que se cobren desde ahora serán de Beto.',
    );
    // the floor's copy of Mesa 2 got a hand-over the server marked since the sheet opened: the
    // check reads the order as it is now, before the change, never the sheet's stale copy
    const marked = { ...order(2), events: [{ unproven: true }] } as unknown as Order;
    const g = floor([order(1), marked]);
    const seen: (string | undefined)[] = [];
    const counts = (each: Order, to: string) => {
      seen.push(each.assigned_to);
      return to === BETO && (each.events ?? []).length === 0;
    };
    await handOverAll({ ...g.deps, counts }, [order(1), order(2)], BETO, 'Beto');
    expect(seen).toEqual([ANA, ANA]);
    expect(g.toast()?.text).toBe(
      '2 mesas pasaron a Beto. Las propinas de alguna siguen siendo de quien la atendía.',
    );
  });

  it('says a table that did not move, after the toast', async () => {
    const f = floor([order(1), order(2), order(3)], new Set([id(902)]));
    await handOverAll(f.deps, [order(1), order(2), order(3)], BETO, 'Beto');
    expect(f.toast()?.text).toBe(D.handedAll(2, 'Beto'));
    expect(f.failure()).toMatch(/^1 mesa no se pasó: /);
    expect(f.state.get(id(902))?.assigned_to).toBe(ANA);
  });

  it('leaves an order another tablet took from her meanwhile', async () => {
    const f = floor([order(1), { ...order(2), assigned_to: id(317) }]);
    await handOverAll(f.deps, [order(1), order(2)], BETO, 'Beto');
    expect(f.state.get(id(902))?.assigned_to).toBe(id(317));
    expect(f.toast()?.text).toBe(D.handedAll(1, 'Beto'));
  });

  it('Deshacer hands back each one still with Beto and says the ones it could not', async () => {
    const f = floor([order(1), order(2), order(3)]);
    await handOverAll(f.deps, [order(1), order(2), order(3)], BETO, 'Beto');
    const o3 = f.state.get(id(903));
    if (o3 !== undefined) f.state.set(id(903), { ...o3, assigned_to: id(317) });
    const undo = f.toast()?.undo ?? (() => Promise.resolve());
    const error = await undo().then(
      () => null,
      (e: unknown) => e,
    );
    expect([...f.state.values()].map((o) => o.assigned_to)).toEqual([ANA, ANA, id(317)]);
    expect(undoFailure(error)).toBe(D.undonePart(2, 1));
  });

  it('names only the saves that failed, not a table another tablet took', async () => {
    const taken = { ...order(3), assigned_to: id(317) };
    const f = floor([order(1), order(2), taken], new Set([id(902)]));
    await handOverAll(f.deps, [order(1), order(2), order(3)], BETO, 'Beto');
    expect(f.toast()?.text).toBe(D.handedAll(1, 'Beto'));
    expect(f.failure()).toMatch(/^1 mesa no se pasó: /);
  });

  it('with every table taken by another tablet first, the floor says none moved', async () => {
    const f = floor([{ ...order(1), assigned_to: id(317) }]);
    await handOverAll(f.deps, [order(1)], BETO, 'Beto');
    expect(f.toast()).toBeNull();
    expect(f.closed()).toBe(true);
    expect(f.failure()).toBe(D.handedNone);
  });

  it('a Deshacer that gave back some says how many in plain words', () => {
    expect(D.undonePart(2, 1)).toBe('Se regresaron 2 mesas; 1 no se pudo regresar.');
    expect(D.undonePart(1, 2)).toBe('Se regresó 1 mesa; 2 no se pudieron regresar.');
  });

  it('with nothing moved because the save failed, the sheet gets the save’s error', async () => {
    const f = floor([order(1)], new Set([id(901)]));
    await expect(handOverAll(f.deps, [order(1)], BETO, 'Beto')).rejects.toBeInstanceOf(PosError);
    expect(f.closed()).toBe(false);
  });
});
