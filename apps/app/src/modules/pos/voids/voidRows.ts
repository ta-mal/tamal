import type { Centavos, DecimalString, VoidsReport } from '@tamal/api-client';
import { CHANGE_EXTRAS_REASON, formatClock, formatQty, paper } from '@tamal/tickets';
import { formatCentavos, S } from '../../../strings';

/**
 * #1970 (proposed, recommended default "anulaciones-del-dia"; waiter loop r90): one void as a
 * manager reads it after the bill is paid, in the open order's own words (#168, #1216): what and
 * where ("1 Cerveza · Mesa 2", else the bill's folio), the amount, then "19:02 · Anuló Ana ·
 * Autorizó Marisol" and "Se capturó mal · No se preparó". The corte's "Cancelaciones" group and
 * "Ventas de hoy" list the same rows: the corte from its report (`void_items`), Ventas de hoy
 * from the server (`GET /v1/reports/voids`).
 */

/** What a row says about one void, whoever worked it out. */
export interface VoidFacts {
  key: string;
  name: string;
  qty: DecimalString;
  amount: Centavos;
  /** The table ("Mesa 2"), else the bill's folio. */
  where: string;
  /** Who took it off; `?` when nobody can name them. */
  by: string;
  /** The manager whose PIN allowed it; '' when nobody had to. */
  allowed: string;
  at: string;
  reason: string;
  prepared: boolean;
  /** #2049: a quick void (sender, seconds after Enviar, no PIN): the line says so. */
  quick?: boolean;
  note: string | null | undefined;
}

export interface VoidRow {
  key: string;
  title: string;
  amount: string;
  lines: string[];
}

const UNKNOWN = '?';

/** The name of `id` in `names`, `?` when it has none (an audit gap must show, never vanish). */
export function nameIn(names: Readonly<Record<string, string>>, id: string): string {
  return Object.hasOwn(names, id) ? (names[id] ?? UNKNOWN) : UNKNOWN;
}

/** The allowing manager's name, '' when no PIN was asked (the open order's rule, #1216). */
export function allowedIn(
  names: Readonly<Record<string, string>>,
  id: string | null | undefined,
): string {
  return id == null ? '' : nameIn(names, id);
}

/** The bill's table in `tables` (order id to table), else its folio. */
export function whereOf(
  tables: Readonly<Record<string, string>> | undefined,
  orderId: string,
  folio: string,
): string {
  const table = tables !== undefined && Object.hasOwn(tables, orderId) ? tables[orderId] : null;
  return table == null || table.trim() === '' ? folio : table;
}

/**
 * The words of a void's reason: the location's (`reasons`, code to label), else Tamal's own for a
 * code it writes itself ("Cambió extras", #1831, as the corte says it), else the code as sent.
 */
export function voidReason(reasons: Readonly<Record<string, string>>, code: string): string {
  if (Object.hasOwn(reasons, code)) return reasons[code] ?? code;
  return code === CHANGE_EXTRAS_REASON ? paper.shift.changeExtrasReason : code;
}

/** A note as one line: a device could send line breaks. */
function oneLine(note: string | null | undefined): string {
  return (note ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * The rows of the server's day of voids (`GET /v1/reports/voids`), oldest first: the people by
 * the answer's own `staff_names`, the reasons by the location's words (`reasons`, code to label).
 */
export function dayVoidRows(
  report: VoidsReport,
  reasons: Readonly<Record<string, string>>,
  timeZone: string,
): VoidRow[] {
  const names = report.staff_names;
  return report.items.map((v) =>
    voidRow(
      {
        key: v.line_id,
        name: v.name,
        qty: v.qty,
        amount: v.amount,
        where: v.table_label != null && v.table_label.trim() !== '' ? v.table_label : v.folio,
        by: nameIn(names, v.by),
        allowed: allowedIn(names, v.authorized_by),
        at: v.at,
        reason: voidReason(reasons, v.reason_code),
        prepared: v.was_prepared,
        quick: v.quick === true && v.authorized_by == null,
        note: v.note,
      },
      timeZone,
    ),
  );
}

/** The row of one void, its clock in `timeZone` (the location's). */
export function voidRow(facts: VoidFacts, timeZone: string): VoidRow {
  const note = oneLine(facts.note);
  return {
    key: facts.key,
    title: `${formatQty(facts.qty)} ${facts.name} · ${facts.where}`,
    amount: formatCentavos(facts.amount),
    lines: [
      facts.quick === true && facts.allowed === ''
        ? S.pos.ticket.voidedByQuick(facts.by, formatClock(facts.at, timeZone))
        : S.pos.ticket.voidedBy(facts.by, facts.allowed, formatClock(facts.at, timeZone)),
      S.pos.ticket.voidedWhy(facts.reason, facts.prepared),
      ...(note === '' ? [] : [S.pos.ticket.voidedNote(note)]),
    ],
  };
}
