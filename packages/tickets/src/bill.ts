import type {
  Centavos,
  Check,
  DecimalString,
  Order,
  OrderLine,
  Payment,
  Totals,
} from '@tamal/api-client';
import { blank, center, qr, row, rule, type Ticket, type TicketBlock } from '@tamal/escpos';
import {
  billBalance,
  chargedOf,
  courtesyUnitsOf,
  type CreditShare,
  creditShares,
  shareParts,
} from '@tamal/money';
import { destinationOf, staffName, type TicketContext } from './context';
import {
  formatCentavos,
  formatDateTime,
  formatDeduction,
  formatLineQty,
  formatPercent,
  formatRate,
} from './format';
import { paper } from './strings';

/**
 * What the customer is handed: the bill before paying ("precuenta") and the receipt after
 * ("ticket de venta"). The same layout, and the receipt adds the payments.
 *
 * Every amount printed is one the order already carries (`amounts` of a line, `totals` of a
 * check or of the order, the fields of a payment), computed once by `@tamal/money`. Nothing
 * is added, subtracted or multiplied here: a number that is not on the document is not
 * printed. The exceptions are what a payment on another check covers of a check (#1058),
 * which `@tamal/money` computes (`creditShares`), and what a tipped payment charged (#1787,
 * `chargedOf`).
 */
export interface BillInput {
  /** The order as `computeOrder` left it. */
  order: Order;
  /**
   * One check of a split, by id. Left out: the whole order (and, when it is split, the list
   * of its checks).
   */
  checkId?: string;
  /** When it is printed (ISO). A receipt prints the closing time instead when the order has one. */
  printedAt: string;
  context: TicketContext;
  /**
   * Suggested tips for a bill, already computed by the caller: a suggestion is arithmetic,
   * so it cannot be made here. Left out, none are printed.
   */
  tipSuggestions?: readonly { percent: DecimalString; amount: Centavos }[];
  /**
   * #905: the one-time pay link the server made for this bill's check (`CheckPayLink.url`),
   * printed as a QR. Only a bill ("precuenta") of one check (or of an unsplit order) carries
   * it, and only a link of the product's own page; anything else prints no QR. It is a
   * one-time secret: nothing but the printer's bytes ever holds it.
   */
  payUrl?: string;
  /**
   * #905: pay at the table is on but the link could not be made (the tablet is offline, or the
   * server does not hold the order yet): the bill prints one short line instead of the QR.
   */
  payUnavailable?: boolean;
  /**
   * #1787: a receipt of a whole closed order reprinted after its dish refunds: what they gave
   * back and what the bill is worth now (`@tamal/money`'s `billAfterRefunds`, the figures the
   * closed account shows). Left out or null: no refund lines.
   */
  refunds?: { refunded: Centavos; now: Centavos } | null;
}

const PAY_LINK_PAGE = 'https://tamal.app/p#';
/** Printed under the QR, so a guest sees the domain they are about to open (a swapped sticker). */
const PAY_DOMAIN = 'tamal.app';

/** A voided line and a line a later one replaced both count for nothing: neither is billed. */
const live = (line: OrderLine): boolean =>
  (line.void === undefined || line.void === null) &&
  (line.superseded_by === undefined || line.superseded_by === null);
const stands = (payment: Payment): boolean =>
  payment.reversal === undefined || payment.reversal === null;
const bySeq = (a: Check, b: Check): number => a.seq - b.seq;

/** The checks the split has now. One the split left behind (`in_split: false`) is not a bill. */
function splitChecks(order: Order): Check[] {
  return order.checks.filter((check) => check.in_split !== false).sort(bySeq);
}

function header(input: BillInput, title: string, when: string): TicketBlock[] {
  const { order, context } = input;
  const receipt = context.location.receipt;
  // The contract (03 section 5.6): the trade name, else the location's name. Never the tenant's.
  const tradeName = receipt?.trade_name?.trim();
  const blocks: TicketBlock[] = [
    center(tradeName === undefined || tradeName === '' ? context.location.name : tradeName, {
      bold: true,
      size: 'tall',
    }),
  ];
  for (const line of [
    receipt?.legal_name,
    receipt?.rfc ? paper.bill.rfc(receipt.rfc) : null,
    receipt?.address,
    receipt?.phone ? paper.bill.phone(receipt.phone) : null,
  ]) {
    if (line !== undefined && line !== null && line.trim() !== '') blocks.push(center(line));
  }
  const guests =
    order.guests !== undefined && order.guests !== null ? ` · ${paper.guests(order.guests)}` : '';
  const waiter = staffName(context, order.assigned_to);
  blocks.push(
    rule(),
    center(title, { bold: true }),
    row(paper.folio(order.folio), formatDateTime(when, context.location.timezone)),
    row(destinationOf(order) + guests, waiter === null ? '' : paper.bill.servedBy(waiter)),
  );
  return blocks;
}

/** #1618: a check's part of a dish checks share, as `@tamal/money`'s `shareParts` gives it. */
interface SharePart {
  parts: number;
  total: number;
  discount: number;
}

function lineBlocks(
  order: Order,
  line: OrderLine,
  context: TicketContext,
  part?: SharePart,
): TicketBlock[] {
  const qty = formatLineQty(line, context.weightItems);
  const blocks: TicketBlock[] = [
    part === undefined
      ? row(`${qty} ${line.name}`, formatCentavos(line.amounts.gross))
      : row(
          `${paper.bill.sharePart(part.parts, line.qty === '1' ? null : qty)} ${line.name}`,
          formatCentavos((part.total + part.discount) as Centavos),
        ),
  ];
  // #1930: a dish the menu does not have says so under its line.
  if (context.offMenuItems?.has(line.menu_item_id) === true) {
    blocks.push(row(`   ${paper.bill.offMenu}`, ''));
  }
  // #1286: every choice is printed, so a guest checks the bill against what they asked for: a
  // modifier that costs something with a "+", a free one ("Maíz") plain, then the dish's note.
  for (const modifier of line.modifiers ?? []) {
    const times = modifier.qty !== undefined && modifier.qty > 1 ? `${modifier.qty} x ` : '';
    const costs = modifier.price_delta !== undefined && modifier.price_delta !== 0;
    blocks.push(row(`   ${costs ? '+ ' : ''}${times}${modifier.name}`, ''));
  }
  const note = line.note?.trim();
  if (note !== undefined && note !== '') blocks.push(row(`   ${paper.bill.note(note)}`, ''));
  const discount = line.discount;
  if (discount) {
    // #1744: a courtesy on some of the units says how many: "Cortesía 1 de 2"
    const units = courtesyUnitsOf(line);
    const label =
      discount.kind === 'percent' && discount.percent
        ? paper.bill.discountPercent(formatPercent(discount.percent))
        : units !== null
          ? paper.bill.courtesyOf(units, Number(line.qty))
          : paper.bill.discountKind[discount.kind];
    // With a discount on the whole order too, the line's amount mixes both: the total
    // discount is printed once, below, and the line only says that it has its own.
    const hasOrderDiscount = order.discount !== undefined && order.discount !== null;
    const amount = part === undefined ? line.amounts.discount : (part.discount as Centavos);
    blocks.push(row(`   ${label}`, hasOrderDiscount ? '' : formatDeduction(amount)));
  }
  return blocks;
}

function taxLabel(lines: readonly OrderLine[]): string {
  const rates = new Set(lines.map((line) => formatRate(line.tax_rate)));
  const [only] = rates;
  return rates.size === 1 && only !== undefined ? paper.bill.taxAt(only) : paper.bill.tax;
}

function totalsBlocks(totals: Totals, lines: readonly OrderLine[]): TicketBlock[] {
  const blocks: TicketBlock[] = [];
  if (totals.discount > 0) {
    blocks.push(row(paper.bill.discount, formatDeduction(totals.discount)));
  }
  blocks.push(
    row(paper.bill.total, formatCentavos(totals.total), { bold: true, size: 'tall' }),
    row(paper.bill.subtotal, formatCentavos(totals.subtotal)),
    row(taxLabel(lines), formatCentavos(totals.tax)),
  );
  return blocks;
}

/**
 * #1058 (proposed): when what another check of the table was paid above its own due covers part
 * of this check, the credit and what is still owed. The amounts come from `creditShares`
 * (`@tamal/money`), the same rule Cobrar and the QR checkout use. A bill ("precuenta") also
 * prints what is left when it is nothing; a receipt prints it only when something is owed.
 */
function creditBlocks(
  share: CreditShare | undefined,
  receipt: boolean,
  paidOnCheck: number,
): TicketBlock[] {
  if (share === undefined || share.taken <= 0) return [];
  const blocks: TicketBlock[] = [];
  // #1061: a bill whose check already holds a payment shows it, so the lines add up on paper.
  if (!receipt && paidOnCheck > 0) {
    blocks.push(row(paper.bill.paid, formatCentavos(paidOnCheck as Centavos)));
  }
  blocks.push(row(paper.bill.credit, formatDeduction(share.taken as Centavos)));
  if (!receipt) {
    blocks.push(row(paper.bill.due, formatCentavos(share.net as Centavos), { bold: true }));
  }
  return blocks;
}

function paymentBlocks(payment: Payment, check: Check | undefined): TicketBlock[] {
  const reference = payment.reference?.trim();
  const label = [
    paper.bill.method[payment.method],
    reference === undefined || reference === '' ? null : reference,
    check === undefined ? null : `(${paper.bill.check(check.seq)})`,
  ]
    .filter((part) => part !== null)
    .join(' ');
  const blocks: TicketBlock[] = [row(label, formatCentavos(payment.amount))];
  if (payment.tip !== undefined && payment.tip > 0) {
    blocks.push(row(`   ${paper.bill.tip}`, formatCentavos(payment.tip)));
  }
  if (payment.tendered !== undefined && payment.tendered !== null) {
    blocks.push(row(`   ${paper.bill.tendered}`, formatCentavos(payment.tendered)));
  } else if (payment.tip !== undefined && payment.tip > 0) {
    // #1787: what the payment charged, as the guest's card slip and the closed account say it
    blocks.push(row(`   ${paper.bill.charged}`, formatCentavos(chargedOf(payment))));
  }
  if (payment.change !== undefined && payment.change !== null && payment.change > 0) {
    blocks.push(row(`   ${paper.bill.change}`, formatCentavos(payment.change)));
  }
  return blocks;
}

/**
 * #2135: a dish renamed in the menu while the table had it prints under one name, the newest a
 * line of that dish and price took (the menu's now: an unsent line follows the menu, a new one
 * takes its name), so the guest never reads one dish as two. The kitchen tickets keep each
 * line's own name. #1930: a dish not on the menu keeps the name the waiter typed: every such line
 * shares one hidden item, so two of one price are still two dishes.
 */
function renamedTo(
  lines: readonly OrderLine[],
  offMenuItems: ReadonlySet<string> | undefined,
): (line: OrderLine) => OrderLine {
  const newest = new Map<string, OrderLine>();
  const keyOf = (line: OrderLine) => `${line.menu_item_id}:${String(line.price)}`;
  const offMenu = (line: OrderLine) => offMenuItems?.has(line.menu_item_id) === true;
  for (const line of lines) {
    if (offMenu(line)) continue;
    const held = newest.get(keyOf(line));
    if (held === undefined || Date.parse(line.created_at) >= Date.parse(held.created_at)) {
      newest.set(keyOf(line), line);
    }
  }
  return (line) => {
    if (offMenu(line)) return line;
    const name = newest.get(keyOf(line))?.name ?? line.name;
    return name === line.name ? line : { ...line, name };
  };
}

function build(input: BillInput, paid: boolean): Ticket {
  const { order, context } = input;
  const checks = splitChecks(order);
  const check =
    input.checkId === undefined
      ? undefined
      : order.checks.find((candidate) => candidate.id === input.checkId);
  if (input.checkId !== undefined && check === undefined) {
    throw new Error(`The order ${order.folio} has no check ${input.checkId}.`);
  }
  const equal = order.split_mode === 'equal';
  const allLines = (order.lines ?? []).filter(live);
  const newestNamed = renamedTo(allLines, context.offMenuItems);
  // In an equal split every check shares every line; otherwise a check owns its lines.
  // #1289: in a split by seat a dish with no seat is no check's own: each check prints its part.
  const bySeat = order.split_mode === 'by_seat';
  // #1618: a dish some checks share prints on each of their bills, with that check's part.
  const parts = new Map<string, SharePart>();
  if (check !== undefined && !equal) {
    // #1695: the dishes the same checks share are one pool, so a check's parts add up to it.
    const pooled = shareParts(order.lines ?? [], order.checks);
    for (const line of allLines) {
      const part = pooled.get(line.id)?.find((each) => each.checkId === check.id);
      if (part !== undefined) parts.set(line.id, part);
    }
  }
  const sharedByChecks = (line: OrderLine) => (line.share_check_ids ?? []).length > 0;
  const lines =
    check === undefined || equal
      ? allLines
      : allLines.filter((line) =>
          sharedByChecks(line)
            ? parts.has(line.id)
            : line.check_id === check.id && !(bySeat && line.seat == null),
        );
  const sharedLines = bySeat
    ? allLines.filter((line) => line.seat == null && !sharedByChecks(line))
    : [];
  const totals = check === undefined ? order.totals : check.totals;
  // What a payment on another check of the table covers of this one (#1058).
  const shares = creditShares(order.checks);
  const share = check === undefined ? undefined : shares.get(check.id);
  const when = paid && order.closed_at ? order.closed_at : input.printedAt;

  const blocks = header(input, paid ? paper.bill.receipt : paper.bill.bill, when);
  if (check !== undefined && checks.length > 1) {
    // #1429: a check split by seat is the seat's ("Asiento 2"), as the strip names it.
    const seats = new Set(lines.map((line) => line.seat));
    const [seat] = [...seats];
    blocks.push(
      center(
        bySeat && seats.size === 1 && seat != null
          ? paper.bill.seat(seat)
          : paper.bill.checkOf(check.seq, checks.length),
        { bold: true },
      ),
    );
  }
  blocks.push(rule());
  for (const line of lines) {
    blocks.push(...lineBlocks(order, newestNamed(line), input.context, parts.get(line.id)));
  }
  if (check !== undefined && sharedLines.length > 0 && check.in_split !== false) {
    // What is left of the check once its own dishes are taken out is its part of the shared
    // ones (#1429: said with their names, so the guest knows what the amount is for).
    const own = lines.reduce(
      (sum, line) => sum + (parts.get(line.id)?.total ?? line.amounts.net),
      0,
    );
    const names = [...new Set(sharedLines.map((line) => newestNamed(line).name))].join(', ');
    blocks.push(
      row(
        paper.bill.sharedPart(names, checks.length),
        formatCentavos((check.totals.total - own) as Centavos),
      ),
    );
  }
  blocks.push(rule());

  if (check !== undefined && equal) {
    // The lines above are the table's; this bill is one equal part of them.
    blocks.push(row(paper.bill.tableTotal, formatCentavos(order.totals.total)));
  }
  // #1369: on a check split by seat the IVA label reads its own dishes and the shared ones.
  const taxed =
    check !== undefined && check.in_split !== false ? [...lines, ...sharedLines] : lines;
  blocks.push(...totalsBlocks(totals, taxed));
  if (!paid) {
    blocks.push(...creditBlocks(share, false, totals.paid));
    // #1266: a part payment on the order or on this check, as the bill on screen says it. A
    // check that another check's credit covers already printed its own lines above.
    const balance = billBalance(order, input.checkId);
    if (balance !== null) {
      blocks.push(
        row(paper.bill.paid, formatCentavos(balance.paid)),
        row(paper.bill.due, formatCentavos(balance.due), { bold: true }),
      );
    }
  }

  if (check === undefined && checks.length > 1) {
    blocks.push(rule());
    for (const each of checks) {
      const label = each.equal_part
        ? paper.bill.checkPart(each.equal_part.part, each.equal_part.parts)
        : paper.bill.check(each.seq);
      blocks.push(row(label, formatCentavos(each.totals.total)));
      const left = shares.get(each.id);
      if (left !== undefined && left.taken > 0) {
        blocks.push(row(`   ${paper.bill.due}`, formatCentavos(left.net as Centavos)));
      }
    }
  }

  if (paid) {
    const payments = (order.payments ?? [])
      .filter(stands)
      .filter((payment) => check === undefined || payment.check_id === check.id);
    if (payments.length > 0) {
      blocks.push(rule());
      for (const payment of payments) {
        const of =
          check === undefined && checks.length > 1
            ? order.checks.find((candidate) => candidate.id === payment.check_id)
            : undefined;
        blocks.push(...paymentBlocks(payment, of));
      }
      if (totals.tip > 0) {
        blocks.push(row(paper.bill.tips, formatCentavos(totals.tip), { bold: true }));
      }
    }
    // #1787: a dish refund is the whole order's (its payment may be any check's)
    if (check === undefined && input.refunds != null) {
      blocks.push(
        row(paper.bill.refunded, formatDeduction(input.refunds.refunded)),
        row(paper.bill.totalNow, formatCentavos(input.refunds.now), { bold: true }),
      );
    }
    if (totals.due > 0) {
      blocks.push(row(paper.bill.paid, formatCentavos(totals.paid)));
      blocks.push(...creditBlocks(share, true, totals.paid));
      // A check whose due another check's payment covers prints what is left, not its gross due.
      const owed = share === undefined ? totals.due : share.net;
      if (owed > 0) {
        blocks.push(row(paper.bill.due, formatCentavos(owed as Centavos), { bold: true }));
      }
    }
  } else if (input.tipSuggestions !== undefined && input.tipSuggestions.length > 0) {
    blocks.push(rule(), center(paper.bill.tipSuggested));
    for (const suggestion of input.tipSuggestions) {
      blocks.push(row(formatPercent(suggestion.percent), formatCentavos(suggestion.amount)));
    }
  }

  // One QR per bill of one check (an unsplit order has one): a split table's whole bill does not
  // say which check a guest would pay.
  if (!paid && (check !== undefined || checks.length === 1)) {
    if (input.payUrl?.startsWith(PAY_LINK_PAGE) === true) {
      blocks.push(
        rule(),
        center(paper.bill.payQr, { bold: true }),
        qr(input.payUrl),
        center(PAY_DOMAIN),
      );
    } else if (input.payUnavailable === true) {
      blocks.push(rule(), center(paper.bill.payQrOff));
    }
  }

  blocks.push(rule());
  const footer = context.location.receipt?.footer?.trim();
  if (footer !== undefined && footer !== '') blocks.push(center(footer));
  // The fiscal state of one check; for a whole order, of its only check.
  const fiscal = (check ?? (checks.length === 1 ? checks[0] : undefined))?.fiscal_status ?? 'none';
  blocks.push(center(paper.bill.fiscal[paid ? fiscal : 'none']), blank());

  const destination = destinationOf(order);
  return {
    kind: paid ? 'receipt' : 'bill',
    title: paid
      ? paper.bill.titleReceipt(destination, order.folio)
      : paper.bill.titleBill(destination, order.folio),
    blocks,
    copyLabel: paper.copy,
  };
}

/** The bill a customer asks for before paying ("precuenta"). */
export function billTicket(input: BillInput): Ticket {
  return build(input, false);
}

/**
 * The receipt of a paid order ("ticket de venta"), with its payments, tips and change.
 * `openDrawer` pulses the cash drawer first: the caller sets it when cash was taken.
 */
export function receiptTicket(input: BillInput & { openDrawer?: boolean }): Ticket {
  const ticket = build(input, true);
  return input.openDrawer === true ? { ...ticket, openDrawer: true } : ticket;
}
