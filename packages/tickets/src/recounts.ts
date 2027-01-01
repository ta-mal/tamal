import type { Shift, ShiftClose, ShiftReport } from '@tamal/api-client';
import { row, rule, text, type TicketBlock } from '@tamal/escpos';
import type { TicketContext } from './context';
import { formatCentavos, formatClock } from './format';
import { paper } from './strings';

/**
 * #175 (proposed, "recontar-pin"; design 08 section 6.2): the first count of a closed drawer and
 * every recount of it, as the corte prints them side by side. The server's twin is
 * `tamal_pos_core.recount_pin` (`recounts_of`; the first count is its kept close).
 */

const sameClose = (a: ShiftClose, b: ShiftClose): boolean =>
  Date.parse(a.at) === Date.parse(b.at) && a.by === b.by && a.counted_cash === b.counted_cash;

function closesOf(shift: Shift): ShiftClose[] {
  const all = [shift.close, shift.recount?.close, ...(shift.received ?? []).map((r) => r.close)];
  return all.filter((c): c is ShiftClose => c != null);
}

/**
 * The first count: the kept close the server holds (`close`, set once: the earliest). On the
 * tablet whose own recount replaced `close` until the next pull, the earliest close with no
 * reason it holds (`received`). Null: still open, or the tablet holds only a recount.
 */
export function firstCount(shift: Shift): ShiftClose | null {
  const close = shift.close ?? null;
  if (close?.recount_reason == null) return close;
  const firsts = closesOf(shift).filter((c) => c.recount_reason == null);
  firsts.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return firsts[0] ?? null;
}

/** Every recount of the shift the document holds, each once, by instant. */
export function recountsOf(shift: Shift): ShiftClose[] {
  const found: ShiftClose[] = [];
  for (const close of closesOf(shift)) {
    if (close.recount_reason == null) continue;
    if (!found.some((seen) => sameClose(seen, close))) found.push(close);
  }
  return found.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * TM-2264 (proposed, recommended default "recuento-marcado"): the recounts by the person who closed
 * the shift that she allowed herself, as the only manager with a PIN at the location (the server
 * stores one only after checking that from its own staff records). The corte prints "Recontado sin
 * segundo gerente · <name>" and Alertas lists them. The server's twin is
 * `tamal_pos_core.recount_pin.recounted_alone`.
 */
export function recountedAlone(shift: Shift): ShiftClose[] {
  const closer = firstCount(shift)?.by ?? shift.close?.by;
  if (closer === undefined) return [];
  return recountsOf(shift).filter((c) => c.by === closer && c.authorized_by === c.by);
}

/**
 * TM-2264: the server's standing recount (`Shift.recount`) when it is one of `recountedAlone`, and
 * the count stands on it: no manager fixed the count and the shift is not held. What Alertas lists
 * for the owner; a self-allowed recount that never stood (held, or one a manager's count replaced)
 * is not. Null otherwise.
 */
export function standingAlone(shift: Shift): ShiftClose | null {
  const stood = shift.recount?.close;
  if (stood == null || shift.resolution?.counted_cash != null) return null;
  if ((shift.flags ?? []).includes('sync_conflict')) return null;
  return recountedAlone(shift).find((c) => sameClose(c, stood)) ?? null;
}

/** Who the corte names for the recounts: each one's person and who allowed it. */
export function recountPeople(shift: Shift): string[] {
  return recountsOf(shift).flatMap((c) =>
    c.authorized_by == null ? [c.by] : [c.by, c.authorized_by],
  );
}

/**
 * "CONTEOS DEL CAJÓN": the first count, then each recount with who counted, who allowed it and
 * when, and why. `standing`: the close the counted cash stands on; a recount that is not it
 * does not count (in review while the shift is held; else a later count or a manager's
 * clearance stands). Nothing when nobody counted again.
 */
export function recountBlocks(
  report: ShiftReport,
  standing: ShiftClose | undefined,
  context: TicketContext,
): TicketBlock[] {
  const { shift } = report;
  const recounts = recountsOf(shift);
  if (recounts.length === 0) return [];
  const zone = context.location.timezone;
  const name = (who: string) => report.staff_names[who] ?? '?';
  const blocks: TicketBlock[] = [rule(), text(paper.shift.counts, { bold: true })];
  const first = firstCount(shift);
  if (first !== null) {
    blocks.push(
      row(paper.shift.firstCount(formatClock(first.at, zone)), formatCentavos(first.counted_cash)),
      text(`   ${paper.shift.countedBy(name(first.by))}`),
    );
  }
  for (const close of recounts) {
    const time = formatClock(close.at, zone);
    const stands = standing !== undefined && sameClose(standing, close);
    // Review of #175: the corte vouches for a manager only on a recount that stands on a shift the
    // server raised no doubt about (a recount taken as the first close stands though its proof
    // failed: `identity_unverified`, or its approver may not: `permission_missing`); another one
    // names the manager without vouching for them.
    const flags = shift.flags ?? [];
    const vouched =
      stands && !flags.includes('identity_unverified') && !flags.includes('permission_missing');
    // TM-2264: the only manager with a PIN allowed her own recount
    const alone = close.authorized_by === close.by && first !== null && close.by === first.by;
    const allowed =
      close.authorized_by != null
        ? alone && vouched
          ? paper.shift.recountAlone(name(close.by))
          : vouched
            ? paper.shift.recountApproved(name(close.authorized_by), time)
            : paper.shift.recountUnconfirmed(name(close.authorized_by))
        : first !== null && close.by === first.by
          ? paper.shift.recountNoPin
          : null;
    blocks.push(
      row(paper.shift.recount(time), formatCentavos(close.counted_cash)),
      text(`   ${paper.shift.countedBy(name(close.by))}`),
    );
    if (allowed !== null) blocks.push(text(`   ${allowed}`));
    blocks.push(text(`   ${paper.shift.recountReason(close.recount_reason ?? '')}`));
    if (!stands) {
      const held = flags.includes('sync_conflict');
      blocks.push(text(`   ${held ? paper.shift.recountNotCounted : paper.shift.recountSet}`));
    }
  }
  return blocks;
}
