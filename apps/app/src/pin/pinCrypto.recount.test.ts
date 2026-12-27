import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PinVerifier } from '@tamal/api-client';
import { fromBase64 } from '../lib/bytes';
import { checkPin, proveRecountAuthorization, recountAuthorizationMessage } from './pinCrypto';

/**
 * #175 (proposed, contract v0.145.0, "recontar-pin"): a manager's PIN that allows the closer's
 * recount signs the shift, the person who counts, the count and the reason, as the server's
 * `tamal_contracts.pin.recount_authorization_message` does (`vectors/pin.json`).
 */
interface Case {
  pin: string;
  verifier: PinVerifier;
  verifier_key_b64: string;
  recount_authorization: {
    staff_id: string;
    device_id: string;
    shift_id: string;
    by: string;
    counted_cash: number;
    reason: string;
    at: string;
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

describe('the recount proof agrees with the contract vectors (#175)', () => {
  for (const c of vectors.cases) {
    it(`makes the recount authorization proof (message v2) for ${c.pin}`, async () => {
      const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
      if (keys === null) throw new Error('The right PIN was refused.');
      const a = c.recount_authorization;
      const atMs = Date.parse(a.at);
      const signed = { by: a.by, countedCash: a.counted_cash, reason: a.reason };
      expect(recountAuthorizationMessage(a.staff_id, a.device_id, a.shift_id, atMs, signed)).toBe(
        a.message,
      );
      expect(
        await proveRecountAuthorization(keys, a.staff_id, a.device_id, a.shift_id, atMs, signed),
      ).toBe(a.proof);
      expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
    });
  }
});
