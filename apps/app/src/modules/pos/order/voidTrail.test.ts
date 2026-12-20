import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { allowedName } from './voidTrail';

describe('who allowed a void, on its trail (#1216)', () => {
  const names = { m1: 'Marisol' };

  it('names the approver', () => {
    expect(allowedName('m1', names)).toBe('Marisol');
  });

  it('says nothing when the person voided on their own right', () => {
    expect(allowedName(null, names)).toBe('');
    expect(allowedName(undefined, names)).toBe('');
  });

  it('still says there was an approver the staff list no longer names', () => {
    expect(allowedName('gone', names)).toBe('un gerente');
    expect(S.pos.ticket.voidedBy('Ana', allowedName('gone', names), '14:02')).toContain('Autorizó');
    expect(S.pos.ticket.voidedBy('Marisol', allowedName(null, names), '14:02')).not.toContain(
      'Autorizó',
    );
  });
});
