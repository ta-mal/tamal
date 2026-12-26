import { describe, expect, it } from 'vitest';
import { S } from '../strings';
import { NO_WATCH, noticeShowsIn, type UploadWatch, watchUploads } from './uploadWatch';

/**
 * TM-1563: after orders waited with no internet, one notice says they went up. An order sent
 * while all is well says nothing: that is every send.
 */
const step = (
  watch: UploadWatch,
  status: Parameters<typeof watchUploads>[1],
  waiting: number,
  refused = 0,
) => watchUploads(watch, status, { waiting, refused });

describe('the notice when waiting orders went up', () => {
  it('orders kept offline, then up: one notice with how many', () => {
    let watch = step(NO_WATCH, 'offline', 1);
    expect(watch.done).toBeNull();
    watch = step(watch, 'offline', 2);
    expect(watch.done).toBeNull();
    // Back: the push is on its way, then the pull ends.
    watch = step(watch, 'syncing', 0);
    expect(watch.done).toBeNull();
    watch = step(watch, 'upToDate', 0);
    expect(watch.done).toBe(2);
    // Once.
    expect(step(watch, 'upToDate', 0).done).toBeNull();
  });

  it('an older refused order on the device: the watch still ends when the kept ones went up (TM-1568)', () => {
    let watch = step(NO_WATCH, 'offline', 1, 1);
    // In step again, but the chip says the refused one is not up ("No se pudo subir").
    watch = step(watch, 'notUploaded', 0, 1);
    expect(watch.done).toBe(1);
    expect(step(watch, 'notUploaded', 0, 1).done).toBeNull();
  });

  it('the notice shows over "No se pudo subir" for its moment, never over "Sin internet" (TM-1568)', () => {
    expect(noticeShowsIn('notUploaded')).toBe(true);
    expect(noticeShowsIn('upToDate')).toBe(true);
    expect(noticeShowsIn('syncing')).toBe(true);
    expect(noticeShowsIn('offline')).toBe(false);
    expect(noticeShowsIn('update')).toBe(false);
  });

  it('a send while online says nothing', () => {
    let watch = step(NO_WATCH, 'syncing', 1);
    expect(watch).toEqual(NO_WATCH);
    watch = step(watch, 'upToDate', 0);
    expect(watch.done).toBeNull();
  });

  it('offline with nothing waiting says nothing when it comes back', () => {
    const watch = step(NO_WATCH, 'offline', 0);
    expect(step(watch, 'upToDate', 0).done).toBeNull();
  });

  it('a push that fails after coming back waits for the real end', () => {
    let watch = step(NO_WATCH, 'offline', 1);
    watch = step(watch, 'attention', 1);
    expect(watch.done).toBeNull();
    watch = step(watch, 'upToDate', 0);
    expect(watch.done).toBe(1);
  });

  it('un-paired meanwhile: the orders stay on the device, nothing says they went up', () => {
    let watch = step(NO_WATCH, 'offline', 2);
    // `forget` keeps them as another location's: not waiting, not sent.
    watch = step(watch, 'off', 0);
    expect(watch).toEqual(NO_WATCH);
    // Paired again elsewhere: the first "Al día" says nothing.
    expect(step(watch, 'upToDate', 0).done).toBeNull();
  });

  it('orders the server refused did not go up: they are not counted', () => {
    let watch = step(NO_WATCH, 'offline', 3, 1);
    watch = step(watch, 'upToDate', 0, 2);
    expect(watch.done).toBe(2);
    // Every one refused: no notice at all.
    watch = step(step(NO_WATCH, 'offline', 1), 'upToDate', 0, 1);
    expect(watch.done).toBeNull();
  });

  it('says it in words', () => {
    expect(S.sync.uploaded(1)).toBe('Listo: se subió 1 pedido');
    expect(S.sync.uploaded(3)).toBe('Listo: se subieron 3 pedidos');
  });
});
