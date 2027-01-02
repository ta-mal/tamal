import {
  type AfterClose,
  type CashMovement,
  centavos,
  type ShiftClose,
  type ShiftReport,
} from '@tamal/api-client';
import { blank, center, row, rule, text, type Ticket, type TicketBlock } from '@tamal/escpos';
import { reasonLabel, SAFE_DROP_REASON, type TicketContext } from './context';
import { formatCentavos, formatClock, formatDate, formatDateTime, formatQty } from './format';
import { recountBlocks } from './recounts';
import {
  offMenuBlocks,
  remakeCaseBlocks,
  reversedBlocks,
  voidCaseBlocks,
} from './shiftReportCases';
import { courtesyReasonBlocks, discountBlocks } from './shiftReportDiscounts';
import { netSalesBlocks, openOrdersBlocks, tieOutBlocks } from './shiftReportOpenOrders';
import { owingOrdersBlocks } from './shiftReportOwing';
import { walkoutBlocks } from './shiftReportWalkouts';
import { paper } from './strings';
import { uncountedCorrections } from './uncounted';

/**
 * The cash shift report ("corte de caja"): what was sold, how it was paid, what moved in the
 * drawer and what was counted against what was expected.
 *
 * Every amount is the report's own (`ShiftReport`, computed by the server, or by the device
 * with `@tamal/money` while offline). Nothing is added up here but the rows that tie the sales
 * to the money (#1822, `shiftReportOpenOrders.ts`), which are differences of the report's own.
 */
export interface ShiftReportInput {
  report: ShiftReport;
  /** When it is printed (ISO). */
  printedAt: string;
  context: TicketContext;
  /**
   * #1686: list each void, remake and reversed payment under its total (the paper, the default).
   * The tablet's screen passes false: it shows them in groups that open (`CorteCases`).
   */
  detail?: boolean;
}

function movementBlocks(
  movement: CashMovement,
  context: TicketContext,
  staffNames: ShiftReport['staff_names'],
): TicketBlock[] {
  const zone = context.location.timezone;
  const label = [
    formatClock(movement.created_at, zone),
    paper.shift.movement[movement.kind],
    reasonLabel(context, movement.reason_code),
  ].join(' ');
  // The amount as the document holds it: positive for an entry, an exit or a withdrawal (the
  // word says which), and signed for a correction.
  const blocks: TicketBlock[] = [row(label, formatCentavos(movement.amount))];
  // TODO: #1696 print this note on one line (`oneLine`), as the corte's cases do
  const note = movement.note?.trim();
  if (note !== undefined && note !== '') blocks.push(text(`   ${paper.shift.note(note)}`));
  // The report names its own people: a device's list may lack someone who left.
  const by = staffNames[movement.created_by];
  if (by !== undefined) blocks.push(text(`   ${paper.shift.by(by)}`));
  const authorizer =
    movement.authorized_by === undefined || movement.authorized_by === null
      ? undefined
      : staffNames[movement.authorized_by];
  if (authorizer !== undefined) blocks.push(text(`   ${paper.shift.authorizedBy(authorizer)}`));
  return blocks;
}

/** #1656: the ids of the drops to the safe: `withdrawal` movements with `SAFE_DROP_REASON`. */
function safeDropIds(movements: readonly CashMovement[]): Set<string> {
  return new Set(
    movements
      .filter((m) => m.kind === 'withdrawal' && m.reason_code === SAFE_DROP_REASON)
      .map((m) => m.id),
  );
}

/**
 * #1656 (proposed, "retiro-fuerte"): "RETIROS A CAJA FUERTE": each drop, and each correction of one
 * as its effect on the drops (review R1: a correction that gives $25 back to the drawer reads
 * "-$25.00" here, so the lines add up to the total, unless a correction gives back more than its
 * drop: that drop counts 0, never less), the report's total (`safe_drops`), and, when the expected
 * cash is below zero, by how much (`safe_drops_over`). Nothing on a corte with no drop.
 */
function safeDropBlocks(
  report: ShiftReport,
  moves: readonly CashMovement[],
  context: TicketContext,
): TicketBlock[] {
  if (moves.length === 0) return [];
  const zone = context.location.timezone;
  const blocks: TicketBlock[] = [rule(), text(paper.shift.safeDrops, { bold: true })];
  for (const m of moves) {
    const label = `${formatClock(m.created_at, zone)} ${paper.shift.movement[m.kind]}`;
    // a correction's amount is its signed effect on the drawer: on the drops it is the opposite
    const amount = m.kind === 'correction' ? centavos(-Number(m.amount)) : m.amount;
    blocks.push(row(label, formatCentavos(amount)));
    const note = m.note?.trim();
    if (note !== undefined && note !== '') blocks.push(text(`   ${paper.shift.note(note)}`));
    const by = report.staff_names[m.created_by];
    if (by !== undefined) blocks.push(text(`   ${paper.shift.by(by)}`));
    const authorizer = m.authorized_by == null ? undefined : report.staff_names[m.authorized_by];
    if (authorizer !== undefined) blocks.push(text(`   ${paper.shift.authorizedBy(authorizer)}`));
  }
  blocks.push(row(paper.shift.safeDropsTotal, formatCentavos(report.safe_drops ?? centavos(0))));
  const over = report.safe_drops_over ?? centavos(0);
  if (over > 0) blocks.push(text(paper.shift.safeDropsOver(formatCentavos(over)), { bold: true }));
  blocks.push(text(paper.shift.safeDropsNote));
  return blocks;
}

/**
 * #1597: the dishes remade with "Rehacer" and what the dishes thrown away cost, with how many had
 * no recipe cost. Nothing when there was no remake (an older server's report has none either).
 */
function remakeBlocks(report: ShiftReport): TicketBlock[] {
  const count = report.remakes_count ?? 0;
  if (count === 0) return [];
  const without = report.remakes_without_cost ?? 0;
  const cost = report.remakes_cost ?? centavos(0);
  const blocks: TicketBlock[] = [row(paper.shift.remakes(count), formatCentavos(cost))];
  if (without > 0) blocks.push(text(paper.shift.remakesWithoutCost(without)));
  return blocks;
}

/**
 * #1632 (proposed, "como-tarjeta"): under the tips, what this drawer paid out to waiters and
 * what of its tips is still owed to them, both lines once either is not 0 (so the expected cash
 * reads honestly); none on a corte with neither (or from before v0.133.0).
 */
// TM-2298 (proposed, recommended default (blind loop r160)): first the cash tips the waiters kept,
// so the lines under "Propinas" add up: what the payouts paid of tips not in this corte is taken
// off ("Fuera de este corte"), so is what they paid that pays no tip ("Pagadas sin propina"), and
// what is left of the total prints as "Otras" (a counter sale's cash tip stays in the drawer, a
// dish refund gave a tip back, another drawer paid a tip of this one), never on a report from
// before TM-2298 (it has no kept line, so its rest would be made up).
function waiterTipBlocks(report: ShiftReport): TicketBlock[] {
  const paid = report.tips_paid_to_waiters ?? centavos(0);
  const owed = report.tips_owed_to_waiters ?? centavos(0);
  const kept = report.tips_kept_by_waiters;
  if (paid === 0 && owed === 0 && (kept ?? 0) === 0) return reversedTipBlocks(report);
  const blocks: TicketBlock[] = [];
  if (kept !== undefined) {
    blocks.push(
      row(`   ${paper.shift.tipsKeptByWaiters}`, formatCentavos(kept)),
      text(`     ${paper.shift.tipsKeptByWaitersNote}`),
    );
  }
  blocks.push(
    row(`   ${paper.shift.tipsPaidToWaiters}`, formatCentavos(paid)),
    row(`   ${paper.shift.tipsOwedToWaiters}`, formatCentavos(owed)),
  );
  // skeptic review round 1: what the payouts paid of tips not in this corte (another shift's, or
  // reversed before the close) is taken off on its own line, never folded into "Otras"
  const outside = Number(report.tips_paid_outside ?? 0);
  if (kept !== undefined && outside > 0) {
    blocks.push(
      row(`   ${paper.shift.tipsPaidOutside}`, formatCentavos(centavos(-outside))),
      text(`     ${paper.shift.tipsPaidOutsideNote}`),
    );
  }
  // round 2: and what the payouts paid that pays no tip at all (wrong waiter, held, a second
  // payout, more than its tips), for a manager to check
  const unmatched = Number(report.tips_paid_unmatched ?? 0);
  if (kept !== undefined && unmatched > 0) {
    blocks.push(
      row(`   ${paper.shift.tipsPaidUnmatched}`, formatCentavos(centavos(-unmatched))),
      text(`     ${paper.shift.tipsPaidUnmatchedNote}`),
    );
  }
  // whole centavos in BigInt (each line is within the money cap, their sum need not be), the
  // rest then held within the cap so a corte near it still prints (skeptic review round 3)
  const sum =
    BigInt(report.tips) -
    BigInt(kept ?? 0) -
    BigInt(paid) -
    BigInt(owed) +
    BigInt(outside) +
    BigInt(unmatched);
  const cap = BigInt(Number.MAX_SAFE_INTEGER);
  const rest = Number(sum > cap ? cap : sum < -cap ? -cap : sum);
  if (kept !== undefined && rest !== 0) {
    blocks.push(
      row(`   ${paper.shift.tipsOther}`, formatCentavos(centavos(rest))),
      text(`     ${paper.shift.tipsOtherNote}`),
    );
  }
  return [...blocks, ...reversedTipBlocks(report)];
}

/**
 * #1592 (proposed, "pagada-sin-ganar"): the tips paid to waiters whose payment was refunded or
 * reversed since, each by waiter and folio, and that a manager decides; none on a corte with
 * none (or from before v0.136.0).
 */
function reversedTipBlocks(report: ShiftReport): TicketBlock[] {
  const sum = report.tips_paid_reversed ?? centavos(0);
  if (sum === 0) return [];
  const blocks: TicketBlock[] = [row(`   ${paper.shift.tipsPaidReversed}`, formatCentavos(sum))];
  for (const item of report.tips_paid_reversed_items ?? []) {
    const who = report.staff_names[item.staff_id] ?? '?';
    blocks.push(row(`     ${who} ${item.folio}`, formatCentavos(item.tip)));
  }
  const left = report.tips_paid_reversed_omitted ?? 0;
  if (left > 0) blocks.push(text(`     ${paper.shift.omitted(left)}`));
  blocks.push(text(`     ${paper.shift.tipsPaidReversedNote}`));
  return blocks;
}

/**
 * Each courtesy under the sum (#169, #847): the dish, the reason in words, who gave it. #1751
 * (proposed, "cortesia-cuantas"): with the units it freed beside the dish, as a void's and a
 * remake's ("A-0003 1 Gringa": one of two comped, #1744).
 */
// TODO: #1785 print "1 de 2" (needs the line's quantity on the row) and "kg" for a weighed dish.
function courtesyBlocks(report: ShiftReport, context: TicketContext): TicketBlock[] {
  const blocks: TicketBlock[] = [];
  for (const item of report.courtesy_items ?? []) {
    const dish = paper.shift.caseDish(item.folio, formatQty(item.qty), item.name);
    blocks.push(row(`   ${dish}`, formatCentavos(item.amount)));
    blocks.push(
      text(`      ${paper.shift.courtesyReason(reasonLabel(context, item.reason_code))}`),
    );
    // A courtesy always names its people on paper: one the report cannot name prints `?`, as
    // the cashier does, never a missing line (an audit gap nobody would see).
    const unknown = '?';
    // #1800: and when
    const time = formatClock(item.at, context.location.timezone);
    blocks.push(text(`      ${paper.shift.givenBy(report.staff_names[item.by] ?? unknown, time)}`));
    if (item.authorized_by != null) {
      const who = report.staff_names[item.authorized_by] ?? unknown;
      blocks.push(text(`      ${paper.shift.authorizedBy(who)}`));
    }
  }
  const left = report.courtesy_items_omitted ?? 0;
  if (left > 0) blocks.push(text(`   ${paper.shift.omitted(left)}`));
  return blocks;
}

/** #1250: the cash waiters took at the table and handed in, one line per person. */
function handInBlocks(report: ShiftReport): TicketBlock[] {
  const listed = report.hand_ins ?? [];
  const omitted = report.hand_ins_omitted ?? 0;
  if (listed.length === 0 && omitted === 0) return [];
  const blocks: TicketBlock[] = [
    rule(),
    text(paper.shift.handIns, { bold: true }),
    text(paper.shift.handInsNote),
  ];
  for (const entry of listed) {
    // never a missing line: a person the report cannot name prints `?`
    const who = report.staff_names[entry.staff_id] ?? '?';
    blocks.push(row(paper.shift.handInRow(who, entry.count), formatCentavos(entry.amount)));
    if (entry.tips > 0)
      blocks.push(row(`   ${paper.shift.methodTips}`, formatCentavos(entry.tips)));
    const received = entry.received ?? 0;
    if (received > 0)
      blocks.push(row(`   ${paper.shift.handInReceived}`, formatCentavos(centavos(received))));
    // #1522: what another open shift's drawer received of it (it is in that drawer)
    const elsewhere = entry.received_elsewhere ?? 0;
    if (elsewhere > 0)
      blocks.push(
        row(`   ${paper.shift.handInReceivedElsewhere}`, formatCentavos(centavos(elsewhere))),
      );
    // #1487: what a later shift received of what this close left (it is in that drawer)
    const later = entry.received_after_close ?? 0;
    if (later > 0)
      blocks.push(row(`   ${paper.shift.handInReceivedLater}`, formatCentavos(centavos(later))));
    // #1502: what a manager wrote off (in no drawer): shown, never as owed
    const off = entry.written_off ?? 0;
    if (off > 0)
      blocks.push(row(`   ${paper.shift.handInWrittenOff}`, formatCentavos(centavos(off))));
    // #1824: what she handed over here of payments reversed since (the drawer gives it back)
    const reverted = entry.reverted ?? 0;
    if (reverted > 0)
      blocks.push(row(`   ${paper.shift.handInReverted}`, formatCentavos(centavos(reverted))));
    // #1475, #1485: the report says what she still owes (a refund can change it); a report from
    // before v0.93.0 has no `pending`
    const pending = entry.pending ?? Math.max(0, entry.amount + entry.tips - received);
    if (pending > 0) {
      blocks.push(
        row(paper.shift.handInPending(who), formatCentavos(centavos(pending)), { bold: true }),
      );
    }
  }
  if (omitted > 0) blocks.push(text(paper.shift.omitted(omitted)));
  return blocks;
}

/** The QR payments a device made, apart from the money (#950): who entered each one. */
function qrInReviewBlocks(report: ShiftReport): TicketBlock[] {
  const listed = report.qr_in_review ?? [];
  const omitted = report.qr_in_review_omitted ?? 0;
  if (listed.length === 0 && omitted === 0) return [];
  const blocks: TicketBlock[] = [
    rule(),
    text(paper.shift.qrInReview, { bold: true }),
    text(paper.shift.qrInReviewNote),
  ];
  for (const entry of listed) {
    blocks.push(row(entry.folio, formatCentavos(entry.amount)));
    if (entry.tip > 0) blocks.push(row(`   ${paper.shift.strayTip}`, formatCentavos(entry.tip)));
    // never a missing line: a person the report cannot name prints `?`
    blocks.push(text(`   ${paper.shift.by(report.staff_names[entry.created_by] ?? '?')}`));
  }
  if (omitted > 0) blocks.push(text(paper.shift.omitted(omitted)));
  blocks.push(
    row(paper.shift.qrInReviewTotal, formatCentavos(report.qr_in_review_amount ?? centavos(0))),
  );
  // the tips of every row, listed or not (#954)
  const tips = report.qr_in_review_tips ?? centavos(0);
  if (tips > 0) blocks.push(row(paper.shift.qrInReviewTips, formatCentavos(tips)));
  return blocks;
}

function paidIntoClosedBlocks(report: ShiftReport, context: TicketContext): TicketBlock[] {
  const listed = report.paid_into_closed ?? [];
  const omitted = report.paid_into_closed_omitted ?? 0;
  if (listed.length === 0 && omitted === 0) return [];
  const blocks: TicketBlock[] = [rule(), text(paper.shift.paidIntoClosed, { bold: true })];
  for (const entry of listed) blocks.push(...afterCloseRow(entry, report.shift.id, context));
  if (omitted > 0) blocks.push(text(paper.shift.omitted(omitted)));
  return blocks;
}

function movedSalesBlocks(report: ShiftReport): TicketBlock[] {
  const listed = report.moved_sales ?? [];
  const omitted = report.moved_sales_omitted ?? 0;
  if (listed.length === 0 && omitted === 0) return [];
  const words = paper.shift.movedSale;
  const blocks: TicketBlock[] = [rule(), text(paper.shift.movedSales, { bold: true })];
  for (const sale of listed) {
    const amount = formatCentavos(sale.amount);
    const other = sale.other_cashier_id ?? null;
    const who = other === null ? undefined : report.staff_names[other];
    const cameIn = sale.to_shift_id === report.shift.id;
    let sentence: string;
    if (cameIn) {
      sentence =
        sale.from_shift_id === null
          ? words.fromNone(amount)
          : who === undefined
            ? words.fromOther(amount)
            : words.from(amount, who);
    } else {
      sentence =
        sale.to_shift_id === null
          ? words.toNone(amount)
          : who === undefined
            ? words.toOther(amount)
            : words.to(amount, who);
    }
    blocks.push(text(`${sale.folio} ${sentence}`));
  }
  if (omitted > 0) blocks.push(text(paper.shift.omitted(omitted)));
  return blocks;
}

/**
 * The close whose count and note are printed: the one the "counted cash" stands on, chosen
 * by the shift's state and not by amount alone (a recount can have the same amount as the
 * kept close). A manager's resolution: the close with the resolved amount, the kept one
 * first. Held (`sync_conflict`): the kept close. Otherwise the standing recount, else the
 * close. None when no close has the amount (a manager entered it): no stale list.
 */
function standingClose(report: ShiftReport): ShiftClose | undefined {
  const { shift } = report;
  const has = (close: ShiftClose | null | undefined): close is ShiftClose =>
    close !== undefined && close !== null && close.counted_cash === report.counted_cash;
  let candidates: (ShiftClose | null | undefined)[];
  // A resolution with no count cleared the shift while it was open: it decides nothing here.
  if (
    shift.resolution !== undefined &&
    shift.resolution !== null &&
    shift.resolution.counted_cash !== null
  ) {
    candidates = [shift.close, shift.recount?.close, ...(shift.received ?? []).map((r) => r.close)];
  } else if (shift.flags?.includes('sync_conflict')) {
    candidates = [shift.close];
  } else {
    candidates = [shift.recount?.close, shift.close];
  }
  return candidates.find(has);
}

function afterCloseRow(entry: AfterClose, shiftId: string, context: TicketContext): TicketBlock[] {
  const label = [
    formatClock(entry.at, context.location.timezone),
    paper.shift.afterCloseKind[entry.kind],
    entry.folio,
  ].join(' ');
  const blocks: TicketBlock[] = [
    row(label, entry.amount === undefined ? '' : formatCentavos(entry.amount)),
  ];
  if (entry.kind === 'paid' && entry.drawer_shift_id !== undefined) {
    const words =
      entry.drawer_shift_id === null
        ? paper.shift.drawerNone
        : entry.drawer_shift_id === shiftId
          ? paper.shift.drawerHere
          : paper.shift.drawerElsewhere;
    blocks.push(text(`   ${words}`));
  }
  return blocks;
}

function afterCloseBlocks(report: ShiftReport, context: TicketContext): TicketBlock[] {
  const listed = report.after_close ?? [];
  const omitted = report.after_close_omitted ?? 0;
  if (listed.length === 0 && omitted === 0) return [];
  const blocks: TicketBlock[] = [rule(), text(paper.shift.afterClose, { bold: true })];
  for (const entry of listed) blocks.push(...afterCloseRow(entry, report.shift.id, context));
  if (omitted > 0) blocks.push(text(paper.shift.omitted(omitted)));
  return blocks;
}

/**
 * #1679 (proposed, "devolver-platillo"): the dishes this drawer refunded on closed bills: the
 * total, then one line per refund (folio, method, amount, the tip given back, "revisar" when it
 * went over or, #1689, when no manager's PIN for it was proven); none on a corte with none (or
 * from before v0.151.0).
 */
function refundBlocks(report: ShiftReport): TicketBlock[] {
  const listed = report.dish_refund_items ?? [];
  const omitted = report.dish_refund_items_omitted ?? 0;
  if (listed.length === 0 && omitted === 0) return [];
  const blocks: TicketBlock[] = [
    rule(),
    row(paper.shift.refunds, formatCentavos(report.dish_refunds ?? centavos(0)), { bold: true }),
  ];
  const tips = report.dish_refund_tips ?? centavos(0);
  if (tips > 0) blocks.push(row(`   ${paper.shift.refundTip}`, formatCentavos(tips)));
  for (const entry of listed) {
    blocks.push(
      row(`${entry.folio} ${paper.bill.method[entry.method]}`, formatCentavos(entry.amount)),
    );
    if (entry.tip > 0) blocks.push(row(`   ${paper.shift.refundTip}`, formatCentavos(entry.tip)));
    // #1689: and when the server could not prove a manager allowed it (`unverified`)
    if (entry.over === true || entry.unverified === true) {
      blocks.push(text(`   ${paper.shift.refundReview}`));
    }
  }
  if (omitted > 0) blocks.push(text(paper.shift.omitted(omitted)));
  return blocks;
}

/** An amount with its sign in front: "+$50.00", "-$10.00", "$0.00". */
function signed(amount: number): string {
  return `${amount > 0 ? '+' : ''}${formatCentavos(centavos(amount))}`;
}

/**
 * #1810 (proposed, "corregir-cambio"): the change corrections of this drawer's cash sales under
 * "Cambio corregido": the total it moved in the drawer ("Debía haber" already holds it), then
 * per sale the folio and what it moved, who recorded it and when, the change due and the change
 * given. One the server marked counts nowhere and says so; none on a corte with none (or from
 * before v0.203.0).
 */
function changeFixBlocks(report: ShiftReport, context: TicketContext): TicketBlock[] {
  const listed = report.change_fix_items ?? [];
  const omitted = report.change_fix_items_omitted ?? 0;
  if (listed.length === 0 && omitted === 0) return [];
  const zone = context.location.timezone;
  const blocks: TicketBlock[] = [
    rule(),
    row(paper.shift.changeFixed, signed(report.change_fixed ?? 0), { bold: true }),
  ];
  for (const entry of listed) {
    const counted = entry.counted !== false;
    blocks.push(
      counted ? row(entry.folio, signed(entry.difference)) : text(entry.folio, { bold: true }),
    );
    const manager =
      entry.authorized_by === undefined || entry.authorized_by === null
        ? undefined
        : report.staff_names[entry.authorized_by];
    const line = paper.shift.changeFixLine(
      report.staff_names[entry.by] ?? '?',
      formatClock(entry.at, zone),
      formatCentavos(entry.change),
      formatCentavos(entry.change_given),
    );
    blocks.push(
      text(
        `   ${manager === undefined ? line : `${line} · ${paper.shift.changeFixAuthorized(manager)}`}`,
      ),
    );
    if (!counted) blocks.push(text(`   ${paper.shift.changeFixNotCounted}`));
  }
  if (omitted > 0) blocks.push(text(paper.shift.omitted(omitted)));
  return blocks;
}

function strayBlocks(report: ShiftReport): TicketBlock[] {
  const listed = report.stray_payments ?? [];
  const omitted = report.stray_payments_omitted ?? 0;
  if (listed.length === 0 && omitted === 0) return [];
  const blocks: TicketBlock[] = [rule(), text(paper.shift.strays, { bold: true })];
  for (const stray of listed) {
    blocks.push(
      row(`${stray.folio} ${paper.bill.method[stray.method]}`, formatCentavos(stray.amount)),
    );
    if (stray.tip > 0) blocks.push(row(`   ${paper.shift.strayTip}`, formatCentavos(stray.tip)));
  }
  if (omitted > 0) blocks.push(text(paper.shift.omitted(omitted)));
  return blocks;
}

export function shiftReportTicket(input: ShiftReportInput): Ticket {
  const { report, context } = input;
  const detail = input.detail ?? true;
  const { shift } = report;
  const zone = context.location.timezone;
  const close = shift.close ?? null;

  const blocks: TicketBlock[] = [
    center(paper.shift.heading, { bold: true, size: 'tall' }),
    center(context.businessName),
    center(report.location_name),
  ];
  if (shift.status === 'open')
    blocks.push(center(paper.shift.partial, { invert: true, bold: true }));
  // A shift held for `sync_conflict`, or whose close does not add up (`totals_mismatch`, which a
  // close summed from a float the shift never had raises), waits for a person: its numbers can
  // change (#841).
  if (shift.flags?.some((flag) => flag === 'sync_conflict' || flag === 'totals_mismatch'))
    blocks.push(center(paper.shift.inReview, { invert: true, bold: true }));
  blocks.push(
    rule(),
    row(paper.shift.cashier, report.cashier_name),
    row(paper.shift.businessDate, formatDate(shift.business_date)),
    row(paper.shift.opened, formatDateTime(shift.opened_at, zone)),
  );
  if (close !== null) blocks.push(row(paper.shift.closed, formatDateTime(close.at, zone)));
  // #1510: a corte another person closed (a manager) names who did, apart from the cashier
  if (close !== null && close.by !== shift.opened_by) {
    blocks.push(row(paper.shift.closedBy, report.staff_names[close.by] ?? '?'));
  }

  // #1822 (proposed, "mesas-abiertas"): the tables open at the cut, first
  blocks.push(...openOrdersBlocks(report));
  // #2168 (proposed): the closed bills that still owe, a bag handed out unpaid among them
  blocks.push(...owingOrdersBlocks(report));

  blocks.push(
    rule(),
    text(paper.shift.sales, { bold: true }),
    // #1822: less this drawer's refunds
    ...netSalesBlocks(report),
    // #1822: the tax is of the closed bills' sales, before refunds: said so when there is one
    row(
      (report.dish_refunds ?? 0) > 0 ? paper.shift.taxClosedSales : paper.shift.tax,
      formatCentavos(report.tax),
    ),
    row(paper.shift.discounts, formatCentavos(report.discounts)),
    // #1800 (proposed, "descuentos-en-corte"): by reason, then each; the screen lists them apart
    ...discountBlocks(report, context, detail),
    row(paper.shift.courtesies, formatCentavos(report.courtesies)),
    ...courtesyReasonBlocks(report, context, detail),
    ...(detail ? courtesyBlocks(report, context) : []),
    row(paper.shift.voids(report.voids_count), formatCentavos(report.voids_amount)),
    ...(detail ? voidCaseBlocks(report, context) : []),
    ...remakeBlocks(report),
    ...(detail ? remakeCaseBlocks(report, context) : []),
    ...(detail ? offMenuBlocks(report) : []),
    ...reversedBlocks(report, context, detail),
    row(paper.shift.tips, formatCentavos(report.tips)),
    ...waiterTipBlocks(report),
    row(paper.shift.ordersClosed, String(report.orders_closed)),
    row(paper.shift.ordersCancelled, String(report.orders_cancelled)),
    row(paper.shift.ordersReopened, String(report.orders_reopened)),
    // #1994 (proposed, "fuga-gerente"): the bills a guest left without paying, out of the sales
    ...walkoutBlocks(report),
    rule(),
    text(paper.shift.byMethod, { bold: true }),
  );
  for (const method of report.by_method) {
    blocks.push(
      row(
        paper.shift.methodCount(paper.bill.method[method.method], method.count),
        formatCentavos(method.amount),
      ),
    );
    if (method.tips > 0)
      blocks.push(row(`   ${paper.shift.methodTips}`, formatCentavos(method.tips)));
  }

  if (context.cardsNoReference !== undefined && context.cardsNoReference.count > 0)
    blocks.push(
      row(
        paper.shift.cardNoReference(context.cardsNoReference.count),
        formatCentavos(context.cardsNoReference.amount),
      ),
    );

  // #1888 (proposed): what each delivery app pays, already in "Otro" above; never cash
  if (context.deliveryApps !== undefined && context.deliveryApps.length > 0) {
    blocks.push(text(paper.shift.deliveryApps));
    for (const app of context.deliveryApps)
      blocks.push(
        row(`   ${paper.shift.methodCount(app.app, app.count)}`, formatCentavos(app.amount)),
      );
  }

  // What ties net sales to the money above (contract 03 section 5.5 rule 4), only when there is
  // something to tie; #1822: as rows that add up to what was charged
  blocks.push(...tieOutBlocks(report));

  blocks.push(
    ...refundBlocks(report),
    ...changeFixBlocks(report, context),
    ...handInBlocks(report),
    ...qrInReviewBlocks(report),
  );

  // #1656 (proposed, "retiro-fuerte"): the drops to the safe (and their corrections) apart
  const drops = safeDropIds(report.cash_movements);
  const inDrops = (m: CashMovement) =>
    drops.has(m.id) || (m.corrects_id != null && drops.has(m.corrects_id));
  blocks.push(...safeDropBlocks(report, report.cash_movements.filter(inDrops), context));

  const others = report.cash_movements.filter((m) => !inDrops(m));
  blocks.push(rule(), text(paper.shift.movements, { bold: true }));
  if (others.length === 0) blocks.push(text(paper.shift.noMovements));
  // #1758, #1760: read from every movement of the shift, drops included (a chain may pass one)
  const ignored = uncountedCorrections(report.cash_movements);
  // TM-2278 (proposed, "salida-aviso"): the Salidas the report marks (none from an older server)
  const overDrawer = new Set(report.over_drawer_cash_outs ?? []);
  const belowZero = formatCentavos(centavos(Math.max(0, -Number(report.expected_cash))));
  for (const movement of others) {
    blocks.push(...movementBlocks(movement, context, report.staff_names));
    const why = ignored.get(movement.id);
    if (why === 'payout') blocks.push(text(`   ${paper.shift.payoutFixIgnored}`));
    if (why === 'elsewhere') blocks.push(text(`   ${paper.shift.fixElsewhere}`));
    if (overDrawer.has(movement.id) && report.expected_cash < 0)
      blocks.push(text(`   ${paper.shift.cashOutOver(belowZero)}`, { bold: true }));
  }

  blocks.push(
    rule(),
    text(paper.shift.drawer, { bold: true }),
    row(paper.shift.openingFloat, formatCentavos(report.opening_float)),
    row(paper.shift.expected, formatCentavos(report.expected_cash)),
  );
  if (report.counted_cash !== undefined && report.counted_cash !== null) {
    blocks.push(row(paper.shift.counted, formatCentavos(report.counted_cash)));
  }
  const difference = report.difference;
  if (difference !== undefined && difference !== null) {
    const label =
      difference > 0 ? paper.shift.over : difference < 0 ? paper.shift.short : paper.shift.exact;
    blocks.push(row(label, formatCentavos(difference), { bold: true, size: 'tall' }));
  }

  const standing = standingClose(report);
  // #175 (proposed, "recontar-pin"): the first count beside every recount, with who allowed it
  blocks.push(...recountBlocks(report, standing, context));
  const counted = standing?.counted ?? [];
  if (counted.length > 0) {
    blocks.push(rule(), text(paper.shift.count, { bold: true }));
    for (const each of counted) {
      blocks.push(text(paper.shift.countLine(each.count, formatCentavos(each.denomination))));
    }
  }
  const note = standing?.note?.trim();
  if (note !== undefined && note !== '') blocks.push(text(paper.shift.note(note)));

  blocks.push(...paidIntoClosedBlocks(report, context));
  blocks.push(...movedSalesBlocks(report));
  blocks.push(...afterCloseBlocks(report, context));
  blocks.push(...strayBlocks(report));

  blocks.push(
    rule(),
    blank(2),
    rule(),
    center(paper.shift.signCashier),
    blank(2),
    rule(),
    center(paper.shift.signManager),
    blank(),
    center(paper.shift.printed(formatDateTime(input.printedAt, zone))),
    blank(),
  );

  return {
    kind: 'shift_report',
    title: paper.shift.title(report.cashier_name, formatDate(shift.business_date)),
    blocks,
    copyLabel: paper.copy,
  };
}
