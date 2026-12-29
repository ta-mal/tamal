import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';

describe('Mi turno sales hint (#1935)', () => {
  it('says "mesas atendidas", so an open table does not read as a paid one', () => {
    expect(S.pos.mine.salesHint(1, 2)).toBe('1 cuenta cobrada · 2 mesas atendidas');
    expect(S.pos.mine.salesHint(3, 1)).toBe('3 cuentas cobradas · 1 mesa atendida');
  });
});
