/**
 * Sample documents of the demo restaurant, for the previews of the printer setup screen and
 * for the tests of the templates. They are whole documents of the contract, and every amount
 * of an order is computed by `@tamal/money`, exactly as the POS will hand them over.
 *
 * Nothing here is a real restaurant, a real person or a real price.
 */
import {
  centavos,
  type Check,
  decimal,
  type Discount,
  type LineModifier,
  type Order,
  type OrderLine,
  type Payment,
  type ShiftReport,
  type Station,
} from '@tamal/api-client';
import type { Ticket } from '@tamal/escpos';
import { computeOrder } from '@tamal/money';
import { billTicket, receiptTicket } from './bill';
import type { TicketContext } from './context';
import { kitchenTicket } from './kitchen';
import { shiftReportTicket } from './shiftReport';

const id = (kind: number, n: number): string =>
  `00000000-0000-7000-8000-${String(kind * 10_000_000 + n).padStart(12, '0')}`;

const at = (time: string): string => `2026-12-01T${time}:00-06:00`;

const ANA = id(7, 1);
const BETO = id(7, 2);
const DEVICE = id(7, 3);
const LOCATION = id(7, 4);
const SHIFT = id(7, 5);

export const SAMPLE_KITCHEN: Pick<Station, 'id' | 'name' | 'kind'> = {
  id: id(8, 1),
  name: 'Cocina',
  kind: 'kitchen',
};
export const SAMPLE_BAR: Pick<Station, 'id' | 'name' | 'kind'> = {
  id: id(8, 2),
  name: 'Barra',
  kind: 'bar',
};

export const SAMPLE_CONTEXT: TicketContext = {
  businessName: 'Taquería El Güero',
  location: {
    name: 'Centro',
    timezone: 'America/Mexico_City',
    receipt: {
      trade_name: 'Taquería El Güero',
      legal_name: 'Taquería El Güero S.A. de C.V.',
      rfc: 'TEG200101AAA',
      address: 'Av. Juárez 123, Centro, Guadalajara, Jal.',
      phone: '33 0000 0000',
      footer: '¡Gracias por su visita!',
    },
  },
  staff: { [ANA]: 'Ana', [BETO]: 'Beto' },
  reasons: {
    wrong_item: 'Se capturó mal',
    supplier_payment: 'Pago a proveedor',
    change_fund: 'Cambio',
    typo: 'Error de captura',
    birthday: 'Cumpleaños',
  },
};

const zero = centavos(0);
const noTotals = () => ({
  gross: zero,
  subtotal: zero,
  discount: zero,
  tax: zero,
  total: zero,
  tip: zero,
  paid: zero,
  due: zero,
});

function check(n: number, parts?: number): Check {
  return {
    id: id(1, n),
    seq: n,
    status: 'open',
    totals: noTotals(),
    ...(parts === undefined ? {} : { equal_part: { part: n, parts } }),
  };
}

interface LineOptions {
  station?: string;
  sentAt?: string;
  note?: string;
  seat?: number;
  modifiers?: LineModifier[];
  discount?: Discount;
  voided?: boolean;
  createdAt?: string;
}

function line(
  n: number,
  name: string,
  qty: string,
  price: number,
  options: LineOptions = {},
): OrderLine {
  return {
    id: id(2, n),
    check_id: id(1, 1),
    menu_item_id: id(3, n),
    name,
    qty: decimal(qty),
    price: centavos(price),
    tax_rate: decimal('0.16'),
    created_at: options.createdAt ?? at('13:38'),
    created_by: ANA,
    device_id: DEVICE,
    amounts: { gross: zero, discount: zero, net: zero, tax: zero },
    station_id: options.station ?? SAMPLE_KITCHEN.id,
    ...(options.sentAt === undefined ? {} : { sent_at: options.sentAt }),
    ...(options.note === undefined ? {} : { note: options.note }),
    ...(options.seat === undefined ? {} : { seat: options.seat }),
    ...(options.modifiers === undefined ? {} : { modifiers: options.modifiers }),
    ...(options.discount === undefined ? {} : { discount: options.discount }),
    ...(options.voided === true
      ? {
          void: {
            at: at('13:52'),
            by: ANA,
            reason_code: 'wrong_item',
            note: 'El cliente ya no lo quiere',
            was_prepared: false,
          },
        }
      : {}),
  };
}

function modifier(n: number, name: string, priceDelta = 0, qty = 1): LineModifier {
  return {
    group_id: id(4, 1),
    option_id: id(4, n),
    name,
    price_delta: centavos(priceDelta),
    qty,
  };
}

function payment(
  n: number,
  checkN: number,
  method: Payment['method'],
  amount: number,
  extra: Partial<Pick<Payment, 'tip' | 'tendered' | 'change' | 'reference'>> = {},
): Payment {
  return {
    id: id(5, n),
    check_id: id(1, checkN),
    method,
    amount: centavos(amount),
    created_at: at('14:05'),
    created_by: BETO,
    device_id: DEVICE,
    shift_id: SHIFT,
    ...extra,
  };
}

function order(folio: string, table: string, parts: Partial<Order>): Order {
  return computeOrder({
    id: id(6, Number(table)),
    folio,
    location_id: LOCATION,
    device_id: DEVICE,
    business_date: '2026-12-01',
    channel: 'dine_in',
    table_label: table,
    guests: 3,
    assigned_to: ANA,
    opened_by: ANA,
    opened_at: at('13:35'),
    updated_at: at('14:05'),
    status: 'open',
    checks: [check(1)],
    totals: noTotals(),
    ...parts,
  });
}

const SENT = at('13:40');

/** A table with everything a ticket can carry: modifiers, notes, a courtesy, a void, a weight. */
const TABLE_LINES: OrderLine[] = [
  line(1, 'Taco al pastor', '3', 2800, {
    sentAt: SENT,
    seat: 1,
    note: 'Bien dorados',
    modifiers: [modifier(1, 'Sin cebolla'), modifier(2, 'Queso extra', 1000)],
  }),
  line(2, 'Gringa', '2', 6500, { sentAt: SENT }),
  line(3, 'Agua de piña', '2', 3000, { station: SAMPLE_BAR.id, sentAt: SENT }),
  line(4, 'Taco de asada', '2', 3500, { sentAt: SENT, voided: true }),
  line(5, 'Carnitas por kilo', '0.750', 32000, { sentAt: SENT }),
  line(6, 'Quesadilla de champiñones con epazote y queso Oaxaca', '1', 8500, {
    createdAt: at('13:50'),
    note: 'Sin picante: alergia al cacahuate',
    modifiers: [modifier(3, 'Tortilla de maíz azul'), modifier(4, 'Salsa aparte', 0, 2)],
  }),
  line(7, 'Cerveza', '2', 5500, { station: SAMPLE_BAR.id, createdAt: at('13:50') }),
  line(8, 'Flan napolitano', '1', 4500, {
    createdAt: at('13:50'),
    discount: { kind: 'courtesy', at: at('13:51'), by: BETO, reason_code: 'birthday' },
  }),
];

/** Mesa 4, open: some lines sent at 13:40, three added at 13:50 and not sent yet. */
export const SAMPLE_OPEN_ORDER: Order = order('B-0042', '4', { lines: TABLE_LINES });

/** The same table, paid with a card and with cash, and closed. */
export const SAMPLE_PAID_ORDER: Order = order('B-0042', '4', {
  lines: TABLE_LINES.map((each) => ({ ...each, sent_at: each.sent_at ?? at('13:50') })),
  status: 'closed',
  closed_at: at('14:06'),
  payments: [
    payment(1, 1, 'card', 40000, { tip: centavos(6000), reference: '4821' }),
    payment(2, 1, 'cash', 33900, {
      tip: centavos(4000),
      tendered: centavos(40000),
      change: centavos(2100),
    }),
  ],
});

/** Mesa 2: a 10 % discount on the whole order, split in three equal parts, each paid its own way. */
export const SAMPLE_SPLIT_ORDER: Order = order('B-0012', '2', {
  split_mode: 'equal',
  checks: [check(1, 3), check(2, 3), check(3, 3)],
  discount: {
    kind: 'percent',
    percent: decimal('10'),
    at: at('13:58'),
    by: BETO,
    reason_code: 'regular',
  },
  lines: [
    line(11, 'Gringa', '8', 6500, { sentAt: SENT }),
    line(12, 'Taco de asada', '10', 3500, { sentAt: SENT }),
    line(13, 'Cerveza', '4', 5500, { station: SAMPLE_BAR.id, sentAt: SENT }),
    line(14, 'Taco al pastor', '0.754', 2800, { sentAt: SENT }),
  ],
  status: 'closed',
  closed_at: at('14:05'),
  payments: [
    payment(11, 1, 'cash', 33334, {
      tip: centavos(5000),
      tendered: centavos(40000),
      change: centavos(1666),
    }),
    payment(12, 2, 'card', 33333, { tip: centavos(3333), reference: '4821' }),
    payment(13, 3, 'cash', 20000, { tendered: centavos(20000) }),
    payment(14, 3, 'transfer', 13333),
  ],
});

export const SAMPLE_SHIFT_REPORT: ShiftReport = {
  cashier_name: 'Beto',
  location_name: 'Centro',
  opening_float: centavos(150000),
  staff_names: { [ANA]: 'Ana', [BETO]: 'Beto' },
  shift: {
    id: SHIFT,
    location_id: LOCATION,
    device_id: DEVICE,
    business_date: '2026-12-01',
    opened_at: at('08:02'),
    opened_by: BETO,
    opening_float: centavos(150000),
    status: 'closed',
    updated_at: at('17:10'),
    close: {
      at: at('17:10'),
      by: BETO,
      counted_cash: centavos(668500),
      expected_cash: centavos(670000),
      difference: centavos(-1500),
      note: 'Faltó un billete de cambio.',
      counted: [
        { denomination: centavos(50000), count: 10 },
        { denomination: centavos(20000), count: 7 },
        { denomination: centavos(10000), count: 2 },
        { denomination: centavos(5000), count: 1 },
        { denomination: centavos(1000), count: 3 },
        { denomination: centavos(500), count: 1 },
      ],
    },
  },
  net_sales: centavos(1284500),
  tax: centavos(177172),
  discounts: centavos(23600),
  courtesies: centavos(4500),
  courtesy_items: [
    {
      order_id: id(9, 3),
      folio: 'A-0003',
      line_id: id(2, 3),
      name: 'Tacos al pastor',
      qty: decimal('1'),
      amount: centavos(4500),
      reason_code: 'birthday',
      by: BETO,
      authorized_by: ANA,
      at: at('13:51'),
    },
  ],
  courtesy_items_omitted: 0,
  voids_amount: centavos(7000),
  voids_count: 1,
  tips: centavos(98300),
  orders_closed: 31,
  orders_cancelled: 1,
  orders_reopened: 0,
  by_method: [
    { method: 'cash', count: 19, amount: centavos(485000), tips: centavos(30000) },
    { method: 'card', count: 14, amount: centavos(712000), tips: centavos(68300) },
    { method: 'transfer', count: 2, amount: centavos(87500), tips: zero },
  ],
  cash_movements: [
    {
      id: id(9, 1),
      shift_id: SHIFT,
      device_id: DEVICE,
      kind: 'cash_out',
      amount: centavos(450000),
      reason_code: 'supplier_payment',
      note: 'Tortillería, nota 118',
      created_at: at('10:15'),
      created_by: BETO,
    },
    {
      id: id(9, 2),
      shift_id: SHIFT,
      device_id: DEVICE,
      kind: 'correction',
      amount: centavos(405000),
      reason_code: 'typo',
      corrects_id: id(9, 1),
      note: 'Se capturó un cero de más',
      created_at: at('10:17'),
      created_by: BETO,
    },
    {
      id: id(9, 3),
      shift_id: SHIFT,
      device_id: DEVICE,
      kind: 'cash_in',
      amount: centavos(50000),
      reason_code: 'change_fund',
      created_at: at('12:30'),
      created_by: BETO,
    },
  ],
  expected_cash: centavos(670000),
  counted_cash: centavos(668500),
  difference: centavos(-1500),
};

const unsent = (each: OrderLine): boolean => each.sent_at === undefined || each.sent_at === null;
const voided = (each: OrderLine): boolean => each.void !== undefined && each.void !== null;
const ofKitchen = (each: OrderLine): boolean => each.station_id === SAMPLE_KITCHEN.id;

export type SampleTicketId =
  | 'kitchen'
  | 'kitchenAddition'
  | 'kitchenVoid'
  | 'bill'
  | 'receipt'
  | 'receiptSplit'
  | 'receiptCheck'
  | 'shiftReport';

/** One of each thing Tamal prints, from the sample documents above. */
export const SAMPLE_TICKETS: Readonly<Record<SampleTicketId, () => Ticket>> = {
  // The first "enviar" of the table: what went to the kitchen at 13:40.
  kitchen: () =>
    kitchenTicket({
      order: SAMPLE_OPEN_ORDER,
      station: SAMPLE_KITCHEN,
      lines: (SAMPLE_OPEN_ORDER.lines ?? []).filter(
        (each) => ofKitchen(each) && !unsent(each) && !voided(each),
      ),
      addition: false,
      sentAt: SENT,
      context: SAMPLE_CONTEXT,
    }),
  // The second: only the lines added since, marked as an addition.
  kitchenAddition: () =>
    kitchenTicket({
      order: SAMPLE_OPEN_ORDER,
      station: SAMPLE_KITCHEN,
      lines: (SAMPLE_OPEN_ORDER.lines ?? []).filter((each) => ofKitchen(each) && unsent(each)),
      sentAt: at('13:50'),
      context: SAMPLE_CONTEXT,
    }),
  // A line the kitchen already has was voided.
  kitchenVoid: () =>
    kitchenTicket({
      order: SAMPLE_OPEN_ORDER,
      station: SAMPLE_KITCHEN,
      lines: [],
      voided: (SAMPLE_OPEN_ORDER.lines ?? []).filter((each) => ofKitchen(each) && voided(each)),
      sentAt: at('13:52'),
      context: SAMPLE_CONTEXT,
    }),
  bill: () =>
    billTicket({
      order: SAMPLE_OPEN_ORDER,
      printedAt: at('13:58'),
      context: SAMPLE_CONTEXT,
    }),
  receipt: () =>
    receiptTicket({
      order: SAMPLE_PAID_ORDER,
      printedAt: at('14:06'),
      context: SAMPLE_CONTEXT,
      openDrawer: true,
    }),
  receiptSplit: () =>
    receiptTicket({
      order: SAMPLE_SPLIT_ORDER,
      printedAt: at('14:05'),
      context: SAMPLE_CONTEXT,
    }),
  receiptCheck: () =>
    receiptTicket({
      order: SAMPLE_SPLIT_ORDER,
      checkId: SAMPLE_SPLIT_ORDER.checks[1]?.id ?? '',
      printedAt: at('14:05'),
      context: SAMPLE_CONTEXT,
    }),
  shiftReport: () =>
    shiftReportTicket({
      report: SAMPLE_SHIFT_REPORT,
      printedAt: at('17:12'),
      context: SAMPLE_CONTEXT,
    }),
};
