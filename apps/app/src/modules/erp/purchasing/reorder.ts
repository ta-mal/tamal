import type { BaseUnit, Ingredient, ReorderLine } from '@tamal/api-client';
import { big, divide, micro, qtyText } from '../inventory/rules';

/** The suggested order with no screen in it. Quantities are millionths of a base unit. */
export interface OrderLine {
  id: string;
  name: string;
  unit: BaseUnit;
  have: bigint;
  min: bigint;
  /** Nobody said how much to keep: the suggestion only reaches the minimum. */
  noMax: boolean;
  /** Pesos per base unit, in millionths; null with no cost. */
  price: bigint | null;
  pack: { name: string; size: bigint } | null;
  /** What + and − move. */
  step: bigint;
  qty: bigint;
}

const ONE = 1_000_000n;

export function orderLine(line: ReorderLine, ingredient: Ingredient): OrderLine {
  const unit = ingredient.base_unit;
  const need = micro(line.suggested_qty) ?? 0n;
  const asked = line.suggested_purchase;
  const size = micro(ingredient.purchase_units?.find((u) => u.name === asked?.unit_name)?.qty_base);
  const pack = asked && size ? { name: asked.unit_name, size } : null;
  const loose = unit === 'pza' ? ONE : (need >= 1000n * ONE ? 1000n : 100n) * ONE;
  const min = micro(line.min_qty) ?? 0n;
  const max = micro(line.max_qty);
  return {
    id: line.ingredient_id,
    name: line.name,
    unit,
    have: micro(line.on_hand) ?? 0n,
    min,
    noMax: max === null || max < min,
    price: micro(line.last_unit_price),
    pack,
    step: pack?.size ?? loose,
    // nobody asks for 5.51 kg: what goes loose is rounded up too, to what + and − move
    qty: pack
      ? divide((micro(asked?.qty) ?? 0n) * pack.size, ONE)
      : ((need + loose - 1n) / loose) * loose,
  };
}

export const stepped = (line: OrderLine, qty: bigint, way: 1 | -1): bigint => {
  const next = qty + BigInt(way) * line.step;
  return next > 0n ? next : qty;
};

/** Centavos, without IVA; null with no cost. */
export const costOf = (line: OrderLine, qty: bigint): number | null =>
  line.price === null ? null : Number(divide(qty * line.price * 100n, ONE * ONE));

interface Row {
  line: OrderLine;
  qty: bigint;
}

export function totalOf(rows: readonly Row[]): number | null {
  const costs = rows.flatMap((r) => costOf(r.line, r.qty) ?? []);
  return costs.length === 0 ? null : costs.reduce((a, b) => a + b, 0);
}

const PLURAL: Readonly<Record<string, string>> = {
  caja: 'cajas',
  costal: 'costales',
  bolsa: 'bolsas',
  bola: 'bolas',
  litro: 'litros',
  pieza: 'piezas',
  paquete: 'paquetes',
  lata: 'latas',
  botella: 'botellas',
};

/** "2 cajas", or "2.5 kg" when it goes loose. */
export function amountText(line: OrderLine, qty: bigint): string {
  if (line.pack === null) return qtyText(qty, line.unit);
  const n = divide(qty * ONE, line.pack.size);
  const name = n === ONE ? line.pack.name : (PLURAL[line.pack.name] ?? line.pack.name);
  return `${qtyText(n, 'pza').replace(/ pza$/, '')} ${name}`;
}

export const unitWord = (line: OrderLine): string => line.pack?.name ?? big(line.unit);

/** The message to the supplier, as the server writes it (`share_text_es`), with what is on screen. */
export function shareText(greeting: string, rows: readonly Row[]): string {
  const said = rows.map(({ line, qty }) =>
    line.pack === null
      ? `- ${qtyText(qty, line.unit)} de ${line.name}`
      : `- ${amountText(line, qty)} de ${line.name} (${qtyText(qty, line.unit)})`,
  );
  return [greeting, '', ...said, '', 'Gracias.'].join('\n');
}

/* "Compartido hoy" lives only on this device: whether the message was sent cannot be known. */
const sharedKey = (place: string, supplier: string | null | undefined) =>
  `tamal.order.shared.${place}.${supplier ?? 'none'}`;

export function sharedOn(place: string, supplier: string | null | undefined): string | null {
  try {
    return window.localStorage.getItem(sharedKey(place, supplier));
  } catch {
    return null;
  }
}

export function markShared(place: string, supplier: string | null | undefined, day: string): void {
  try {
    window.localStorage.setItem(sharedKey(place, supplier), day);
  } catch {
    // no storage: the mark only lasts while the screen is open
  }
}
