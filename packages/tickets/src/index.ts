/**
 * What Tamal prints. Each template is a pure function from documents of the contract
 * (`@tamal/api-client`) to a `Ticket` layout (`@tamal/escpos`), which is then rendered twice
 * from the same value: to the bytes of a printer and to the preview on the screen.
 *
 * - `kitchenTicket`: the ticket of one station for one "enviar" (#166).
 * - `billTicket`, `receiptTicket`: the bill before paying and the receipt after (#174).
 * - `shiftReportTicket`: the cash shift report (#175).
 * - `testTicket`: the test print of the printer setup screen (#167).
 *
 * No template does arithmetic on money: it prints the amounts the document carries.
 * See docs/tamal/07-printing.md.
 */
export { type BillInput, billTicket, receiptTicket } from './bill';
export {
  CHANGE_EXTRAS_REASON,
  type DeliveryAppTotal,
  destinationOf,
  HAND_IN_REASON,
  reasonLabel,
  SAFE_DROP_REASON,
  type TicketContext,
  TIP_PAYOUT_REASON,
  WRITE_OFF_REASONS,
  type WriteOffReason,
} from './context';
export {
  formatCentavos,
  formatClock,
  formatDate,
  formatDateTime,
  formatDeduction,
  formatLineQty,
  formatPercent,
  formatQty,
  formatRate,
} from './format';
export { type KitchenTicketInput, kitchenTicket } from './kitchen';
export {
  type AllergyClearTicketInput,
  allergyClearTicket,
  correctionWords,
} from './kitchenCorrection';
export { firstCount, recountedAlone, recountPeople, recountsOf, standingAlone } from './recounts';
export { type ShiftReportInput, shiftReportTicket } from './shiftReport';
export { oneLine, reversalReason } from './shiftReportCases';
export { billOf, discountValue } from './shiftReportDiscounts';
export { paper } from './strings';
export {
  allergyParts,
  allergyWords,
  type TableAllergy,
  type TableAllergyCorrections,
  tableAllergyCorrectionsOf,
  tableAllergyOf,
} from './tableAllergy';
export { type TestTicketInput, testTicket } from './testPage';
