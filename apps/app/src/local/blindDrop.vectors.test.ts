import { readFileSync } from 'node:fs';
import { type CashMovement, centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { hiddenDropAmounts, maySeeDropAmount } from './blindCount';

/**
 * #1669 (proposed, recommended default "retiro-contado"; keeps design 08 section 6.2's blind
 * count): a drop someone else made in a cashier's drawer shows her no amount until the shift is
 * counted, by the server's own rule (`tamal_pos_core.blind_count.may_see_drop_amount`), tested
 * against the same cases (`packages/api-contracts/vectors/blind_drop.json`).
 */
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/blind_drop.json', import.meta.url),
    'utf8',
  ),
) as {
  cases: { role: string; own: boolean; counted: boolean; sees: boolean; permissions: string[] }[];
  ledgers: {
    name: string;
    viewer: string | null;
    permissions: string[];
    movements: Pick<CashMovement, 'id' | 'kind' | 'reason_code' | 'created_by' | 'corrects_id'>[];
    hidden: string[];
  }[];
};

const BETO = '00000000-0000-4000-8000-000000000302';
const MARISOL = '00000000-0000-4000-8000-000000000301';
const CASHIER = [
  'catalog.read',
  'pos.cash_movement',
  'pos.kitchen',
  'pos.pay',
  'pos.sell',
  'pos.shift',
];
const MANAGER = [...CASHIER, 'pos.reopen'];

const move = (n: number, over: Partial<CashMovement>): CashMovement => ({
  id: `00000000-0000-4000-8000-00000000090${String(n)}`,
  shift_id: '00000000-0000-4000-8000-000000000701',
  kind: 'withdrawal',
  amount: centavos(75000),
  reason_code: 'safe_drop',
  created_at: '2026-12-26T18:00:00Z',
  created_by: MARISOL,
  device_id: '00000000-0000-4000-8000-000000000900',
  flags: [],
  ...over,
});

describe('who sees a drop’s amount is the contract vectors (#1669)', () => {
  it('answers every role, own or not, open and counted, as the server does', () => {
    expect(VECTORS.cases.length).toBe(28);
    for (const c of VECTORS.cases) {
      expect({
        role: c.role,
        own: c.own,
        counted: c.counted,
        sees: maySeeDropAmount(c.permissions, c.counted, c.own),
      }).toEqual({ role: c.role, own: c.own, counted: c.counted, sees: c.sees });
    }
  });

  it('hides the ids of each ledger the server’s `hidden_drop_amounts` hides', () => {
    expect(VECTORS.ledgers.length).toBe(3);
    for (const l of VECTORS.ledgers) {
      const movements = l.movements.map((m, n) => move(n, m));
      expect({
        name: l.name,
        hidden: [...hiddenDropAmounts(movements, l.viewer, l.permissions)].sort(),
      }).toEqual({ name: l.name, hidden: [...l.hidden].sort() });
    }
  });
});

describe('the amounts Caja hides from a cashier (#1669)', () => {
  const managers = move(1, {});
  const fix = move(2, { kind: 'correction', amount: centavos(-5000), corrects_id: managers.id });
  const hers = move(3, { created_by: BETO, amount: centavos(50000) });
  const cashOut = move(4, { kind: 'cash_out', reason_code: 'supplies' });
  const all = [managers, fix, hers, cashOut];

  it('a manager’s drop and its correction, not her own drop nor another movement', () => {
    expect([...hiddenDropAmounts(all, BETO, CASHIER)].sort()).toEqual([managers.id, fix.id].sort());
  });

  it('a manager sees every amount', () => {
    expect(hiddenDropAmounts(all, MARISOL, MANAGER).size).toBe(0);
    expect(hiddenDropAmounts(all, BETO, MANAGER).size).toBe(0);
  });

  it('nobody at the screen sees no one’s drop', () => {
    expect(hiddenDropAmounts([hers], null, CASHIER).has(hers.id)).toBe(true);
  });
});
