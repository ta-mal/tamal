import type { Order } from '@tamal/api-client';
import { activeQrCheckouts } from '../../../local/qrPay';
import { S } from '../../../strings';

/**
 * What the screen says when the order under an open pay sheet was cancelled, or joined to
 * another table, on another tablet (#1128). `lastOpen` is the order as the screen last saw it
 * open: while a guest's QR payment it showed is still under way, that payment may yet be
 * captured, so the screen does not say that nothing was charged.
 */
export function lostUnderSheetBody(lastOpen: Order | null, nowMs: number): string {
  return lastOpen !== null && activeQrCheckouts(lastOpen, nowMs).length > 0
    ? S.pos.orderScreen.lostWhilePayingQr
    : S.pos.orderScreen.lostWhilePayingBody;
}
