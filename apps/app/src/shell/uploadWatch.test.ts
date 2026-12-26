import { describe, expect, it } from 'vitest';
import { S } from '../strings';
import { watchUploads } from './uploadWatch';

/**
 * TM-1563: after orders waited with no internet, one notice says they went up. An order sent
 * while all is well says nothing: that is every send.
 */
describe('the notice when waiting orders went up', () => {
  it('orders kept offline, then up: one notice with how many', () => {
    let watch = watchUploads(0, 'offline', 1);
    expect(watch).toEqual({ watch: 1, done: null });
    watch = watchUploads(watch.watch, 'offline', 2);
    expect(watch).toEqual({ watch: 2, done: null });
    // Back: the push is on its way, then the pull ends.
    watch = watchUploads(watch.watch, 'syncing', 0);
    expect(watch.done).toBeNull();
    watch = watchUploads(watch.watch, 'upToDate', 0);
    expect(watch).toEqual({ watch: 0, done: 2 });
    // Once.
    expect(watchUploads(watch.watch, 'upToDate', 0).done).toBeNull();
  });

  it('a send while online says nothing', () => {
    let watch = watchUploads(0, 'syncing', 1);
    expect(watch).toEqual({ watch: 0, done: null });
    watch = watchUploads(watch.watch, 'upToDate', 0);
    expect(watch.done).toBeNull();
  });

  it('offline with nothing waiting says nothing when it comes back', () => {
    const watch = watchUploads(0, 'offline', 0);
    expect(watchUploads(watch.watch, 'upToDate', 0).done).toBeNull();
  });

  it('a push that fails after coming back waits for the real end', () => {
    let watch = watchUploads(0, 'offline', 1);
    watch = watchUploads(watch.watch, 'attention', 1);
    expect(watch).toEqual({ watch: 1, done: null });
    watch = watchUploads(watch.watch, 'upToDate', 0);
    expect(watch.done).toBe(1);
  });

  it('says it in words', () => {
    expect(S.sync.uploaded(1)).toBe('Listo: se subió 1 pedido');
    expect(S.sync.uploaded(3)).toBe('Listo: se subieron 3 pedidos');
  });
});
