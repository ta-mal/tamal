import { describe, expect, it } from 'vitest';
import { cutMiddle, ROW_NAME_MAX, TILE_NAME_MAX } from './nameCut';

const CHICA =
  'Quesadilla de flor de calabaza con queso Oaxaca, epazote y salsa de molcajete (chica)';
const GRANDE = CHICA.replace('(chica)', '(grande)');

describe('cutMiddle (TM-2207)', () => {
  it('leaves a name that fits as it is (no cut)', () => {
    expect(cutMiddle('Tacos al pastor', TILE_NAME_MAX)).toBeNull();
    expect(cutMiddle('x'.repeat(TILE_NAME_MAX), TILE_NAME_MAX)).toBeNull();
  });

  it('keeps the bracketed end of a long name', () => {
    const chica = cutMiddle(CHICA, TILE_NAME_MAX);
    const grande = cutMiddle(GRANDE, TILE_NAME_MAX);
    expect(chica).toMatch(/ … \(chica\)$/);
    expect(grande).toMatch(/ … \(grande\)$/);
    expect(chica).not.toBe(grande);
  });

  it('starts with the start of the name, cut at a word', () => {
    expect(cutMiddle(CHICA, TILE_NAME_MAX)).toBe('Quesadilla de flor de … (chica)');
  });

  it('never makes a result longer than the room it was given', () => {
    for (const max of [TILE_NAME_MAX, ROW_NAME_MAX]) {
      for (const name of [
        CHICA,
        GRANDE,
        `${'Molcajete de arrachera, '.repeat(5)}(para compartir)`,
      ]) {
        const cut = cutMiddle(name, max);
        expect(cut).not.toBeNull();
        expect((cut ?? '').length).toBeLessThanOrEqual(max);
      }
    }
  });

  it('keeps the last words of a name without brackets', () => {
    const cut = cutMiddle(
      'Enchiladas suizas de pollo con crema y queso gratinado extra picante',
      36,
    );
    expect(cut).toMatch(/ … .*picante$/);
    expect((cut ?? '').length).toBeLessThanOrEqual(36);
  });

  it('cuts a name with no spaces at a letter, never returns more than it was given', () => {
    const cut = cutMiddle('A'.repeat(80), 30);
    expect(cut).not.toBeNull();
    expect((cut ?? '').length).toBeLessThanOrEqual(30);
    expect(cut).toContain('…');
  });
});
