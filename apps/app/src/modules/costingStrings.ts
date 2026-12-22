import type { CostConfidence, PriceSource } from '@tamal/api-client';

/**
 * The words of the dish costing screens (Mexican Spanish, tú). Part of `S.dishCosts`. Kept
 * outside `modules/erp/` on purpose: `strings.ts` loads with the sign-in, and the ERP family's
 * code downloads only when someone opens it.
 *
 * DECISION (proposed, 2026-12-14, TM-191): the wording below, the default order (what leaves
 * the most first), "Sin costo" for a dish with no recipe or an unpriced ingredient, "Estimado"
 * for an old or guessed price.
 *
 * TM-1353 (approved 2026-12-22): the screen speaks of margin against its goal, not of cost %.
 */
export const COSTING_ES = {
  loading: 'Calculando los costos…',
  loadError: 'No se pudieron cargar los costos.',
  retry: 'Intentar de nuevo',
  noPlace: 'Tu cuenta no tiene sucursales. Pídele al dueño que te asigne una.',
  empty: 'Todavía no hay platillos con costo. Agrega platillos y sus recetas.',
  emptyFilter: 'Ningún platillo coincide con lo que buscas.',
  search: 'Buscar platillo',
  category: 'Categoría',
  allCategories: 'Categorías',
  title: 'Costos',
  tabsLabel: 'Secciones de Costos',
  tabs: { dishes: 'Costo por platillo', prices: 'Precios de insumos' },
  pricesSoon: 'Esta pantalla todavía no existe. Aquí va a estar:',
  pricesWhat: 'Cómo ha cambiado el precio de cada insumo.',
  place: 'Sucursal',
  segmentsLabel: 'Qué platillos ver',
  segments: { all: 'Todos', over: 'Margen bajo', norecipe: 'Sin receta' },
  reachN: (reach: number, total: number) => `${String(reach)} de ${String(total)}`,
  reachWords: (total: number) =>
    total === 1 ? 'platillo llega a su meta de margen' : 'platillos llegan a su meta de margen',
  charge: (price: string) => `Cóbralo a ${price}`,
  orLower: (cost: string) => `o baja su costo a ${cost} por plato`,
  waysOut: 'Dos formas de llegar a su meta',
  noData: 'sin dato',
  goal: (goal: string) => `meta ${goal}`,
  reaches: 'llega a su meta',
  below: 'abajo de su meta',
  explain:
    'Ganancia bruta = precio sin IVA − costo de insumos. Margen = ganancia bruta ÷ precio sin IVA. Verde: llega a su meta o la pasa.',
  close: 'Cerrar detalle',
  listLabel: 'Costo de cada platillo',
  tableLabel: 'Costo de cada platillo',
  count: (shown: number, total: number) =>
    shown === total
      ? `${String(total)} platillos`
      : `${String(shown)} de ${String(total)} platillos`,
  colDish: 'Platillo',
  colCategory: 'Categoría',
  colPrice: 'Precio (con IVA)',
  colPriceNet: 'Precio sin IVA',
  colCost: 'Costo',
  colProfit: 'Ganancia bruta',
  colMargin: 'Margen',
  colGoal: 'Meta de margen',
  colMarginCard: 'Ganancia bruta con comisión de tarjeta',
  colSuggested: 'Precio sugerido',
  colStatus: 'Estado',
  none: '—',
  noCost: 'Sin costo',
  netPrice: (price: string) => `${price} sin IVA`,
  priceWord: 'Precio',
  costWord: 'Costo',
  marginWord: 'Margen',
  noCategory: 'Sin categoría',
  belowGoal: (goal: string) => `Abajo de su meta (${goal})`,
  confidence: {
    confirmed: 'Confirmado',
    estimated: 'Estimado',
    missing: 'Sin costo',
  } satisfies Record<CostConfidence, string>,
  confidenceHint: {
    confirmed: '',
    estimated: 'Algún precio es viejo o aproximado: el costo puede cambiar.',
    missing: 'Falta la receta o el precio de algún insumo: todavía no se puede calcular.',
  } satisfies Record<CostConfidence, string>,
  open: (name: string) => `Ver de dónde sale el costo de ${name}`,
  back: 'Volver a la lista',
  detailLoading: 'Cargando el detalle…',
  detailError: 'No se pudo cargar el detalle de este platillo.',
  summary: 'Resumen',
  noSuggested: 'Con el precio actual ya llega a su meta.',
  components: 'De dónde sale el costo',
  componentsLabel: 'Ingredientes del platillo',
  noComponents: 'Este platillo todavía no tiene receta.',
  colIngredient: 'Insumo',
  colQty: 'Cantidad',
  colUnitCost: 'Costo por unidad',
  colShare: 'Parte del costo',
  noPrice: 'Sin precio',
  prepared: 'Preparado',
  priceChanged: (date: string) => `Cambió de precio el ${date}`,
  history: 'Historial de precios de los insumos más caros',
  historyOf: (name: string) => `Precios de ${name}`,
  historyLoading: 'Cargando precios…',
  historyError: 'No se pudo cargar el historial de este insumo.',
  historyEmpty: 'Todavía no hay precios guardados.',
  historyRow: (date: string, price: string, unit: string) => `${date}: ${price} por ${unit}`,
  changePct: (pct: string) => (pct.startsWith('-') ? `${pct} %` : `+${pct} %`),
  sources: {
    purchase: 'Compra',
    cfdi: 'Factura',
    photo: 'Foto del ticket',
    manual: 'A mano',
    import: 'Importado',
  } satisfies Record<PriceSource, string>,
};
