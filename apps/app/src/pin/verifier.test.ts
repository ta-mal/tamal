import { describe, expect, it, vi } from 'vitest';
import { typed, verifierFor } from './fixtures.testing';
import {
  constantTimeEqual,
  isPin,
  parseVerifier,
  pinBytes,
  UnsupportedVerifierError,
  verifierTag,
  verifyPin,
} from './verifier';

describe('checking a PIN against the contract verifier (PBKDF2-HMAC-SHA-256)', () => {
  it('accepts the right PIN and refuses every other', async () => {
    const verifier = verifierFor('3333');
    expect(await verifyPin(typed('3333'), verifier)).toBe(true);
    expect(await verifyPin(typed('3334'), verifier)).toBe(false);
    expect(await verifyPin(typed('0000'), verifier)).toBe(false);
  });

  it('tells a PIN from one that only starts or ends the same', async () => {
    const six = verifierFor('123456');
    expect(await verifyPin(typed('123456'), six)).toBe(true);
    expect(await verifyPin(typed('1234'), six)).toBe(false);
    expect(await verifyPin(typed('12345'), six)).toBe(false);
    const four = verifierFor('1234');
    expect(await verifyPin(typed('123456'), four)).toBe(false);
  });

  it('gives the same bytes as the server: a verifier made with other rounds and salt', async () => {
    const verifier = verifierFor('905512', 'otra-sal-distinta', 150_000);
    expect(await verifyPin(typed('905512'), verifier)).toBe(true);
    expect(await verifyPin(typed('905513'), verifier)).toBe(false);
  });

  it('overwrites what was typed, whatever the answer', async () => {
    const right = typed('3333');
    const wrong = typed('9999');
    await verifyPin(right, verifierFor('3333'));
    await verifyPin(wrong, verifierFor('3333'));
    expect([...right]).toEqual([0, 0, 0, 0]);
    expect([...wrong]).toEqual([0, 0, 0, 0]);
  });

  it('overwrites what was typed also when the verifier cannot be checked', async () => {
    const pin = typed('3333');
    const verifier = { ...verifierFor('3333'), iterations: 10 };
    await expect(verifyPin(pin, verifier)).rejects.toBeInstanceOf(UnsupportedVerifierError);
    expect([...pin]).toEqual([0, 0, 0, 0]);
  });

  it('never accepts something that is not 4 to 6 digits, even if the hash was made of it', async () => {
    for (const notAPin of ['123', '1234567', 'abcd', '12 4', '']) {
      const verifier = verifierFor(notAPin);
      expect(await verifyPin(typed(notAPin), verifier), `"${notAPin}"`).toBe(false);
    }
  });

  it('does the same work for something that is not a PIN: one full derivation', async () => {
    const subtle = crypto.subtle;
    const deriveBits = vi.spyOn(subtle, 'deriveBits');
    await verifyPin(typed('12'), verifierFor('3333'), subtle);
    await verifyPin(typed('3333'), verifierFor('3333'), subtle);
    expect(deriveBits).toHaveBeenCalledTimes(2);
    deriveBits.mockRestore();
  });

  it('refuses a verifier it cannot check instead of guessing', () => {
    const good = verifierFor('3333');
    const bad = [
      { ...good, algo: 'argon2id' as unknown as 'pbkdf2-sha256' },
      { ...good, iterations: 99_999 },
      { ...good, iterations: 50_000_000 },
      { ...good, iterations: 100_000.5 },
      { ...good, salt_b64: 'not base64!' },
      { ...good, hash_b64: '%%%' },
      { ...good, salt_b64: btoa('short') },
      { ...good, hash_b64: btoa('tiny') },
      { ...good, hash_b64: btoa('x'.repeat(65)) },
    ];
    for (const verifier of bad) {
      expect(() => parseVerifier(verifier), JSON.stringify(verifier)).toThrow(
        UnsupportedVerifierError,
      );
    }
    expect(parseVerifier(good).hash).toHaveLength(32);
  });

  it('says so where the page has no WebCrypto (plain http), and still forgets the PIN', async () => {
    const pin = typed('3333');
    await expect(verifyPin(pin, verifierFor('3333'), null)).rejects.toBeInstanceOf(
      UnsupportedVerifierError,
    );
    expect([...pin]).toEqual([0, 0, 0, 0]);
  });

  it('puts neither the PIN nor the hash in an error', async () => {
    const verifier = { ...verifierFor('3333'), iterations: 1 };
    const error = await verifyPin(typed('3333'), verifier).catch((caught: unknown) => caught);
    const text = `${String(error)} ${JSON.stringify(error)}`;
    expect(text).not.toContain('3333');
    expect(text).not.toContain(verifier.hash_b64);
  });
});

describe('the comparison', () => {
  it('is true only for the same bytes', () => {
    const a = Uint8Array.from([1, 2, 3, 4]);
    expect(constantTimeEqual(a, Uint8Array.from([1, 2, 3, 4]))).toBe(true);
    expect(constantTimeEqual(a, Uint8Array.from([1, 2, 3, 5]))).toBe(false);
    expect(constantTimeEqual(a, Uint8Array.from([9, 2, 3, 4]))).toBe(false);
    expect(constantTimeEqual(a, Uint8Array.from([1, 2, 3]))).toBe(false);
    expect(constantTimeEqual(a, Uint8Array.from([1, 2, 3, 4, 0]))).toBe(false);
    expect(constantTimeEqual(new Uint8Array(0), new Uint8Array(0))).toBe(true);
  });
});

describe('the small helpers', () => {
  it('turns typed digits into the bytes a PIN is hashed from', () => {
    expect([...pinBytes([3, 0, 9, 1])]).toEqual([0x33, 0x30, 0x39, 0x31]);
    expect(isPin(pinBytes([1, 2, 3, 4]))).toBe(true);
    expect(isPin(pinBytes([1, 2, 3]))).toBe(false);
    expect(isPin(pinBytes([1, 2, 3, 4, 5, 6, 7]))).toBe(false);
  });

  it('names a verifier, so a changed PIN is noticed, without giving the hash away', () => {
    const before = verifierFor('3333', 'sal-de-ana-00001');
    const after = verifierFor('4444', 'sal-de-ana-00002');
    expect(verifierTag(before)).toBe(verifierTag({ ...before }));
    expect(verifierTag(before)).not.toBe(verifierTag(after));
    expect(verifierTag(before)).toMatch(/^[0-9a-f]{8}$/);
    expect(before.hash_b64).not.toContain(verifierTag(before));
  });
});
