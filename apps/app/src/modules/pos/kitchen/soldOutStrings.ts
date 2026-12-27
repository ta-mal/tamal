/**
 * What Cocina's "Agotar" and "Agotados" say (#1664), in Mexican Spanish.
 *
 * DECISION (proposed, recommended default "cocina-agota", waiter loop r21 design addition,
 * 2026-12-26, #1664): the cook marks a dish sold out from Cocina in 2 taps with no manager's PIN:
 * "Agotar", then the dish (from a category or a search). "Agotados 2" lists what is sold out, and
 * "Hay de nuevo" puts one back, also 2 taps. "Deshacer" for 5 seconds after a mark.
 */
export const KS = {
  agotar: 'Agotar',
  agotarLabel: 'Agotar un platillo',
  agotados: 'Agotados',
  agotadosLabel: (n: number) =>
    n === 1 ? 'Agotados: 1 platillo agotado' : `Agotados: ${String(n)} platillos agotados`,
  pickTitle: 'Agotar un platillo',
  pickSub:
    'Toca el platillo que se acabó. Nadie podrá agregarlo a un pedido hasta que vuelva a haber.',
  search: 'Buscar platillo',
  searchLabel: 'Buscar en el menú',
  clearSearch: 'Borrar búsqueda',
  categories: 'Categorías',
  noMatch: (typed: string) => `Ningún platillo se llama “${typed}”.`,
  noMenu: 'Esta tablet aún no tiene el menú. Conéctala a internet una vez para descargarlo.',
  outFor: (name: string) => `Agotar ${name}`,
  isOut: 'Agotado',
  listTitle: 'Agotados',
  listSub:
    'Toca “Hay de nuevo” cuando vuelva a haber. Se podrá vender otra vez en todas las tablets.',
  back: 'Hay de nuevo',
  backFor: (name: string) => `Hay de nuevo: ${name}`,
  undo: 'Deshacer',
} as const;
