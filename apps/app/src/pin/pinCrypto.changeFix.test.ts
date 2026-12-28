import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  type ChangeFixSigned,
  changeFixAuthorizationMessage,
  proveChangeFixAuthorization,
} from './pinCrypto';

/**
 * #1810 (proposed, contract v0.203.0): the manager's PIN proof of a "Corregir cambio" signs the
 * sale, the drawer and the change given (message v4), byte for byte as
 * `tamal_contracts.pin.change_fix_authorization_message` builds it.
 */
const STAFF = '00000000-0000-4000-8000-0000000000aa';
const DEVICE = '00000000-0000-4000-8000-0000000000dd';
const EVENT = '00000000-0000-4000-8000-0000000000ee';
const FIX: ChangeFixSigned = {
  orderId: '00000000-0000-4000-8000-000000000005',
  cycle: 1,
  paymentId: '00000000-0000-4000-8000-000000000010',
  shiftId: '00000000-0000-4000-8000-000000000070',
  changeGiven: 500,
};
const AT_MS = 1_798_394_700_000;

const EXPECTED = [
  'tamal/pin-authorization/v4',
  STAFF,
  DEVICE,
  'change_fix',
  EVENT,
  '1798394700000',
  '00000000-0000-4000-8000-000000000005',
  '1',
  '00000000-0000-4000-8000-000000000010',
  '00000000-0000-4000-8000-000000000070',
  '500',
].join('\n');

describe('the change correction proof (#1810)', () => {
  it('signs the message the server builds', () => {
    expect(changeFixAuthorizationMessage(STAFF, DEVICE, EVENT, AT_MS, FIX)).toBe(EXPECTED);
  });

  it('writes ids in lowercase and the instant to the whole millisecond', () => {
    const loud = changeFixAuthorizationMessage(
      STAFF.toUpperCase(),
      DEVICE.toUpperCase(),
      EVENT.toUpperCase(),
      AT_MS + 0.9,
      { ...FIX, orderId: FIX.orderId.toUpperCase() },
    );
    expect(loud).toBe(EXPECTED);
  });

  it('changes with each thing it allows: the amount, the payment, the drawer, the cycle', () => {
    const base = changeFixAuthorizationMessage(STAFF, DEVICE, EVENT, AT_MS, FIX);
    const other = (more: Partial<ChangeFixSigned>) =>
      changeFixAuthorizationMessage(STAFF, DEVICE, EVENT, AT_MS, { ...FIX, ...more });
    expect(other({ changeGiven: 5000 })).not.toBe(base);
    expect(other({ paymentId: FIX.shiftId })).not.toBe(base);
    expect(other({ shiftId: FIX.paymentId })).not.toBe(base);
    expect(other({ cycle: 2 })).not.toBe(base);
  });

  it('refuses a cycle or an amount the contract does not allow', () => {
    const bad = (more: Partial<ChangeFixSigned>) => () =>
      changeFixAuthorizationMessage(STAFF, DEVICE, EVENT, AT_MS, { ...FIX, ...more });
    expect(bad({ cycle: -1 })).toThrow();
    expect(bad({ cycle: 10_000 })).toThrow();
    expect(bad({ cycle: 1.5 })).toThrow();
    expect(bad({ changeGiven: -1 })).toThrow();
    expect(bad({ changeGiven: 5.5 })).toThrow();
  });

  it('proves it with the proof key, and zeroes the key', async () => {
    const key = new Uint8Array(32).fill(7);
    const proof = await proveChangeFixAuthorization(
      { proofKey: key },
      STAFF,
      DEVICE,
      EVENT,
      AT_MS,
      FIX,
    );
    expect(proof).toBe(createHmac('sha256', Buffer.alloc(32, 7)).update(EXPECTED).digest('base64'));
    expect([...key].every((byte) => byte === 0)).toBe(true);
  });
});
