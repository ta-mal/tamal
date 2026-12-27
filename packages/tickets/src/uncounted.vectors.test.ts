import { readFileSync } from 'node:fs';
import type { CashMovement } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { uncountedCorrections } from './uncounted';

/**
 * #1760 (proposed, recommended default "corrige-su-cajon"): the printed corte says which
 * corrections are not in "Debía haber" exactly as the server's corte leaves them out, read from
 * the shared vectors (`packages/pos-core/tests/vectors/uncounted_corrections.json`).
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
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../pos-core/tests/vectors/uncounted_corrections.json', import.meta.url),
    'utf8',
  ),
) as { cases: Case[] };

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const movement = (row: Row): CashMovement => ({
  id: id(row.n),
  shift_id: row.drawer,
  kind: row.kind,
  amount: centavos(row.amount),
  reason_code: 'r',
  ...(row.corrects === undefined ? {} : { corrects_id: id(row.corrects) }),
  created_at: '2026-12-01T21:00:00Z',
  created_by: 'c1',
  device_id: 'd1',
  flags: row.marked === true ? ['tip_amount_mismatch'] : [],
});

describe('which corrections the printed corte says do not count (#1760 vectors)', () => {
  for (const c of VECTORS.cases) {
    it(c.name, () => {
      // the report holds its own shift's movements only
      const own = c.movements.filter((r) => r.drawer === 'A').map(movement);
      const got = Object.fromEntries(
        [...uncountedCorrections(own)].map(([key, why]) => [String(Number(key.slice(-12))), why]),
      );
      expect(got).toEqual(c.uncounted);
    });
  }
});
