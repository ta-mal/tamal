import type { Period } from './summary';

/** Mexican Spanish texts of Finanzas › Resumen (#1111). */
export const SUMMARY_ES = {
  tabs: { label: 'Vista de finanzas', summary: 'Resumen', breakdown: 'Desglose' },
  periodLabel: 'Periodo',
  periods: { day: 'Día', week: 'Semana', month: 'Mes' } satisfies Record<Period, string>,
  placeLabel: 'Sucursal',
  allPlaces: 'Todas las sucursales',
  newExpense: '+ Nuevo gasto',
  figures: {
    sales: 'Ventas netas',
    ticket: 'Ticket promedio',
    margin: 'Margen bruto',
    prime: 'Costo primo',
  },
  before: (value: string) => `antes ${value}`,
  noVat: 'sin IVA',
  tickets: (n: number) => (n === 1 ? '1 cuenta' : `${n.toLocaleString('es-MX')} cuentas`),
  noTickets: 'Sin cuentas',
  normal: 'lo normal: 55–65%',
  moved: { up: 'subió', down: 'bajó' },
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
    switch: 'Qué muestra la gráfica',
    views: { sales: 'Ventas', profit: 'Utilidad' },
    title: { sales: 'Ventas netas por día', profit: 'Utilidad por día' },
    bar: (day: string, value: string) => `${day}: ${value}`,
    lost: (value: string) => `perdiste ${value}`,
  },
  result: {
    profit: 'Utilidad de operación',
    loss: 'Pérdida de operación',
    ofSales: (pct: string) => `${pct}% de tus ventas`,
    versus: (name: string) => `contra ${name}`,
  },
  share: {
    title: 'Cómo se reparten tus ventas',
    supplies: 'Insumos y merma',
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
