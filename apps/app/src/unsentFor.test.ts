import { describe, expect, it } from 'vitest';
import { S } from './strings';

// #1813: a tile's "sin enviar" wait sits on the total's line, after it: "· sin enviar 28 min",
// or only "· 28 min" on a tile too narrow for the words. Minutes under an hour, whole hours after
// (copy detail chosen by the supervisor, proposed).
describe('S.pos.unsentFor', () => {
  it('says minutes under an hour', () => {
    expect(S.pos.unsentFor(0)).toBe('· sin enviar 0 min');
    expect(S.pos.unsentFor(28)).toBe('· sin enviar 28 min');
    expect(S.pos.unsentFor(59)).toBe('· sin enviar 59 min');
  });

  it('says whole hours from an hour on, dropping the minutes', () => {
    expect(S.pos.unsentFor(60)).toBe('· sin enviar 1 h');
    expect(S.pos.unsentFor(123)).toBe('· sin enviar 2 h');
    expect(S.pos.unsentFor(631 * 60 + 34)).toBe('· sin enviar 631 h');
  });

  it('has a short form with only the time for a very narrow tile', () => {
    expect(S.pos.unsentForShort(28)).toBe('· 28 min');
    expect(S.pos.unsentForShort(123)).toBe('· 2 h');
  });

  it('keeps the spoken wait exact', () => {
    expect(S.pos.unsentForSpoken(123)).toBe('Sin enviar hace 2 horas 3 minutos');
  });
});
