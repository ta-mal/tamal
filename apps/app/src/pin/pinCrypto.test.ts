import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PinVerifier } from '@tamal/api-client';
import { fromBase64 } from '../lib/bytes';
import {
  checkPin,
  proveSession,
  sessionMessage,
  UnsupportedVerifierError,
  type PinKeys,
} from './pinCrypto';

interface Case {
  pin: string;
  verifier_key_b64: string;
  proof_key_b64: string;
  verifier: PinVerifier;
  session: {
    id: string;
    staff_id: string;
    device_id: string;
    started_at_ms: number;
    message: string;
    proof: string;
  };
}

const vectors = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/pin.json', import.meta.url),
    'utf8',
  ),
) as { cases: Case[] };

const digits = (pin: string) => Array.from(pin, Number);

describe('the PIN sums agree with the contract vectors (03 section 5.7)', () => {
  for (const c of vectors.cases) {
    it(`checks ${c.pin.length} digits and makes the session proof`, async () => {
      const key = fromBase64(c.verifier_key_b64);
      const keys: PinKeys | null = await checkPin(digits(c.pin), c.verifier, key);
      if (keys === null) throw new Error('The right PIN was refused.');
      expect(Buffer.from(keys.proofKey).toString('base64')).toBe(c.proof_key_b64);

      const s = c.session;
      expect(sessionMessage(s.id, s.staff_id, s.device_id, s.started_at_ms)).toBe(s.message);
      expect(await proveSession(keys, s.id, s.staff_id, s.device_id, s.started_at_ms)).toBe(
        s.proof,
      );
    });

    it(`refuses a wrong PIN for ${c.pin}`, async () => {
      const wrong = c.pin.replace(/^./, (d) => String((Number(d) + 1) % 10));
      expect(await checkPin(digits(wrong), c.verifier, fromBase64(c.verifier_key_b64))).toBeNull();
    });
  }

  const first = vectors.cases.at(0);
  if (first === undefined) throw new Error('No PIN vectors.');

  it('refuses a PIN of the wrong length without telling it apart', async () => {
    const c = first;
    const key = fromBase64(c.verifier_key_b64);
    expect(await checkPin(digits(`${c.pin}0`), c.verifier, key)).toBeNull();
  });

  it('refuses a verifier it cannot check instead of freezing on it', async () => {
    const c = first;
    const key = fromBase64(c.verifier_key_b64);
    const tooMany = { ...c.verifier, iterations: 50_000_000 };
    await expect(checkPin(digits(c.pin), tooMany, key)).rejects.toBeInstanceOf(
      UnsupportedVerifierError,
    );
    const otherScheme = { ...c.verifier, algo: 'scrypt' } as unknown as PinVerifier;
    await expect(checkPin(digits(c.pin), otherScheme, key)).rejects.toBeInstanceOf(
      UnsupportedVerifierError,
    );
  });
});
