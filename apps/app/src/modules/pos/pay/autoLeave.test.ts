import { describe, expect, it } from 'vitest';
import { leavesByItself } from './autoLeave';

describe('Cobrado closing itself after Exacto', () => {
  it('leaves when the receipt is clean and no factura form is open', () => {
    expect(leavesByItself(true, true, false)).toBe(true);
  });

  it('stays while the "Pide factura" form is open', () => {
    expect(leavesByItself(true, true, true)).toBe(false);
  });

  it('stays when it was not an Exacto close or the receipt is not clean', () => {
    expect(leavesByItself(false, true, false)).toBe(false);
    expect(leavesByItself(true, false, false)).toBe(false);
  });
});
