import type { CostConfidence, PriceSource } from '@tamal/api-client';
import type { CostSort } from './erp/costing/costing';

/**
 * The words of the dish costing screens (Mexican Spanish, tú). Part of `S.dishCosts`. Kept
 * outside `modules/erp/` on purpose: `strings.ts` loads with the sign-in, and the ERP family's
 * code downloads only when someone opens it.
 *
 * DECISION (proposed, 2026-12-14, TM-191): the wording below, the default order (what leaves
 * the most first), "Sin costo" for a dish with no recipe or an unpriced ingredient, "Estimado"
 * for an old or guessed price, and "Arriba del objetivo (30 %)" for a dish above its target.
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
  allCategories: 'Todas las categorías',
  sortBy: 'Ordenar por',
  sorts: {
    'margin-desc': 'Deja más',
    'margin-asc': 'Deja menos',
    'pct-desc': 'Costo % más alto',
    'pct-asc': 'Costo % más bajo',
    name: 'Nombre',
    'price-desc': 'Precio más alto',
  } satisfies Record<CostSort, string>,
  onlyOver: 'Solo los que pasan del objetivo',
  viewLabel: 'Vista',
  viewList: 'Lista',
  viewTable: 'Tabla',
  listLabel: 'Costo de cada platillo',
  tableLabel: 'Tabla de costos por platillo',
  count: (shown: number, total: number) =>
    shown === total
      ? `${String(total)} platillos`
      : `${String(shown)} de ${String(total)} platillos`,
  colDish: 'Platillo',
  colCategory: 'Categoría',
  colPrice: 'Precio con IVA',
  colPriceNet: 'Precio sin IVA',
  colCost: 'Costo',
  colPct: 'Costo %',
  colTarget: 'Objetivo %',
  colMargin: 'Margen',
  colMarginCard: 'Margen con comisión de tarjeta',
  colSuggested: 'Precio sugerido',
  colStatus: 'Estado',
  none: '—',
  noCost: 'Sin costo',
  priceWord: 'Precio',
  costWord: 'Costo',
  marginWord: 'Margen',
  noCategory: 'Sin categoría',
  overTargetBy: (target: string) => `Arriba del objetivo (${target} %)`,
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
  suggestedHint: (price: string) => `Para llegar al objetivo, véndelo en ${price}.`,
  noSuggested: 'Con el precio actual ya cumple el objetivo.',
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
