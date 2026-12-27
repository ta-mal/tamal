import { describe, expect, it } from 'vitest';
import type { KeyValue } from '../print/config';
import { addOwed, readOwed, removeOwed } from './pickupOwed';

function memory(): KeyValue {
  const data = new Map<string, string>();
  return { get: (key) => data.get(key) ?? null, set: (key, value) => void data.set(key, value) };
}

describe('the tickets owed to the kitchen at fire time (#1649)', () => {
  it('remembers what was added, across reads, and forgets what was removed', () => {
    const store = memory();
    addOwed(['a', 'b'], store);
    addOwed(['b', 'c'], store);
    expect([...readOwed(store)].sort()).toEqual(['a', 'b', 'c']);
    removeOwed('b', store);
    removeOwed('zzz', store);
    expect([...readOwed(store)].sort()).toEqual(['a', 'c']);
  });

  it('reads nothing from a broken value', () => {
    const store = memory();
    store.set('tamal.pickup.owed', '{nope');
    expect(readOwed(store).size).toBe(0);
    store.set('tamal.pickup.owed', '[1,"x"]');
    expect([...readOwed(store)]).toEqual(['x']);
  });
});
