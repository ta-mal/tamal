import { describe, expect, it } from 'vitest';
import { codeFromQrText, isTypedCode, typedCodeFromInput } from './pairingLink';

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

describe('the typed pairing code (contract 5.8, #319)', () => {
  it('writes the dash and the capitals itself', () => {
    expect(typedCodeFromInput('k7qm-4xd2')).toBe('K7QM-4XD2');
    expect(typedCodeFromInput(' K7QM 4XD2 ')).toBe('K7QM-4XD2');
    expect(typedCodeFromInput('k7qm4xd2')).toBe('K7QM-4XD2');
  });

  it('refuses what cannot be a code, with no request', () => {
    for (const text of [
      '',
      'K7QM',
      'K7QM-4XD',
      'K7QM-4XD22',
      'K7QM-4XD0',
      'K7QM-4XDO',
      'K7QM-4XD1',
    ]) {
      expect(typedCodeFromInput(text), text).toBeNull();
    }
    expect(isTypedCode('K7QM-4XD2')).toBe(true);
    expect(isTypedCode('K7QM4XD2')).toBe(false);
  });

  it('is not a QR: a typed code in a QR is not a Tamal QR', () => {
    expect(codeFromQrText('https://tamal.app/p#K7QM-4XD2')).toBeNull();
  });
});
