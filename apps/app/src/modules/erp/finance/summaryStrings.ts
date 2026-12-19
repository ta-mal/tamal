import type { Period } from './summary';

/** Mexican Spanish texts of Finanzas › Resumen (#1111). */
export const SUMMARY_ES = {
  tabs: { label: 'Vista de finanzas', summary: 'Resumen', breakdown: 'Desglose' },
  breakdownSoon: 'Pronto: el desglose completo',
  periodLabel: 'Periodo',
  periods: { day: 'Día', week: 'Semana', month: 'Mes' } satisfies Record<Period, string>,
  placeLabel: 'Sucursal',
  allPlaces: 'Todas',
  hero: 'Ganaste',
  heroLoss: 'Perdiste',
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
    title: (n: number) => (n === 1 ? 'Te falta 1 cosa' : `Te faltan ${n} cosas`),
    open: 'Registrar',
    review: 'Revisa',
  },
  chart: {
    title: 'Ganancia por día',
    label: (days: number) => `Ganancia de cada uno de los ${days} días`,
    bar: (day: string, value: string) => `${day}: ${value}`,
    lost: (value: string) => `perdiste ${value}`,
  },
  split: {
    title: 'De cada $100 que vendes',
    lossTitle: (n: number) => `Perdiste $${n} de cada $100 que vendes`,
    supplies: 'Insumos',
    payroll: 'Nómina',
    expenses: 'Gastos',
    fees: 'Comisiones',
    profit: 'Ganancia',
    loss: 'Pérdida',
    of: (n: number) => `$${n}`,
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
  units: (n: string) => `${n} vendidos`,
  sales: 'Ventas',
  margin: 'Margen',
  noRecipe: 'Sin receta',
  marginPct: (pct: number) => `${String(pct)}% margen`,
  marginPesos: (pesos: string) => `${pesos} de margen`,
  review: 'Revisa',
} as const;
