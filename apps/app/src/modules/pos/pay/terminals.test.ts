import { describe, expect, it } from 'vitest';
import { terminalsInUse } from './terminals';

const T = [
  { id: 'a', name: 'Banorte', starts_on: '2026-01-01', ends_on: '2026-03-08' },
  { id: 'b', name: 'Clip', starts_on: '2026-03-09', ends_on: null },
  { id: 'c', name: 'Futura', starts_on: '2027-01-01' },
];

describe('the terminals in use on a day (#1399)', () => {
  it('counts both ends of the range as in use', () => {
    expect(terminalsInUse(T, '2026-03-08').map((t) => t.id)).toEqual(['a']);
    expect(terminalsInUse(T, '2026-03-09').map((t) => t.id)).toEqual(['b']);
  });
  it('leaves out one that has not started and one that ended', () => {
    expect(terminalsInUse(T, '2025-12-31')).toEqual([]);
    expect(terminalsInUse(T, '2027-01-01').map((t) => t.id)).toEqual(['b', 'c']);
  });
});
