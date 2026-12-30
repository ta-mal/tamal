import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';

describe('Mi turno hand-over reminder (TM-2046)', () => {
  it('says it once, where leaving happens, with no sheet words', () => {
    expect(S.pos.mine.handOverNote(1)).toBe(
      'Tienes 1 mesa abierta. Pásala a otro mesero antes de irte.',
    );
    expect(S.pos.mine.handOverNote(2)).toBe(
      'Tienes 2 mesas abiertas. Pásalas a otro mesero antes de irte.',
    );
  });

  it('is gone from Bloquear: no "Antes de salir" sheet words are left', () => {
    const mine = S.pos.mine as unknown as Record<string, unknown>;
    expect(mine.leaveTitle).toBeUndefined();
    expect(mine.leaveAnyway).toBeUndefined();
  });
});
