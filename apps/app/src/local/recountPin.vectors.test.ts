import { readFileSync } from 'node:fs';
import { centavos, type Shift, type ShiftClose } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { firstCount, recountApproval, recountNeedsManager } from './recountPin';

/**
 * #175 (proposed, recommended default "recontar-pin"; design 08 section 6.2): the tablet asks for
 * a manager's PIN for a recount exactly when the server needs one, and offers only the people
 * whose PIN the server takes (`tamal_pos_core.recount_pin`), tested against the same cases
 * (`packages/api-contracts/vectors/recount_pin.json`).
 */
interface Case {
  role: string;
  permissions: string[];
  is_closer: boolean;
  approver: { role: string; permissions: string[]; is_closer: boolean } | null;
  needs_manager: boolean;
  approval: string;
}

const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/recount_pin.json', import.meta.url),
    'utf8',
  ),
) as { cases: Case[] };

describe('who must allow a recount is the contract vectors (#175)', () => {
  it('answers every case as the server does', () => {
    expect(VECTORS.cases.length).toBe(77);
    for (const c of VECTORS.cases) {
      const closer = 'closer';
      const by = c.is_closer ? closer : 'other';
      const approver =
        c.approver === null
          ? null
          : { id: c.approver.is_closer ? closer : 'approver', permissions: c.approver.permissions };
      expect({
        case: c,
        needs: recountNeedsManager(by, closer),
        approval: recountApproval(by, closer, approver),
      }).toEqual({ case: c, needs: c.needs_manager, approval: c.approval });
    }
  });
});

const close = (by: string, atMs: number, reason?: string): ShiftClose => ({
  at: new Date(atMs).toISOString(),
  by,
  counted: [{ denomination: centavos(10000), count: 1 }],
  counted_cash: centavos(10000),
  expected_cash: centavos(10000),
  difference: centavos(0),
  ...(reason === undefined ? {} : { recount_reason: reason }),
});

describe('the first count (#175)', () => {
  const first = close('ana', 1_000);
  const base = {
    id: 's1',
    location_id: 'l1',
    device_id: 'd1',
    business_date: '2026-12-26',
    opened_at: new Date(0).toISOString(),
    opened_by: 'ana',
    opening_float: 100000,
    status: 'closed',
    updated_at: new Date(2_000).toISOString(),
  } as const;

  it('is the kept close in the server shape', () => {
    const shift = {
      ...base,
      close: first,
      recount: { device_id: 'd1', received_at: base.updated_at, close: close('ana', 2_000, 'x') },
    } as Shift;
    expect(firstCount(shift)).toEqual(first);
  });

  it('is the earliest close the tablet holds once its own recount replaced `close`', () => {
    const shift = {
      ...base,
      close: close('ana', 2_000, 'x'),
      received: [{ device_id: 'd1', received_at: first.at, close: first }],
    } as Shift;
    expect(firstCount(shift)).toEqual(first);
  });

  it('is unknown when the tablet holds only a recount', () => {
    expect(firstCount({ ...base, close: close('ana', 2_000, 'x') } as Shift)).toBeNull();
  });
});
