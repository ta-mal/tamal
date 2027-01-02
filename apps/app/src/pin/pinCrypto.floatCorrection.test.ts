import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { PinVerifier } from '@tamal/api-client';
import { fromBase64 } from '../lib/bytes';
import {
  checkPin,
  floatCorrectionAuthorizationMessage,
  proveFloatCorrectionAuthorization,
} from './pinCrypto';

/**
 * TM-2258 ("fondo-corregir"): a manager's PIN that allows a correction of the opening float signs
 * the shift, the correction, who typed it, the amount and the reason, as the server's
 * `tamal_contracts.pin.float_correction_authorization_message` does (`vectors/pin.json`).
 */
interface Case {
  pin: string;
  verifier: PinVerifier;
  verifier_key_b64: string;
  float_correction_authorization: {
    staff_id: string;
    device_id: string;
    shift_id: string;
    correction_id: string;
    by: string;
    opening_float: number;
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

describe('the float correction proof agrees with the contract vectors (TM-2258)', () => {
  for (const c of vectors.cases) {
    it(`makes the float correction authorization proof for ${c.pin}`, async () => {
      const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
      if (keys === null) throw new Error('The right PIN was refused.');
      const a = c.float_correction_authorization;
      const atMs = Date.parse(a.at);
      const signed = {
        correctionId: a.correction_id,
        by: a.by,
        openingFloat: a.opening_float,
        reason: a.reason,
      };
      expect(
        floatCorrectionAuthorizationMessage(a.staff_id, a.device_id, a.shift_id, atMs, signed),
      ).toBe(a.message);
      expect(
        await proveFloatCorrectionAuthorization(
          keys,
          a.staff_id,
          a.device_id,
          a.shift_id,
          atMs,
          signed,
        ),
      ).toBe(a.proof);
      expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
    });
  }
});
