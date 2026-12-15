import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FullConfig } from '@playwright/test';
import { encode } from 'uqr';
import { DEMO_QR } from './helpers';
import { warmUp } from './warm-up';
import { FAKE_CAMERA } from '../playwright.config';

/**
 * Chromium's fake camera plays a Y4M file: here, the mock's always-pairing QR on a white page,
 * so the scanner test reads a real QR through getUserMedia.
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const qr = encode(DEMO_QR, { ecc: 'M' });
  const W = 480;
  const H = 480;
  const cell = Math.floor((W * 0.7) / (qr.size + 8));
  const offset = Math.floor((W - cell * (qr.size + 8)) / 2);
  const y = new Uint8Array(W * H).fill(235);
  for (let r = 0; r < qr.size; r += 1) {
    for (let c = 0; c < qr.size; c += 1) {
      if (!qr.data[r]?.[c]) continue;
      for (let dy = 0; dy < cell; dy += 1) {
        for (let dx = 0; dx < cell; dx += 1) {
          y[(offset + (r + 4) * cell + dy) * W + offset + (c + 4) * cell + dx] = 16;
        }
      }
    }
  }
  const chroma = new Uint8Array((W / 2) * (H / 2)).fill(128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, chroma, chroma]);
  const header = Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`);
  mkdirSync(path.dirname(FAKE_CAMERA), { recursive: true });
  writeFileSync(FAKE_CAMERA, Buffer.concat([header, ...Array.from({ length: 10 }, () => frame)]));
  // The servers are up before this runs; the first tests then meet an app that has loaded once.
  await warmUp(config);
}
