/**
 * The client's half of the POS sync contract (docs/tamal/03-api-contract.md section 5), as
 * pure functions on the types of `@tamal/api-client`:
 *
 * - `orders.ts`, `shifts.ts`: every change a device may make to an order, a shift or a cash
 *   movement. They make the ids, set the clocks, keep the lines in order and compute the
 *   amounts, so the code that calls them cannot break a rule of section 5.3.
 * - `merge.ts`: the server's merge rules (`packages/pos-core`), for the one case the device
 *   needs them: a pull that brings a document with changes here that were not pushed yet.
 * - `instant.ts`, `businessDate.ts`, `uuid.ts`: time and ids as the contract wants them.
 *
 * No database and no network: the app's local store (`apps/app/src/local`) saves what these
 * return. See the README for how the two implementations of the merge are kept the same.
 */
export { businessDate } from './businessDate';
export { isPosError, PosError, type PosErrorCode } from './errors';
export {
  compareInstants,
  epochMicros,
  epochMillis,
  instantFromMicros,
  instantOf,
  laterOf,
  nextClock,
  wireInstant,
} from './instant';
export {
  canonicalOrder,
  CHECK_FIELDS,
  CLOCKS,
  LINE_FIELDS,
  mergeCashMovement,
  mergeOrder,
  mergeShift,
  ORDER_FIELDS,
  PAYMENT_FIELDS,
  SHIFT_FIELDS,
} from './merge';
export {
  type Actor,
  addLine,
  addPayment,
  assignTo,
  type Authorization,
  cancelIfEmpty,
  cancelOrder,
  closeOrder,
  type DiscountInput,
  type LineInput,
  moveLines,
  type MoveTarget,
  moveToTable,
  type OpenOrder,
  openOrder,
  type PaymentInput,
  type Reason,
  recordPrint,
  recordTicket,
  removeLine,
  reopenOrder,
  replaceLine,
  type TicketEvent,
  type TicketKind,
  reversePayment,
  sendLines,
  setChannel,
  setGuests,
  setLineDiscount,
  setOrderDiscount,
  setOrderNote,
  splitEqually,
  UNSENT_REASON,
  unsplit,
  type VoidLine,
  voidLine,
} from './orders';
export {
  cashCorrection,
  cashMovement,
  type CashMovementInput,
  type CloseShift,
  closeShift,
  type CorrectionInput,
  type OpenShift,
  openShift,
  type ShiftCash,
  shiftCash,
  type ShiftPayment,
} from './shifts';
export { uuidv7 } from './uuid';
