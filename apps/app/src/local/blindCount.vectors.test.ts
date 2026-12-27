import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { maySeeDrawerCash } from './blindCount';

/**
 * #1666 (proposed, recommended default "conteo-ciego"; design 08 section 6.2): the tablet shows
 * what the drawer should hold by the server's own rule (`tamal_pos_core.blind_count`), tested
 * against the same cases (`packages/api-contracts/vectors/blind_count.json`): while the shift is
 * open, only someone who may reopen sees it; once counted, anyone does.
 */
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/blind_count.json', import.meta.url),
    'utf8',
  ),
) as { cases: { role: string; counted: boolean; sees: boolean; permissions: string[] }[] };

describe('who sees the drawer cash is the contract vectors (#1666)', () => {
  it('answers every role, open and counted, as the server does', () => {
    expect(VECTORS.cases.length).toBe(14);
    for (const c of VECTORS.cases) {
      expect({
        role: c.role,
        counted: c.counted,
        sees: maySeeDrawerCash(c.permissions, c.counted),
      }).toEqual({ role: c.role, counted: c.counted, sees: c.sees });
    }
  });

  it('a cashier never sees an open drawer; a manager does', () => {
    const cashier = VECTORS.cases.find((c) => c.role === 'cashier' && !c.counted);
    const manager = VECTORS.cases.find((c) => c.role === 'manager' && !c.counted);
    expect(maySeeDrawerCash(cashier?.permissions ?? ['pos.reopen'], false)).toBe(false);
    expect(maySeeDrawerCash(manager?.permissions ?? [], false)).toBe(true);
  });
});
