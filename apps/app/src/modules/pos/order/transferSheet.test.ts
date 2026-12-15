import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { noApproverText } from './TransferSheet';

const T = S.pos.transferSheet;

describe('what the join says when nobody can approve it (#929)', () => {
  it('names only the permission nobody holds', () => {
    expect(noApproverText(true, false)).toBe(T.mergeNoVoiders);
    expect(noApproverText(false, true)).toBe(T.mergeNoGivers);
    expect(noApproverText(true, true)).toBe(T.mergeNoManagers);
    expect(T.mergeNoVoiders).toContain('anular');
    expect(T.mergeNoVoiders).not.toContain('descuentos');
    expect(T.mergeNoGivers).toContain('descuentos');
    expect(T.mergeNoGivers).not.toContain('anular');
  });
});
