/**
 * Printing on thermal printers, with no printer and no screen in it: pure functions.
 *
 * - `ticket.ts`: a ticket as a layout (text, rows, rules), independent of any printer.
 * - `profile.ts`: what differs between printers (commands, columns, code page numbers).
 * - `compose.ts`: the layout wrapped and aligned for one paper width, as lines.
 * - `encode.ts`: those lines as the bytes of one printer (ESC/POS or Star Line Mode).
 * - `status.ts`: asking a printer how it is and whether it finished a job.
 * - `builder.ts`, `kitchenTicket.ts`: the spike's encoder (#138), used by the diagnostics screen.
 */
export {
  type Align,
  drawerKickBytes,
  EscPosBuilder,
  PAPER_58MM,
  PAPER_80MM,
  type PaperProfile,
  type Scale,
  wrapText,
} from './builder';
export { type CodePage, decodeByte, encodeText, printedWidth, toPrintable } from './codepage';
export {
  cellsPerLine,
  type ComposedLine,
  type ComposedTicket,
  composeTicket,
  ticketToText,
} from './compose';
export { countLines, encodeComposed, encodeTicket, type JobOptions } from './encode';
export {
  type KitchenTicket,
  type KitchenTicketLine,
  type KitchenTicketOptions,
  renderKitchenTicket,
} from './kitchenTicket';
export {
  type Beeper,
  codePagesOf,
  columnChoices,
  type CutMode,
  type Dialect,
  type PaperWidth,
  previewProfile,
  PRINTER_MODELS,
  type PrinterModel,
  type PrinterProfile,
  type PrinterSettings,
  resolveProfile,
} from './profile';
export {
  type CompletionMark,
  mergeStatus,
  type PrinterFault,
  type PrinterStatus,
  problemOf,
  type StatusProblem,
  type StatusProtocol,
  statusProtocol,
  type StatusQuery,
  UNKNOWN_STATUS,
} from './status';
export {
  blank,
  type BlankBlock,
  center,
  QR_MAX_CHARS,
  type QrBlock,
  qr,
  row,
  type RowBlock,
  rule,
  type RuleBlock,
  text,
  type TextBlock,
  type Ticket,
  type TicketAlign,
  type TicketBlock,
  type TicketKind,
  type TicketSize,
  type TicketStyle,
} from './ticket';
