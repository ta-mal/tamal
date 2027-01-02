/**
 * What Cocina's "Agotar" and "Agotados" say (#1664), in Mexican Spanish.
 *
 * DECISION (proposed, recommended default "cocina-agota", waiter loop r21 design addition,
 * 2026-12-26, #1664): the cook marks a dish sold out from Cocina in 2 taps with no manager's PIN:
 * "Agotar", then the dish (from a category or a search). "Agotados 2" lists what is sold out, and
 * "Hay de nuevo" puts one back, also 2 taps. "Deshacer" for 5 seconds after a mark.
 *
 * DECISION (proposed, recommended default "agotado-por-hoy", waiter loop r32, 2026-12-27, #1728):
 * "Agotar un platillo" asks "¿Hasta cuándo?" with "Por hoy" chosen (still 2 taps) or "Hasta que lo
 * quite" (3 taps). "Por hoy" is for sale again by itself at the start of the next business day
 * (the location's cutoff, 5:00 in the demo). Each "Agotados" row says who marked it, when and for
 * how long: "Toño · 21:04 · por hoy".
 */

/** "a la 1:30", "a las 5:00": the hour as Mexican Spanish says it. */
export function atHour(label: string): string {
  return label.startsWith('1:') ? `a la ${label}` : `a las ${label}`;
}

/**
 * DECISION (proposed, recommended default "agotados-de-ayer", #1740): the first time a manager
 * opens Mesas in a business day, one quiet notice: "Ayer se agotaron 3 platillos; hoy ya están a
 * la venta. 1 sigue agotado: Pozole." with "Ver agotados" (one tap to Cocina's list), or
 * "Entendido" when nothing is still agotado. Said only when a "por hoy" dish came back.
 */
const MAX_NAMES = 3;

function names(list: readonly string[]): string {
  if (list.length <= MAX_NAMES) return list.join(', ');
  return `${list.slice(0, MAX_NAMES).join(', ')} y ${String(list.length - MAX_NAMES)} más`;
}

/** `consecutive`: the dishes were agotado on the business day just before today ("Ayer"). */
export function noticeText(
  back: readonly string[],
  still: readonly string[],
  consecutive: boolean,
): string {
  const when = consecutive ? 'Ayer' : 'Antes de hoy';
  const n = back.length;
  const first =
    n === 1
      ? `${when} se agotó 1 platillo; hoy ya está a la venta.`
      : `${when} se agotaron ${String(n)} platillos; hoy ya están a la venta.`;
  if (still.length === 0) return first;
  const rest =
    still.length === 1
      ? `1 sigue agotado: ${names(still)}.`
      : `${String(still.length)} siguen agotados: ${names(still)}.`;
  return `${first} ${rest}`;
}

export const NOTICE = {
  see: 'Ver agotados',
  ok: 'Entendido',
} as const;

export const KS = {
  agotar: 'Agotar',
  agotarLabel: 'Agotar platillos',
  agotados: 'Agotados',
  agotadosLabel: (n: number) =>
    n === 1 ? 'Agotados: 1 platillo agotado' : `Agotados: ${String(n)} platillos agotados`,
  pickTitle: 'Agotar platillos',
  pickSub: (cutoff: string) =>
    `Toca los platillos que se acabaron. Con “Por hoy” vuelven a la venta en automático ${atHour(cutoff)}.`,
  /** TM-2289: opened from an alert of an ingredient running out. */
  pickFromSub: (ingredient: string, cutoff: string) =>
    `Los platillos que llevan ${ingredient}. Con “Por hoy” vuelven a la venta en automático ${atHour(cutoff)}.`,
  /** TM-2289: every dish of the alert went out meanwhile (another tablet marked them). */
  pickFromNone: 'Ya no queda ningún platillo a la venta con este insumo.',
  agotarN: (n: number) => (n === 1 ? 'Agotar 1 platillo' : `Agotar ${String(n)} platillos`),
  agotarNone: 'Elige los platillos que se acabaron',
  pickAll: (n: number) => `Elegir los ${String(n)}`,
  pickNone: (n: number) => `Quitar los ${String(n)}`,
  /** What is ticked, also what a search or category now hides: "Elegidos: A, B, C". */
  chosenNames: (names: readonly string[]) =>
    `${names.length === 1 ? 'Elegido' : 'Elegidos'}: ${names.join(', ')}`,
  markedOutMany: (n: number) => `${String(n)} platillos quedaron agotados.`,
  markedBackMany: (n: number) => `Ya hay ${String(n)} platillos de nuevo.`,
  untilLabel: '¿Hasta cuándo?',
  untilDay: 'Por hoy',
  untilKept: 'Hasta que lo quite',
  metaDay: 'por hoy',
  metaKept: 'hasta que lo quiten',
  meta: (parts: readonly string[]) => parts.join(' · '),
  search: 'Buscar platillo o ingrediente',
  searchLabel: 'Buscar en el menú',
  clearSearch: 'Borrar búsqueda',
  categories: 'Categorías',
  noMatch: (typed: string) => `Ningún platillo ni ingrediente se llama “${typed}”.`,
  noMenu: 'Esta tablet aún no tiene el menú. Conéctala a internet una vez para descargarlo.',
  outFor: (name: string) => `Agotar ${name}`,
  isOut: 'Agotado',
  listTitle: 'Agotados',
  listSub: (cutoff: string) =>
    `Los de “por hoy” vuelven a la venta en automático ${atHour(cutoff)}. Toca “Hay de nuevo” si vuelve a haber antes.`,
  back: 'Hay de nuevo',
  backFor: (name: string) => `Hay de nuevo: ${name}`,
  undo: 'Deshacer',
} as const;
