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

export const KS = {
  agotar: 'Agotar',
  agotarLabel: 'Agotar un platillo',
  agotados: 'Agotados',
  agotadosLabel: (n: number) =>
    n === 1 ? 'Agotados: 1 platillo agotado' : `Agotados: ${String(n)} platillos agotados`,
  pickTitle: 'Agotar un platillo',
  pickSub: (cutoff: string) =>
    `Toca el platillo que se acabó. Con “Por hoy” vuelve a la venta en automático ${atHour(cutoff)}.`,
  untilLabel: '¿Hasta cuándo?',
  untilDay: 'Por hoy',
  untilKept: 'Hasta que lo quite',
  metaDay: 'por hoy',
  metaKept: 'hasta que lo quiten',
  meta: (parts: readonly string[]) => parts.join(' · '),
  search: 'Buscar platillo',
  searchLabel: 'Buscar en el menú',
  clearSearch: 'Borrar búsqueda',
  categories: 'Categorías',
  noMatch: (typed: string) => `Ningún platillo se llama “${typed}”.`,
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
