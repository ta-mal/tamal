import type { QrRefund, QrRefundRequest } from '@tamal/api-client';
import { type PinKeys, proveAuthorization } from '../pin/pinCrypto';

/** The one call a refund makes: the app's client, with the tablet's device token. */
export type RefundCall = (
  name: 'refundQrPayment',
  args: { path: { paymentId: string }; body: QrRefundRequest; idempotencyKey: string },
) => Promise<QrRefund>;

export interface RefundInput {
  paymentId: string;
  /** This tablet: the proof is made for the device that asks (contract 5.7). */
  deviceId: string;
  /** The manager who typed their PIN; `keys` makes the one proof and is zeroed whatever happens. */
  authorizer: { staffId: string; keys: PinKeys };
  note: string | null;
  /** One per sheet: a retry of the same ask gets the same refund, never a second one. */
  idempotencyKey: string;
  now: number;
}

/**
 * A manager's full refund of a QR payment (#880, contract section 9). Online only: nothing is
 * saved on the tablet. The reversal arrives in a later pull once the provider confirms. The
 * proof signs `qr_refund` for this payment, so a reversal's proof can never ask for money back.
 */
export async function requestQrRefund(call: RefundCall, input: RefundInput): Promise<QrRefund> {
  const { staffId, keys } = input.authorizer;
  try {
    const proof = await proveAuthorization(
      keys,
      staffId,
      input.deviceId,
      'qr_refund',
      input.paymentId,
      input.now,
    );
    const note = input.note?.trim() ?? '';
    return await call('refundQrPayment', {
      path: { paymentId: input.paymentId },
      body: {
        authorized_by: staffId,
        authorization_proof: proof,
        at: new Date(input.now).toISOString(),
        ...(note === '' ? {} : { note }),
      },
      idempotencyKey: input.idempotencyKey,
    });
  } finally {
    keys.proofKey.fill(0);
  }
}
