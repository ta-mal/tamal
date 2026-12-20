import { type Centavos, type Order } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';
import { activeQrCheckouts } from '../../../local/qrPay';
import { formatCentavos, S } from '../../../strings';

/**
 * The money still held on an order (live payments, tips included), in centavos. A cancelled
 * order that holds some was paid on a tablet that had not pulled the cancel (#1142): the server
 * stores both, never refusing the sale (contract section 5).
 */
export function moneyKeptOn(order: Order | null): number {
  if (order === null) return 0;
  return cappedSum(
    (order.payments ?? [])
      .filter((p) => p.reversal == null)
      .map((p) => (p.amount + (p.tip ?? 0)) as Centavos),
  );
}

/**
 * What the screen says when the order under an open pay sheet was cancelled, or joined to
 * another table, on another tablet (#1128). `lastOpen` is the order as the screen last saw it
 * open: while a guest's QR payment it showed is still under way, that payment may yet be
 * captured, so the screen does not say that nothing was charged. A cancelled order that still
 * holds money says so and what to do (#1142).
 */
export function lostUnderSheetBody(
  lastOpen: Order | null,
  nowMs: number,
  current: Order | null = null,
): string {
  const kept = current?.status === 'cancelled' ? moneyKeptOn(current) : 0;
  if (kept > 0) return S.pos.orderScreen.cancelledPaidBody(formatCentavos(kept));
  return lastOpen !== null && activeQrCheckouts(lastOpen, nowMs).length > 0
    ? S.pos.orderScreen.lostWhilePayingQr
    : S.pos.orderScreen.lostWhilePayingBody;
}
