import type { PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { ANA, id } from '../../../local/fixtures.testing';
import type { Authority } from '../../../pin/authority';
import { correctionAsk } from './correctionAsk';

/**
 * #1530: Caja's "Corregir" asks a manager's PIN before it saves when the person lacks what the
 * correction needs: `pos.cash_movement` (#1028) and, for a closed corte's receipt, `pos.reopen`.
 * One pad, offering only people who hold all she lacks, so she is never asked twice.
 */
const person = (n: number, permissions: PosStaff['permissions']): PosStaff => ({
  ...ANA,
  id: id(n),
  display_name: `P${String(n)}`,
  permissions,
});
const CASH = person(1, ['pos.cash_movement']);
const REOPEN = person(2, ['pos.reopen']);
const BOTH = person(3, ['pos.cash_movement', 'pos.reopen']);
const authority = {
  cashApprovers: [CASH, BOTH],
  reopeners: [REOPEN, BOTH],
} as unknown as Authority;
const RECEIPT = id(700);
const fixes = new Set([RECEIPT]);

describe('who Corregir asks for (#1530)', () => {
  it('a closed corte’s receipt: a cashier who may not reopen picks among those who may', () => {
    expect(correctionAsk(RECEIPT, fixes, ['pos.cash_movement'], authority)).toEqual({
      approvers: [REOPEN, BOTH],
      closedCorte: true,
    });
  });

  it('lacking both, only those who hold both are offered', () => {
    expect(correctionAsk(RECEIPT, fixes, [], authority)).toEqual({
      approvers: [BOTH],
      closedCorte: true,
    });
  });

  it('another movement asks only what it asked before', () => {
    expect(correctionAsk(id(701), fixes, ['pos.cash_movement'], authority)).toBeNull();
    expect(correctionAsk(id(701), fixes, [], authority)).toEqual({
      approvers: [CASH, BOTH],
      closedCorte: false,
    });
  });

  it('a person who may reopen and record cash is asked nothing', () => {
    expect(
      correctionAsk(RECEIPT, fixes, ['pos.cash_movement', 'pos.reopen'], authority),
    ).toBeNull();
  });
});
