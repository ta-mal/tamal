import { describe, expect, it } from 'vitest';
import type { Order } from '@tamal/api-client';
import { latestReopenTrail, reopenTrailLine, reopenTrailParts } from './reopenTrail';

// A trail no test expects: if a lookup wrongly gives none, the assertions on it fail.
const NOTHING = { by: null, allowedBy: null, time: '', reason: null, note: null };
const names = { w1: 'Ana', m1: 'Luis', m2: 'Marta' };

const reopened = (over: Record<string, unknown>) => ({
  id: 'e',
  kind: 'reopened',
  at: '2026-12-15T20:05:00.000Z',
  by: 'w1',
  device_id: 'd',
  authorized_by: 'm1',
  authorization_proof: 'p',
  reason_code: 'add_items',
  note: null,
  ...over,
});

const orderOf = (...events: unknown[]) => ({ events }) as unknown as Order;

describe('who reopened a check, who allowed it and why (#174)', () => {
  it('has no trail for an order nobody reopened', () => {
    expect(latestReopenTrail(orderOf({ kind: 'closed', at: 'x' }), names)).toBeNull();
    expect(latestReopenTrail({} as Order, names)).toBeNull();
  });

  it('names the waiter, the manager, the reason label and the note of the latest reopening', () => {
    const order = orderOf(
      reopened({
        id: 'new',
        at: '2026-12-15T21:30:00.000Z',
        reason_code: 'fix_order',
        note: 'Faltó la salsa',
      }),
      reopened({ id: 'old', by: 'm2', authorized_by: 'm2', reason_code: 'other' }),
    );
    const trail = latestReopenTrail(order, names);
    expect(trail).toMatchObject({
      by: 'Ana',
      allowedBy: 'Luis',
      reason: 'Corregir un platillo o una cantidad',
      note: 'Faltó la salsa',
    });
    const line = reopenTrailLine(trail ?? NOTHING);
    expect(line).toContain('Reabierta por Ana');
    expect(line).toContain('Autorizó Luis');
    expect(line).toContain('Motivo: Corregir un platillo o una cantidad');
    expect(line).toContain('Faltó la salsa');
    // The detail sheet lists the same pieces, one per row, in the same order (#174).
    const parts = reopenTrailParts(trail ?? NOTHING);
    expect(parts.slice(1)).toEqual([
      'Autorizó Luis',
      'Motivo: Corregir un platillo o una cantidad',
      'Faltó la salsa',
    ]);
    expect(parts.join(' · ')).toBe(line);
  });

  it('never shows an internal reason code to the waiter (#1319)', () => {
    const undone = latestReopenTrail(
      orderOf(reopened({ reason_code: 'undo_charge', authorized_by: null })),
      names,
    );
    expect(undone?.reason).toBe('Cobro deshecho');
    expect(reopenTrailLine(undone ?? NOTHING)).not.toContain('undo_charge');
    const odd = latestReopenTrail(orderOf(reopened({ reason_code: 'some_new_code' })), names);
    expect(odd?.reason).toBe('Otro motivo');
  });

  it('still says what it knows when a name is unknown to this tablet', () => {
    const trail = latestReopenTrail(orderOf(reopened({ by: 'zz', authorized_by: 'yy' })), names);
    expect(trail).toMatchObject({ by: null, allowedBy: null });
    expect(reopenTrailLine(trail ?? NOTHING)).toMatch(/^Reabierta a las /);
  });
});
