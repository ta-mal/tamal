import type { Permission, PinSession, PosStaff } from '@tamal/api-client';
import { createContext, useContext } from 'react';
import type { PayLinkCall } from '../../local/payLink';
import type { ReadRefundCall, RefundCall } from '../../local/qrRefund';
import type { Authority } from '../../pin/authority';
import type { FacturaDoneCall } from './cash/pendingFacturas';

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
  /**
   * #1449: the person is a waiter of a location that lets waiters collect: the cash she takes is
   * hers to hand over to the cashier (`Payment.at_table`), not the drawer's until it is received.
   */
  collectsAtTable?: boolean;
  /**
   * #1664: the PIN session this person typed their PIN in. A cook (`pos.sold_out`) marks a dish
   * agotado from Cocina with it, with no manager's PIN. Absent in tests that need none.
   */
  pinSession?: PinSession;
  /**
   * #1884: the people of this tablet's location as the tablet holds them (a PIN only as a
   * verifier, never the digits): a manager's Caja names those with no PIN. Absent in tests.
   */
  staff?: readonly PosStaff[] | null;
  /** Who may allow a void with their PIN, and how that PIN is checked (#168). */
  authority: Authority;
  /** #880: asks the server to refund a QR payment (online only); the tablet saves nothing. */
  refundQr: RefundCall;
  /** #908: reads how a QR refund stands (a `failed` one is shown, and may be asked again). */
  readRefundQr: ReadRefundCall;
  /** #905: asks for a check's one-time pay link when the pre-check prints (device token). */
  payLink: PayLinkCall;
  /**
   * #1904: marks a guest's factura request done with the manager's PIN session in the body (the
   * device token: a PIN session may not write outside `/v1/pos/*`). Absent in tests that need none.
   */
  markFacturaDone?: FacturaDoneCall;
}

export const PosContext = createContext<PosContextValue | null>(null);

export function usePosContext(): PosContextValue | null {
  return useContext(PosContext);
}
