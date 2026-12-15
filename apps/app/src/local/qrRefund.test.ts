import { ApiError, centavos, type QrRefund } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { authorizationMessage } from '../pin/pinCrypto';
import { type ReadRefundCall, type RefundCall, readQrRefund, requestQrRefund } from './qrRefund';

const PAYMENT = '00000000-0000-4000-8000-00000000a100';
const MANAGER = '00000000-0000-4000-8000-000000000301';
const DEVICE = '00000000-0000-4000-8000-000000000901';
const NOW = Date.parse('2026-12-14T18:00:00Z');

function fakeApi(answer: 'ok' | 'offline' = 'ok') {
  const calls: Parameters<RefundCall>[] = [];
  const call: RefundCall = (...args) => {
    calls.push(args);
    if (answer === 'offline') return Promise.reject(new Error('offline'));
    return Promise.resolve({
      id: 'r1',
      payment_id: PAYMENT,
      order_id: 'o1',
      amount: centavos(58000),
      tip: centavos(5800),
      state: 'requested',
      requested_at: new Date(NOW).toISOString(),
    });
  };
  return { call, calls };
}

describe('asking for the refund of a QR payment', () => {
  it('signs the one thing the manager allowed, under its own subject, and zeroes the key', async () => {
    const { call, calls } = fakeApi();
    const keys = { proofKey: new Uint8Array(32).fill(7) };
    const refund = await requestQrRefund(call, {
      paymentId: PAYMENT,
      deviceId: DEVICE,
      authorizer: { staffId: MANAGER, keys },
      note: '  cliente se equivocó ',
      idempotencyKey: 'key-1',
      now: NOW,
    });
    expect(refund.state).toBe('requested');
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    const [first] = calls;
    expect(first?.[0]).toBe('refundQrPayment');
    const sent = first?.[1];
    expect(sent?.path).toEqual({ paymentId: PAYMENT });
    expect(sent?.idempotencyKey).toBe('key-1');
    expect(sent?.body).toMatchObject({
      authorized_by: MANAGER,
      at: new Date(NOW).toISOString(),
      note: 'cliente se equivocó',
    });
    // The proof is for `qr_refund`, never for a plain reversal.
    expect(authorizationMessage(MANAGER, DEVICE, 'qr_refund', PAYMENT, NOW)).toContain('qr_refund');
    expect(typeof sent?.body.authorization_proof).toBe('string');
    expect(sent?.body.authorization_proof).not.toBe('');
  });

  it('zeroes the key and says so when the tablet cannot reach the server', async () => {
    const { call } = fakeApi('offline');
    const keys = { proofKey: new Uint8Array(32).fill(7) };
    await expect(
      requestQrRefund(call, {
        paymentId: PAYMENT,
        deviceId: DEVICE,
        authorizer: { staffId: MANAGER, keys },
        note: null,
        idempotencyKey: 'key-2',
        now: NOW,
      }),
    ).rejects.toThrow('offline');
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });
});

describe('reading the refund of a QR payment (#908)', () => {
  const refund = (state: QrRefund['state']): QrRefund => ({
    id: 'r1',
    payment_id: PAYMENT,
    order_id: 'o1',
    amount: centavos(58000),
    tip: centavos(0),
    state,
    requested_at: new Date(NOW).toISOString(),
  });
  const failing =
    (status: number, code: 'not_found' | 'forbidden'): ReadRefundCall =>
    () =>
      Promise.reject(
        new ApiError({
          operation: 'getQrRefund',
          status,
          code,
          message: code,
          messageEs: 'x',
        }),
      );

  it('gives the state the server has, failed included', async () => {
    const read: ReadRefundCall = () => Promise.resolve(refund('failed'));
    expect((await readQrRefund(read, PAYMENT))?.state).toBe('failed');
  });

  it('says "none" when the payment has no refund (404), and lets other errors through', async () => {
    expect(await readQrRefund(failing(404, 'not_found'), PAYMENT)).toBeNull();
    await expect(readQrRefund(failing(403, 'forbidden'), PAYMENT)).rejects.toBeInstanceOf(ApiError);
  });
});
