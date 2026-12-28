import { describe, expect, it } from 'vitest';
import { sameNotice } from './sameNotice';

describe('sameNotice (Pedir lo mismo)', () => {
  it('says how many came back and names each dish left out with why', () => {
    expect(
      sameNotice({
        pieces: 3,
        skipped: [
          { name: 'Pozole', why: 'sold_out' },
          { name: 'Flan', why: 'gone' },
        ],
      }),
    ).toBe('Se copiaron 3 platillos. No se copió: Pozole (agotado), Flan (ya no está en el menú).');
  });
  it('says nothing about skips when all came back', () => {
    expect(sameNotice({ pieces: 1, skipped: [] })).toBe('Se copió 1 platillo.');
  });
  it('says nothing came back', () => {
    expect(sameNotice({ pieces: 0, skipped: [{ name: 'Pozole', why: 'sold_out' }] })).toBe(
      'No se copió nada. No se copió: Pozole (agotado).',
    );
  });
});
