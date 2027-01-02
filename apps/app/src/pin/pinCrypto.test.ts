import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { PinVerifier } from '@tamal/api-client';
import { fromBase64 } from '../lib/bytes';
import { newPinSession } from './pinSession';
import {
  assertCheckable,
  authorizationMessage,
  cashMovementAuthorizationMessage,
  checkPin,
  proveCashMovementAuthorization,
  discountAuthorizationMessage,
  discountValue,
  proveDiscountAuthorization,
  type DiscountSigned,
  priceAuthorizationMessage,
  proveAuthorization,
  provePriceAuthorization,
  proveSession,
  sessionMessage,
  tipAuthorizationMessage,
  eventAuthorizationMessage,
  proveEventAuthorization,
  type AuthorizedEventKind,
  proveTipAuthorization,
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
  authorization: {
    staff_id: string;
    device_id: string;
    subject: string;
    subject_id: string;
    at: string;
    message: string;
    proof: string;
  };
  price_authorization: {
    staff_id: string;
    device_id: string;
    line_id: string;
    price: number;
    at: string;
    message: string;
    proof: string;
  };
  discount_authorizations: {
    staff_id: string;
    device_id: string;
    subject: 'line_discount' | 'order_discount';
    subject_id: string;
    kind: 'percent' | 'amount' | 'courtesy';
    percent: string | null;
    qty: number | null;
    /** TM-2111: the centavos a whole-bill percent a manager allowed takes at most. */
    cap: number | null;
    /** TM-2277: the group of lines a whole-bill percent covers, or null for the whole bill. */
    scope: 'food' | 'drinks' | null;
    value: string;
    reason_code: string;
    note: string | null;
    at: string;
    message: string;
    proof: string;
  }[];
  cash_movement_authorizations: {
    staff_id: string;
    device_id: string;
    movement_id: string;
    kind: string;
    amount: number;
    shift_id: string;
    created_by: string;
    corrects_id: string | null;
    reason_code: string;
    expense_category_id: string | null;
    note: string | null;
    from_staff_id: string | null;
    from_shift_id: string | null;
    at: string;
    message: string;
    proof: string;
  }[];
  event_authorizations: {
    staff_id: string;
    device_id: string;
    event_id: string;
    kind: string;
    order_id: string;
    cycle: number;
    at: string;
    message: string;
    proof: string;
  }[];
  tip_authorization: {
    staff_id: string;
    device_id: string;
    payment_id: string;
    tip: number;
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

    it(`makes the authorization proof of a void for ${c.pin}`, async () => {
      const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
      if (keys === null) throw new Error('The right PIN was refused.');
      const a = c.authorization;
      const atMs = Date.parse(a.at);
      expect(authorizationMessage(a.staff_id, a.device_id, 'void', a.subject_id, atMs)).toBe(
        a.message,
      );
      expect(
        await proveAuthorization(keys, a.staff_id, a.device_id, 'void', a.subject_id, atMs),
      ).toBe(a.proof);
    });

    it(`makes the price authorization proof (message v2) for ${c.pin}`, async () => {
      const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
      if (keys === null) throw new Error('The right PIN was refused.');
      const a = c.price_authorization;
      const atMs = Date.parse(a.at);
      expect(priceAuthorizationMessage(a.staff_id, a.device_id, a.line_id, atMs, a.price)).toBe(
        a.message,
      );
      expect(
        await provePriceAuthorization(keys, a.staff_id, a.device_id, a.line_id, atMs, a.price),
      ).toBe(a.proof);
    });

    for (const [n, a] of c.event_authorizations.entries()) {
      it(`makes the event authorization proof (#1090, message v3) ${n} for ${c.pin}`, async () => {
        const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
        if (keys === null) throw new Error('The right PIN was refused.');
        const atMs = Date.parse(a.at);
        const kind = a.kind as AuthorizedEventKind;
        expect(
          eventAuthorizationMessage(
            a.staff_id,
            a.device_id,
            a.event_id,
            atMs,
            kind,
            a.order_id,
            a.cycle,
          ),
        ).toBe(a.message);
        expect(
          await proveEventAuthorization(
            keys,
            a.staff_id,
            a.device_id,
            a.event_id,
            atMs,
            kind,
            a.order_id,
            a.cycle,
          ),
        ).toBe(a.proof);
      });
    }

    it(`makes the tip authorization proof (#858, message v2) for ${c.pin}`, async () => {
      const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
      if (keys === null) throw new Error('The right PIN was refused.');
      const a = c.tip_authorization;
      const atMs = Date.parse(a.at);
      expect(tipAuthorizationMessage(a.staff_id, a.device_id, a.payment_id, atMs, a.tip)).toBe(
        a.message,
      );
      expect(
        await proveTipAuthorization(keys, a.staff_id, a.device_id, a.payment_id, atMs, a.tip),
      ).toBe(a.proof);
      expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
    });

    for (const [n, a] of c.cash_movement_authorizations.entries()) {
      it(`makes the cash movement authorization proof (#1030, message v2) ${n} for ${c.pin}`, async () => {
        const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
        if (keys === null) throw new Error('The right PIN was refused.');
        const atMs = Date.parse(a.at);
        const moved = {
          kind: a.kind,
          amount: a.amount,
          shiftId: a.shift_id,
          createdBy: a.created_by,
          reasonCode: a.reason_code,
          correctsId: a.corrects_id,
          expenseCategoryId: a.expense_category_id,
          note: a.note,
          // #1487: a receipt of a closed shift's cash signs the waiter and that shift too
          fromStaffId: a.from_staff_id,
          fromShiftId: a.from_shift_id,
        };
        expect(
          cashMovementAuthorizationMessage(a.staff_id, a.device_id, a.movement_id, atMs, moved),
        ).toBe(a.message);
        expect(
          await proveCashMovementAuthorization(
            keys,
            a.staff_id,
            a.device_id,
            a.movement_id,
            atMs,
            moved,
          ),
        ).toBe(a.proof);
        expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
      });
    }

    for (const [n, a] of c.discount_authorizations.entries()) {
      it(`makes the discount authorization proof (#847, #920, message v3) ${n} for ${c.pin}`, async () => {
        const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
        if (keys === null) throw new Error('The right PIN was refused.');
        const atMs = Date.parse(a.at);
        const text = { reasonCode: a.reason_code, note: a.note };
        // the percent as typed, with the zeros a person may type (`5.0000`, `012.50`), signs
        // its shortest form
        const signed: DiscountSigned =
          a.kind === 'percent'
            ? {
                kind: 'percent',
                percent: a.percent ?? a.value,
                // TM-2111: a capped whole-bill percent signs `<percent>/<cap>`
                ...(a.cap == null ? {} : { cap: a.cap }),
                // TM-2277: a whole-bill percent for one group signs `@<scope>` last
                ...(a.scope == null ? {} : { scope: a.scope }),
                ...text,
              }
            : a.kind === 'amount'
              ? { kind: 'amount', amount: Number(a.value), ...text }
              : // #1744: a courtesy on some of a line's units signs how many
                { kind: 'courtesy', ...(a.qty == null ? {} : { qty: a.qty }), ...text };
        expect(
          discountAuthorizationMessage(
            a.staff_id,
            a.device_id,
            a.subject,
            a.subject_id,
            atMs,
            signed,
          ),
        ).toBe(a.message);
        expect(
          await proveDiscountAuthorization(
            keys,
            a.staff_id,
            a.device_id,
            a.subject,
            a.subject_id,
            atMs,
            signed,
          ),
        ).toBe(a.proof);
        expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
      });
    }

    it(`refuses a wrong PIN for ${c.pin}`, async () => {
      const wrong = c.pin.replace(/^./, (d) => String((Number(d) + 1) % 10));
      expect(await checkPin(digits(wrong), c.verifier, fromBase64(c.verifier_key_b64))).toBeNull();
    });
  }

  it('signs a percent in its shortest form, like the server (#847)', () => {
    expect(discountValue({ kind: 'percent', percent: '5.0000' })).toBe('5');
    expect(discountValue({ kind: 'percent', percent: '012.50' })).toBe('12.5');
    expect(discountValue({ kind: 'percent', percent: '0.5' })).toBe('0.5');
    expect(discountValue({ kind: 'percent', percent: '100' })).toBe('100');
    expect(discountValue({ kind: 'amount', amount: 1500 })).toBe('1500');
    expect(discountValue({ kind: 'courtesy' })).toBe('-');
  });

  const first = vectors.cases.at(0);
  if (first === undefined) throw new Error('No PIN vectors.');

  it('refuses a PIN of the wrong length without telling it apart', async () => {
    const c = first;
    const key = fromBase64(c.verifier_key_b64);
    expect(await checkPin(digits(`${c.pin}0`), c.verifier, key)).toBeNull();
  });

  it('zeroes the derived key when a step after it fails', async () => {
    const c = first;
    const derived: ArrayBuffer[] = [];
    const real = crypto.subtle.deriveBits.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'deriveBits').mockImplementation(async (...args) => {
      const bits = await real(...args);
      derived.push(bits);
      return bits;
    });
    vi.spyOn(crypto.subtle, 'sign').mockRejectedValue(new Error('no crypto'));
    try {
      await expect(
        checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64)),
      ).rejects.toThrow('no crypto');
    } finally {
      vi.restoreAllMocks();
    }
    expect(derived).toHaveLength(1);
    const [bits] = derived;
    if (bits === undefined) throw new Error('No key was derived.');
    expect(new Uint8Array(bits).every((b) => b === 0)).toBe(true);
  });

  it('zeroes the messages that held a copy of the derived key', async () => {
    const c = first;
    const messages: Uint8Array[] = [];
    const real = crypto.subtle.sign.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'sign').mockImplementation(async (alg, key, data) => {
      messages.push(data as Uint8Array);
      return real(alg, key, data);
    });
    try {
      const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
      expect(keys).not.toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
    expect(messages).toHaveLength(2);
    expect(messages.every((m) => m.every((b) => b === 0))).toBe(true);
  });

  it('zeroes the proof key when the session proof fails', async () => {
    const c = first;
    const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
    if (keys === null) throw new Error('The right PIN was refused.');
    vi.spyOn(crypto.subtle, 'sign').mockRejectedValue(new Error('no crypto'));
    try {
      await expect(newPinSession(keys, 'p1', 'd1', 1_000)).rejects.toThrow('no crypto');
    } finally {
      vi.restoreAllMocks();
    }
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('zeroes the proof key after an authorization proof, also when it fails', async () => {
    const c = first;
    const a = c.authorization;
    const make = async () => {
      const keys = await checkPin(digits(c.pin), c.verifier, fromBase64(c.verifier_key_b64));
      if (keys === null) throw new Error('The right PIN was refused.');
      return keys;
    };
    const ok = await make();
    await proveAuthorization(ok, a.staff_id, a.device_id, 'void', a.subject_id, 1_000);
    expect(ok.proofKey.every((b) => b === 0)).toBe(true);

    const broken = await make();
    vi.spyOn(crypto.subtle, 'sign').mockRejectedValue(new Error('no crypto'));
    try {
      await expect(
        proveAuthorization(broken, a.staff_id, a.device_id, 'void', a.subject_id, 1_000),
      ).rejects.toThrow('no crypto');
    } finally {
      vi.restoreAllMocks();
    }
    expect(broken.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('says up front that a verifier cannot be checked', () => {
    const otherScheme = { ...first.verifier, algo: 'scrypt' } as unknown as PinVerifier;
    expect(() => {
      assertCheckable(otherScheme);
    }).toThrow(UnsupportedVerifierError);
    expect(() => {
      assertCheckable(first.verifier);
    }).not.toThrow();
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
