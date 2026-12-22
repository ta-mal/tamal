import type { Period } from './summary';

/** Mexican Spanish texts of Finanzas › Resumen (#1111). */
export const SUMMARY_ES = {
  tabs: { label: 'Vista de finanzas', summary: 'Resumen', breakdown: 'Desglose' },
  periodLabel: 'Periodo',
  periods: { day: 'Día', week: 'Semana', month: 'Mes' } satisfies Record<Period, string>,
  placeLabel: 'Sucursal',
  allPlaces: 'Todas las sucursales',
  newExpense: '+ Nuevo gasto',
  hero: 'Ganaste',
  heroLoss: 'Perdiste',
  /** "Ganaste esta semana": the period after the verb. */
  heroWhen: { day: 'hoy', week: 'esta semana', month: 'este mes' } satisfies Record<Period, string>,
  figures: { sales: 'Ventas', cost: 'Insumos', margin: 'Margen' },
  vs: (name: string) => `vs ${name}`,
  same: (name: string) => `Igual que ${name}`,
  noPrevious: 'Sin periodo anterior para comparar',
  review: 'Revisa',
  points: 'pts',
  empty: {
    day: 'Aún no hay ventas hoy',
    week: 'Aún no hay ventas esta semana',
    month: 'Aún no hay ventas este mes',
  } satisfies Record<Period, string>,
  missing: {
    title: 'Para revisar',
    count: (n: number) => (n === 1 ? '1 pendiente' : `${n} pendientes`),
    open: 'Capturar',
  },
  chart: {
    title: 'Ganancia por día',
    label: (days: number) => `Ganancia de cada uno de los ${days} días`,
    bar: (day: string, value: string) => `${day}: ${value}`,
    lost: (value: string) => `perdiste ${value}`,
  },
  split: {
    title: 'De cada $100 que vendiste',
    lossTitle: (n: number) => `Perdiste $${n} de cada $100 que vendiste`,
    supplies: 'Insumos',
    payroll: 'Nómina',
    expenses: 'Gastos',
    fees: 'Comisiones',
    profit: 'Te quedan',
    loss: 'Pérdida',
    of: (n: number) => `$${n}`,
  },
  result: { profit: 'Utilidad de operación', loss: 'Pérdida de operación' },
  share: {
    title: 'Cómo se reparten tus ventas',
    supplies: 'Insumos',
    payroll: 'Nómina',
    expenses: 'Gastos',
    fees: 'Comisiones',
    profit: 'Utilidad',
    loss: 'Pérdida',
  },
  loading: 'Cargando el resumen…',
  error: 'No pudimos cargar el resumen.',
  detailError: 'No pudimos cargar el detalle',
  retry: 'Intentar de nuevo',
  offline: 'Sin internet: se muestra lo último que se cargó',
} as const;

/** Texts of the best and worst dishes of Resumen (#1112). */
export const DISHES_ES = {
  star: 'Tu estrella',
  little: 'Deja poco',
  left: (pesos: string) => `dejó ${pesos}`,
  sold: (pesos: string) => `vendió ${pesos}`,
  noRecipe: 'Sin receta',
  marginPct: (pct: number) => `margen de ${String(pct)}%`,
  marginPesos: (pesos: string) => `${pesos} de margen`,
} as const;
