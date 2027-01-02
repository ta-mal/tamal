import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GuestPad, padCount, padDelete, padType } from './GuestPad';

/** TM-2287 (proposed, recommended default, waiter loop r157): "+" opens a number pad, 1 to 99. */
const typed = (keys: string): string =>
  Array.from(keys).reduce((now, key) => padType(now, key), '');

describe('typing on the guests pad (TM-2287)', () => {
  it('builds the number digit by digit: 1 then 4 is 14', () => {
    expect(typed('1')).toBe('1');
    expect(typed('14')).toBe('14');
    expect(padCount(typed('14'))).toBe(14);
  });

  it('takes two digits at most, so 99 is the top', () => {
    expect(typed('123')).toBe('12');
    expect(typed('999')).toBe('99');
    expect(padCount('99')).toBe(99);
  });

  it('never starts with a zero: 0 alone is no count, 05 is 5', () => {
    expect(typed('0')).toBe('');
    expect(padCount(typed('0'))).toBeNull();
    expect(typed('05')).toBe('5');
    expect(typed('10')).toBe('10');
  });

  it('ignores anything that is not a digit', () => {
    expect(padType('1', 'a')).toBe('1');
    expect(padType('1', '')).toBe('1');
    expect(padType('', '-')).toBe('');
  });

  it('deletes the last digit, and nothing on an empty pad: a slip is one tap', () => {
    expect(padDelete('15')).toBe('1');
    expect(padDelete('1')).toBe('');
    expect(padDelete('')).toBe('');
    expect(typed('15')).toBe('15');
    expect(padType(padDelete(typed('15')), '4')).toBe('14');
  });

  it('counts only 1 to 99: an empty pad has no count to give OK', () => {
    expect(padCount('')).toBeNull();
    expect(padCount('0')).toBeNull();
    expect(padCount('100')).toBeNull();
    expect(padCount('x')).toBeNull();
    expect(padCount('1')).toBe(1);
  });
});

describe('the guests pad (TM-2287)', () => {
  const html = renderToStaticMarkup(<GuestPad onOk={() => undefined} onClose={() => undefined} />);

  it('asks "¿Cuántos?" and has ten digits, a delete key and OK', () => {
    expect(html).toContain('¿Cuántos?');
    for (const d of '0123456789')
      expect(html).toMatch(new RegExp(`<button[^>]*>${d}</button>`, 'u'));
    expect(html).toContain('Borrar');
    expect(html).toContain('OK');
  });

  it('starts empty, with OK off until there is a number', () => {
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*><span>OK<\/span>/u);
  });
});
