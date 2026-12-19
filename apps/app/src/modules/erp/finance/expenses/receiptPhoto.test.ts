import { describe, expect, it } from 'vitest';
import {
  fitWithin,
  LONG_SIDE,
  MAX_UPLOAD_BYTES,
  type Picture,
  shrinkPhoto,
  TARGET_BYTES,
} from './receiptPhoto';

const MB = 1024 * 1024;

/** A photo that weighs about what a phone's does: its JPEG grows with the pixels and the quality. */
function fakePhoto(width: number, height: number, bytesPerPixelAtFullQuality = 0.9) {
  const calls: { width: number; height: number; quality: number }[] = [];
  let closed = false;
  const picture: Picture = {
    width,
    height,
    toJpeg: (w, h, quality) => {
      calls.push({ width: w, height: h, quality });
      return Promise.resolve(
        new Blob([new Uint8Array(Math.round(w * h * quality * bytesPerPixelAtFullQuality))], {
          type: 'image/jpeg',
        }),
      );
    },
    close: () => {
      closed = true;
    },
  };
  return { picture, calls, wasClosed: () => closed };
}
const eightMegabytes = () => new Blob([new Uint8Array(8 * MB)], { type: 'image/jpeg' });

describe('fitWithin', () => {
  it('keeps the proportions and the longest side at the limit', () => {
    expect(fitWithin(4032, 3024, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3024, 4032, 1600)).toEqual({ width: 1200, height: 1600 });
  });
  it('never makes a small picture bigger', () => {
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
  });
});

describe('shrinking a receipt photo before it goes up', () => {
  it('leaves an 8 MB phone photo under 1 MB, on its longest side 1600 px, as a JPEG', async () => {
    const { picture, calls, wasClosed } = fakePhoto(4032, 3024);
    const out = await shrinkPhoto(eightMegabytes(), () => Promise.resolve(picture));
    expect(out.size).toBeLessThan(TARGET_BYTES);
    expect(out.type).toBe('image/jpeg');
    expect(calls[0]).toEqual({ width: LONG_SIDE, height: 1200, quality: 0.8 });
    expect(wasClosed()).toBe(true);
  });

  it('lowers quality and then size for a noisy picture until it fits', async () => {
    const { picture, calls } = fakePhoto(4032, 3024, 3); // 3 bytes a pixel: grain everywhere
    const out = await shrinkPhoto(eightMegabytes(), () => Promise.resolve(picture));
    expect(out.size).toBeLessThanOrEqual(TARGET_BYTES);
    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) expect(Math.max(c.width, c.height)).toBeLessThanOrEqual(LONG_SIDE);
  });

  it('sends a small JPEG as it is', async () => {
    const small = new Blob([new Uint8Array(200_000)], { type: 'image/jpeg' });
    const { picture, calls } = fakePhoto(1200, 900);
    expect(await shrinkPhoto(small, () => Promise.resolve(picture))).toBe(small);
    expect(calls).toEqual([]);
  });

  it('sends a HEIC the browser cannot read as it is when it is within 5 MB', async () => {
    const heic = new Blob([new Uint8Array(3 * MB)], { type: 'image/heic' });
    const out = await shrinkPhoto(heic, () => Promise.reject(new Error('cannot decode')));
    expect(out).toBe(heic);
  });

  it('refuses one it cannot read and that is over 5 MB', async () => {
    const heic = new Blob([new Uint8Array(MAX_UPLOAD_BYTES + 1)], { type: 'image/heic' });
    await expect(shrinkPhoto(heic, () => Promise.reject(new Error('x')))).rejects.toThrow(/5 MB/);
  });
});
