import { describe, expect, it } from 'vitest';
import { codeFromQrText } from './pairingLink';

const CODE = `tamal_pair_${'Ab3_-'.repeat(8)}xyz`;

describe('the pairing QR (contract 5.8)', () => {
  it('takes the code out of the QR text the server made', () => {
    expect(CODE).toHaveLength(54);
    expect(codeFromQrText(`https://tamal.app/p#${CODE}`)).toBe(CODE);
    expect(codeFromQrText(`  https://tamal.app/p#${CODE}\n`)).toBe(CODE);
  });

  it('refuses anything else, with no request', () => {
    for (const text of [
      '',
      CODE,
      `http://tamal.app/p#${CODE}`,
      `https://tamal.app.evil.mx/p#${CODE}`,
      `https://evil.mx/p#${CODE}`,
      `https://tamal.app/p?x=1#${CODE}`,
      `https://tamal.app/p#${CODE}a`,
      `https://tamal.app/p#${CODE.slice(0, -1)}`,
      `https://tamal.app/p#tamal_pair_${'!'.repeat(43)}`,
      'https://tamal.app/p#123456',
      'WIFI:S:casa;T:WPA;P:secreto;;',
    ]) {
      expect(codeFromQrText(text), text).toBeNull();
    }
  });
});
