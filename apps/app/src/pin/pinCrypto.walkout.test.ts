import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { proveWalkoutAuthorization, walkoutAuthorizationMessage } from './pinCrypto';

/**
 * #1994 (proposed, "fuga-gerente"): the manager's PIN proof of a "Se fue sin pagar" signs the
 * order, its cycle and the amount that leaves the sales (message v4), byte for byte as
 * `tamal_contracts.pin.walkout_authorization_message` builds it.
 */
const STAFF = '00000000-0000-4000-8000-0000000000aa';
const DEVICE = '00000000-0000-4000-8000-0000000000dd';
const EVENT = '00000000-0000-4000-8000-0000000000ee';
const ORDER = '00000000-0000-4000-8000-000000000009';
const AT_MS = 1_798_394_700_000;
const SIGNED = { orderId: ORDER, cycle: 1, amount: 8000 };

const EXPECTED = [
  'tamal/pin-authorization/v4',
  STAFF,
  DEVICE,
  'walkout',
  EVENT,
  '1798394700000',
  ORDER,
  '1',
  '8000',
].join('\n');

describe('the walkout proof (#1994)', () => {
  it('signs the message the server builds, ids in lowercase, the instant to the millisecond', () => {
    expect(walkoutAuthorizationMessage(STAFF, DEVICE, EVENT, AT_MS, SIGNED)).toBe(EXPECTED);
    const loud = walkoutAuthorizationMessage(
      STAFF.toUpperCase(),
      DEVICE.toUpperCase(),
      EVENT.toUpperCase(),
      AT_MS + 0.9,
      { ...SIGNED, orderId: ORDER.toUpperCase() },
    );
    expect(loud).toBe(EXPECTED);
  });

  it('changes with the amount and the cycle', () => {
    const other = (more: Partial<typeof SIGNED>) =>
      walkoutAuthorizationMessage(STAFF, DEVICE, EVENT, AT_MS, { ...SIGNED, ...more });
    expect(other({ amount: 13000 })).not.toBe(EXPECTED);
    expect(other({ cycle: 2 })).not.toBe(EXPECTED);
  });

  it('refuses an amount of 0 or less, a fraction, and a cycle out of range', () => {
    const bad = (more: Partial<typeof SIGNED>) => () =>
      walkoutAuthorizationMessage(STAFF, DEVICE, EVENT, AT_MS, { ...SIGNED, ...more });
    expect(bad({ amount: 0 })).toThrow();
    expect(bad({ amount: -1 })).toThrow();
    expect(bad({ amount: 1.5 })).toThrow();
    expect(bad({ cycle: -1 })).toThrow();
    expect(bad({ cycle: 10_000 })).toThrow();
  });

  it('proves it with the key, then zeroes the key', async () => {
    const key = new Uint8Array(32).fill(7);
    const keys = { proofKey: Uint8Array.from(key) };
    const proof = await proveWalkoutAuthorization(keys, STAFF, DEVICE, EVENT, AT_MS, SIGNED);
    expect(proof).toBe(createHmac('sha256', key).update(EXPECTED).digest('base64'));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });
});
