import type { PriceSource } from '@tamal/api-client';

/**
 * The words of the dish costing screens (Mexican Spanish, tú). Part of `S.dishCosts`. Kept
 * outside `modules/erp/` on purpose: `strings.ts` loads with the sign-in, and the ERP family's
 * code downloads only when someone opens it.
 *
 * TM-2064: the screen shows facts and does not grade: no target, no suggested price, no advice.
 * "Sin costo" is a dish with no recipe; "Incompleto", one whose recipe has an unpriced ingredient.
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
  segments: { all: 'Todos', norecipe: 'Sin receta' },
  tableLabel: 'Costo de cada platillo',
  count: (shown: number, total: number) =>
    shown === total
      ? `${String(total)} platillos`
      : `${String(shown)} de ${String(total)} platillos`,
  colDish: 'Platillo',
  colBar: 'Costo y utilidad, en porcentaje',
  bar: (cost: string, profit: string) => `Costo ${cost}, utilidad ${profit}`,
  colPrice: 'Precio con IVA',
  colPriceNet: 'Precio sin IVA',
  colCost: 'Costo',
  colProfit: 'Utilidad',
  colProfitCard: 'Utilidad con comisión de tarjeta',
  none: '—',
  noCost: 'Sin costo',
  incomplete: 'Incompleto',
  estimated: 'Estimado',
  noCategory: 'Sin categoría',
  open: (name: string) => `Ver de dónde sale el costo de ${name}`,
  detailLoading: 'Cargando el detalle…',
  detailError: 'No se pudo cargar el detalle de este platillo.',
  summary: 'Resumen',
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
