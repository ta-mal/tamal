import { describe, expect, it } from 'vitest';
import type { KeyValue } from '../print/config';
import {
  dropHeldServe,
  type HeldServe,
  leftByClosedPages,
  PAGE,
  putHeldServe,
  readHeldServes,
} from './heldServes';

/** #1762: the served taps written down in the tablet's storage until they are saved. */

function memory(start: string | null = null): KeyValue & { raw: () => string | null } {
  let value = start;
  return {
    get: () => value,
    set: (_key, next) => {
      value = next;
    },
    raw: () => value,
  };
}

const mark = (id: string, page: string): HeldServe => ({
  id,
  page,
  by: 'ana',
  tappedAt: 1_000,
  targets: [{ orderId: 'o1', lineIds: ['l1'], eventId: `e-${id}` }],
});

describe('the served taps kept on the tablet', () => {
  it('keeps, replaces by id and drops', () => {
    const store = memory();
    putHeldServe(mark('a', 'p'), store);
    putHeldServe(mark('b', 'p'), store);
    putHeldServe({ ...mark('a', 'p'), by: 'beto' }, store);
    expect(readHeldServes(store).map((h) => [h.id, h.by])).toEqual([
      ['b', 'ana'],
      ['a', 'beto'],
    ]);
    dropHeldServe('a', store);
    expect(readHeldServes(store).map((h) => h.id)).toEqual(['b']);
    dropHeldServe('zzz', store);
    expect(readHeldServes(store).map((h) => h.id)).toEqual(['b']);
  });

  it('only the taps of another page load are left by a closed page', () => {
    const store = memory();
    putHeldServe(mark('old', 'an-earlier-page'), store);
    putHeldServe(mark('live', PAGE), store);
    expect(leftByClosedPages(store).map((h) => h.id)).toEqual(['old']);
  });

  it('reads nothing it cannot trust', () => {
    expect(readHeldServes(memory('not json'))).toEqual([]);
    expect(readHeldServes(memory('{"a":1}'))).toEqual([]);
    const bad = [
      { ...mark('x', 'p'), tappedAt: 'soon' },
      { ...mark('y', 'p'), targets: [{ orderId: 'o1', lineIds: [1], eventId: 'e' }] },
      { ...mark('z', 'p'), targets: [{ orderId: 'o1', lineIds: ['l1'] }] },
      mark('ok', 'p'),
    ];
    expect(readHeldServes(memory(JSON.stringify(bad))).map((h) => h.id)).toEqual(['ok']);
  });
});
