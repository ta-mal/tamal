import type { Centavos, DecimalString } from '@tamal/api-client';

/**
 * Turning the contract's values into the text a ticket carries. This is formatting only:
 * digits are moved, never computed with, so no amount can change on its way to the paper.
 */

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+$)/g, ',');
}

/**
 * Integer centavos as pesos: `2800` is "$28.00", `-11111` is "-$111.11". The amount is cut as
 * text, two digits from the right: no division, so it is exact for any amount the contract
 * allows.
 */
export function formatCentavos(amount: Centavos): string {
  if (!Number.isSafeInteger(amount)) throw new RangeError(`Not centavos: ${String(amount)}`);
  const digits = String(amount).replace('-', '').padStart(3, '0');
  const sign = amount < 0 ? '-' : '';
  return `${sign}$${groupThousands(digits.slice(0, -2))}.${digits.slice(-2)}`;
}

/**
 * An amount shown as taken off: "-$111.11". For a discount, which the document holds as a
 * positive amount. Only the sign in front is added: the digits are the document's.
 */
export function formatDeduction(amount: Centavos): string {
  return amount === 0 ? formatCentavos(amount) : `-${formatCentavos(amount)}`;
}

/** A decimal string without the zeros that say nothing: "2.000" is "2", "0.750" is "0.75". */
export function trimDecimal(value: string): string {
  if (!value.includes('.')) return value;
  return value.replace(/0+$/, '').replace(/\.$/, '');
}

/** A quantity as printed: "2", "0.754". */
export function formatQty(qty: DecimalString): string {
  return trimDecimal(qty);
}

/**
 * The quantity of a line as printed: a count ("2") or kilos ("0.35 kg", "2 kg"). Kilos when the
 * quantity has decimals or the line says it was sold by weight (`sold_by_weight`, #760); a
 * line that says nothing (an old one) asks the menu: the dish is one of `weightItems`. Text
 * only, never a float.
 */
export function formatLineQty(
  line: { qty: DecimalString; menu_item_id: string; sold_by_weight?: boolean | null },
  weightItems?: ReadonlySet<string>,
): string {
  return isKilos(line, weightItems) ? `${trimDecimal(line.qty)} kg` : formatQty(line.qty);
}

function isKilos(
  line: { qty: DecimalString; menu_item_id: string; sold_by_weight?: boolean | null },
  weightItems?: ReadonlySet<string>,
): boolean {
  return (
    line.qty.includes('.') || (line.sold_by_weight ?? weightItems?.has(line.menu_item_id) === true)
  );
}

/**
 * TM-2102 (proposed, recommended default, waiter loop r115): the price per kilo of a line whose
 * quantity is kilos ("$480.00"), so a guest and the kitchen can check the weight against the
 * menu; null for a count. The line's own `price` with its paid options (each `price_delta`
 * times its `qty`), the unit price the line's gross multiplies by the kilos: whole centavos
 * added, nothing divided or rounded.
 */
export function kiloPriceText(
  line: {
    qty: DecimalString;
    menu_item_id: string;
    sold_by_weight?: boolean | null;
    price: Centavos;
    modifiers?: readonly { price_delta?: number | null; qty?: number | null }[] | null;
  },
  weightItems?: ReadonlySet<string>,
): string | null {
  if (!isKilos(line, weightItems)) return null;
  const options = (line.modifiers ?? []).reduce(
    (sum, m) => sum + (m.price_delta ?? 0) * (m.qty ?? 1),
    0,
  );
  return formatCentavos((line.price + options) as Centavos);
}

/** Percent points: "10" is "10%", "12.50" is "12.5%". */
export function formatPercent(percent: DecimalString): string {
  return `${trimDecimal(percent)}%`;
}

/**
 * A rate written as a fraction, as a percentage: "0.16" is "16%", "0.08" is "8%", "0.165" is
 * "16.5%". The decimal point moves two places in the text.
 */
export function formatRate(rate: DecimalString): string {
  const [whole = '0', fraction = ''] = rate.split('.');
  const padded = fraction.padEnd(2, '0');
  const integer = (whole + padded.slice(0, 2)).replace(/^0+(?=\d)/, '');
  return `${trimDecimal(`${integer}.${padded.slice(2)}0`)}%`;
}

type Part = 'day' | 'month' | 'year' | 'hour' | 'minute';

function parts(iso: string, timeZone: string): Record<Part, string> {
  const formatter = new Intl.DateTimeFormat('es-MX', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const out: Record<Part, string> = { day: '', month: '', year: '', hour: '', minute: '' };
  for (const part of formatter.formatToParts(new Date(iso))) {
    if (part.type in out) out[part.type as Part] = part.value;
  }
  return out;
}

/** "13:42", in the location's time zone. */
export function formatClock(iso: string, timeZone: string): string {
  const p = parts(iso, timeZone);
  return `${p.hour}:${p.minute}`;
}

/** "01/12/2026 13:42", in the location's time zone. */
export function formatDateTime(iso: string, timeZone: string): string {
  const p = parts(iso, timeZone);
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

/** A calendar date of the contract ("2026-12-01") as "01/12/2026". No time zone involved. */
export function formatDate(date: string): string {
  const [year = '', month = '', day = ''] = date.split('-');
  return `${day}/${month}/${year}`;
}
