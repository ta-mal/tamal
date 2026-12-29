import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { allowedName, quickVoidMark, voidTrailLine } from './voidTrail';

describe('who allowed a void, on its trail (#1216)', () => {
  const names = { m1: 'Marisol' };

  it('names the approver', () => {
    expect(allowedName('m1', names)).toBe('Marisol');
  });

  it('says nothing when the person voided on their own right', () => {
    expect(allowedName(null, names)).toBe('');
    expect(allowedName(undefined, names)).toBe('');
  });

  it('a quick void reads "sin PIN (menos de 90 s)" (#2049)', () => {
    expect(
      voidTrailLine({ by: 'w1', quick: true, authorized_by: null }, { w1: 'Ana' }, '14:02'),
    ).toBe('14:02 · Anuló Ana · sin PIN (menos de 90 s)');
    expect(
      voidTrailLine({ by: 'w1', authorized_by: 'm1' }, { w1: 'Ana', m1: 'Marisol' }, '14:02'),
    ).toBe('14:02 · Anuló Ana · Autorizó Marisol');
    expect(quickVoidMark({ quick: true, authorized_by: null })).toBe(true);
    expect(quickVoidMark({ quick: true, authorized_by: 'm1' })).toBe(false);
    expect(quickVoidMark({ authorized_by: null })).toBe(false);
    expect(quickVoidMark(undefined)).toBe(false);
  });

  it('still says there was an approver the staff list no longer names', () => {
    expect(allowedName('gone', names)).toBe('un gerente');
    expect(S.pos.ticket.voidedBy('Ana', allowedName('gone', names), '14:02')).toContain('Autorizó');
    expect(S.pos.ticket.voidedBy('Marisol', allowedName(null, names), '14:02')).not.toContain(
      'Autorizó',
    );
  });
});
