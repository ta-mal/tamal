import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { maySeeStaffToday, staffTodayText } from './staffToday';

/**
 * #1736 (proposed, recommended default "caja-con-fondo"; waiter loop r33): the tablet asks who
 * works today only for someone the server tells (`tamal_pos_core.staff_today`), tested against the
 * same cases (`packages/api-contracts/vectors/staff_today.json`): only who may reopen.
 */
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/staff_today.json', import.meta.url),
    'utf8',
  ),
) as { cases: { role: string; sees: boolean; permissions: string[] }[] };

describe('who is told who works today is the contract vectors (#1736)', () => {
  it('answers every role as the server does', () => {
    expect(VECTORS.cases.length).toBe(7);
    for (const c of VECTORS.cases) {
      expect({ role: c.role, sees: maySeeStaffToday(c.permissions) }).toEqual({
        role: c.role,
        sees: c.sees,
      });
    }
  });

  it('a cashier is never told; a manager is; nobody named is not', () => {
    const cashier = VECTORS.cases.find((c) => c.role === 'cashier');
    const manager = VECTORS.cases.find((c) => c.role === 'manager');
    expect(maySeeStaffToday(cashier?.permissions ?? ['pos.reopen'])).toBe(false);
    expect(maySeeStaffToday(manager?.permissions ?? [])).toBe(true);
    expect(maySeeStaffToday([])).toBe(false);
  });
});

describe('the row says who, in Spanish', () => {
  it('names them in the order the server gave', () => {
    expect(staffTodayText(['Ana', 'Beto', 'Chuy'])).toBe('Hoy trabajan: Ana, Beto, Chuy');
    expect(staffTodayText(['Ana'])).toBe('Hoy trabaja: Ana');
    expect(staffTodayText([])).toBeNull();
  });
});
