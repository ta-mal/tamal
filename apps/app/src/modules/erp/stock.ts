import type {
  BaseUnit,
  StockItem,
  StockMovement,
  StockStatus,
  StorageArea,
} from '@tamal/api-client';

/**
 * The rules of the stock screen, with no screen in them (contract 3, "Inventory"): how a
 * quantity reads, which rows are low, and how rows group by storage area. Quantities are
 * decimal strings on the wire: they are read as exact integers of a millionth, never as floats.
 */

const SCALE = 1_000_000n;
const QTY = /^(-?)(\d+)(?:\.(\d+))?$/;

/** A decimal string as millionths, or null when it is not a quantity (or has over 6 decimals). */
function micro(text: string): bigint | null {
  const m = QTY.exec(text);
  if (m === null) return null;
  const frac = m[3] ?? '';
  if (frac.length > 6) return null;
  const value = BigInt(m[2] ?? '0') * SCALE + BigInt(frac.padEnd(6, '0'));
  return m[1] === '-' ? -value : value;
}

/** Millionths as text with at most 2 decimals (half rounds away from zero) and "," for thousands. */
function show(value: bigint): string {
  const step = 10_000n;
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const cents = (abs + step / 2n) / step; // hundredths
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const hundredths = cents % 100n;
  const frac =
    hundredths === 0n ? '' : `.${hundredths.toString().padStart(2, '0').replace(/0$/, '')}`;
  return `${negative && cents !== 0n ? '-' : ''}${whole}${frac}`;
}

const BIG: Record<BaseUnit, { unit: string; big: string } | null> = {
  g: { unit: 'g', big: 'kg' },
  ml: { unit: 'ml', big: 'l' },
  pza: null,
};

/** "12.4 kg", "650 g", "6 l", "131 pza". A text that is not a number is shown as it came. */
export function formatQty(qty: string, unit: BaseUnit): string {
  const value = micro(qty);
  const names = BIG[unit];
  if (value === null) return `${qty} ${unit}`;
  // The unit is picked from the rounded number, so 999.996 g reads "1 kg", never "1,000 g".
  if (names !== null && roundedAbs(value) >= 1000n * SCALE) {
    return `${show(value / 1000n)} ${names.big}`;
  }
  return `${show(value)} ${names?.unit ?? unit}`;
}

/** The size of a quantity after it is rounded to 2 decimals, in millionths. */
function roundedAbs(value: bigint): bigint {
  const step = 10_000n;
  const abs = value < 0n ? -value : value;
  return ((abs + step / 2n) / step) * step;
}

/** A movement's quantity with its sign: "+2.5 kg", "-300 g". Nothing signs a zero. */
export function formatDelta(qty: string, unit: BaseUnit): string {
  const text = formatQty(qty, unit);
  return text.startsWith('-') || text.startsWith('0 ') ? text : `+${text}`;
}

/** Decimal strings added exactly, as a decimal string; null if any is not a quantity. */
export function sumQty(quantities: readonly string[]): string | null {
  let total = 0n;
  for (const q of quantities) {
    const value = micro(q);
    if (value === null) return null;
    total += value;
  }
  const negative = total < 0n;
  const abs = negative ? -total : total;
  const frac = (abs % SCALE).toString().padStart(6, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${(abs / SCALE).toString()}${frac === '' ? '' : `.${frac}`}`;
}

/** Below the minimum or below zero: what the owner has to reorder. */
export function isLow(status: StockStatus): boolean {
  return status === 'below_min' || status === 'negative';
}

/** Negative stock gets a hint of what it usually means. */
export function needsHint(status: StockStatus): boolean {
  return status === 'negative';
}

export type StockFilter = 'all' | 'low';

export interface StockGroup {
  /** The storage area's id, or null for the rows with no (known) area. */
  id: string | null;
  name: string | null;
  rows: StockItem[];
  /** Centavos, null when no row has a value (the caller does not see costs). */
  value: number | null;
}

const collator = new Intl.Collator('es-MX', { numeric: true, sensitivity: 'base' });

/** Centavos added as integers; null when nobody has a value. */
export function totalValue(rows: readonly StockItem[]): number | null {
  let total: number | null = null;
  for (const r of rows)
    if (r.value !== null && r.value !== undefined) total = (total ?? 0) + r.value;
  return total;
}

/**
 * Rows by storage area in the area's own order, names inside; rows with no area, or one this
 * screen does not know (archived), go last together. Areas left empty by the filter are dropped.
 */
export function groupStock(
  rows: readonly StockItem[],
  areas: readonly StorageArea[],
  filter: StockFilter,
): StockGroup[] {
  const shown = rows.filter((r) => filter === 'all' || isLow(r.status));
  const sorted = [...shown].sort((a, b) => collator.compare(a.name, b.name));
  const known = [...areas].sort(
    (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || collator.compare(a.name, b.name),
  );
  const ids = new Set(known.map((a) => a.id));
  const groups: StockGroup[] = known.map((a) => ({
    id: a.id,
    name: a.name,
    rows: sorted.filter((r) => r.storage_area_id === a.id),
    value: null,
  }));
  groups.push({
    id: null,
    name: null,
    rows: sorted.filter((r) => r.storage_area_id == null || !ids.has(r.storage_area_id)),
    value: null,
  });
  return groups.filter((g) => g.rows.length > 0).map((g) => ({ ...g, value: totalValue(g.rows) }));
}

/** The newest first; the id breaks a tie so the order never jumps between loads. */
export function sortMovements(rows: readonly StockMovement[]): StockMovement[] {
  return [...rows].sort(
    (a, b) => b.occurred_at.localeCompare(a.occurred_at) || a.id.localeCompare(b.id),
  );
}
