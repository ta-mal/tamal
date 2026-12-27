import { readFileSync } from 'node:fs';
import type { CashMovement, Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, T0 } from './fixtures.testing';
import { expectedCash } from './shiftDocs';
import { expectedCashOf } from './shiftRules';
import { uncountedCorrections } from './uncountedCorrections';

/**
 * #1760 (proposed, recommended default "corrige-su-cajon"): which corrections count in a drawer,
 * read from the shared vectors (`packages/pos-core/tests/vectors/uncounted_corrections.json`,
 * the server's `test_uncounted_corrections_vectors_1760.py`), so Caja's "Efectivo en caja ahora"
 * and the close's "Debía haber" equal the server's corte in every order of arrival.
 */

interface Row {
  n: number;
  kind: CashMovement['kind'];
  amount: number;
  corrects?: number;
  drawer: 'A' | 'B';
  marked?: boolean;
}
interface Case {
  name: string;
  movements: Row[];
  uncounted: Record<string, 'payout' | 'elsewhere'>;
  drawer: number;
  arrivals?: number[][];
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL(
      '../../../../packages/pos-core/tests/vectors/uncounted_corrections.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { float: number; cases: Case[] };

const shift = (n: number, float: number): Shift => ({
  id: id(n),
  location_id: LOCATION_ID,
  device_id: id(n + 200),
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(float),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
});
const A = shift(700, VECTORS.float);
const B = shift(701, 0);

function movement(row: Row): CashMovement {
  const drawer = row.drawer === 'A' ? A : B;
  const payout = row.kind === 'tip_payout';
  return {
    id: id(row.n),
    shift_id: drawer.id,
    kind: row.kind,
    amount: centavos(row.amount),
    reason_code: payout ? 'waiter_card_tips' : 'error_de_captura',
    ...(row.corrects === undefined ? {} : { corrects_id: id(row.corrects) }),
    ...(payout ? { from_staff_id: id(11), covers_payment_ids: [id(8001)] } : {}),
    created_at: T0,
    created_by: id(300),
    device_id: drawer.device_id,
    flags: row.marked === true ? ['tip_amount_mismatch'] : [],
  };
}

const byN = (moves: CashMovement[]): Record<string, string> =>
  Object.fromEntries(
    [...uncountedCorrections(moves.filter((m) => m.shift_id === A.id))].map(([key, why]) => [
      String(Number(key.slice(-12))),
      why,
    ]),
  );
const known = new Map([
  [A.id, A],
  [B.id, B],
]);

describe('which corrections count in a drawer (#1760 vectors)', () => {
  for (const c of VECTORS.cases) {
    it(c.name, () => {
      const moves = c.movements.map(movement);
      expect(byN(moves)).toEqual(c.uncounted);
      expect(byN([...moves].reverse())).toEqual(c.uncounted);
      expect(expectedCashOf(A, [], moves, known, [])).toBe(c.drawer);
      expect(expectedCash(A, [], moves)).toBe(c.drawer);
      for (const arrived of c.arrivals ?? []) {
        const early = byN(moves.filter((m) => arrived.includes(Number(m.id.slice(-12)))));
        for (const n of arrived)
          if (c.uncounted[String(n)] !== undefined) expect(early).toHaveProperty(String(n));
      }
    });
  }
});
