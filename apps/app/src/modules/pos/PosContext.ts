import type { Permission } from '@tamal/api-client';
import { createContext, useContext } from 'react';
import type { PayLinkCall } from '../../local/payLink';
import type { ReadRefundCall, RefundCall } from '../../local/qrRefund';
import type { Authority } from '../../pin/authority';

/**
 * Who is selling and on which tablet: what every fact of an order records (contract 5.3).
 * Provided by the home screen once a person has typed their PIN on a paired tablet; absent in
 * the manager's browser, which holds no local database.
 */
export interface PosContextValue {
  /** The person at the screen (the PIN session's staff member). */
  staffId: string;
  /** This tablet: the `device_id` of every order, line and event it writes. */
  deviceId: string;
  /** The tablet's folio prefix (`A` gives folios like `A-0001`). */
  folioPrefix: string;
  /** What the person's role holds (`GET /v1/me` once it answered): `pos.pay` gates paying (#727). */
  permissions: readonly Permission[];
  /** Who may allow a void with their PIN, and how that PIN is checked (#168). */
  authority: Authority;
  /** #880: asks the server to refund a QR payment (online only); the tablet saves nothing. */
  refundQr: RefundCall;
  /** #908: reads how a QR refund stands (a `failed` one is shown, and may be asked again). */
  readRefundQr: ReadRefundCall;
  /** #905: asks for a check's one-time pay link when the pre-check prints (device token). */
  payLink: PayLinkCall;
}

export const PosContext = createContext<PosContextValue | null>(null);

export function usePosContext(): PosContextValue | null {
  return useContext(PosContext);
}
