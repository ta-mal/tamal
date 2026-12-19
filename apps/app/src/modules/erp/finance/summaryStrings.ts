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
  figures: { sales: 'Ventas', cost: 'Insumos', margin: 'Margen' },
  // "más que la semana pasada" by period
  than: {
    day: 'que ayer',
    week: 'que la semana pasada',
    month: 'que el mes pasado',
  } satisfies Record<Period, string>,
  more: 'más',
  less: 'menos',
  same: (than: string) => `Igual ${than}`,
  noPrevious: 'Sin periodo anterior para comparar',
  review: 'Revisa',
  points: 'pts',
  empty: {
    day: 'Aún no hay ventas hoy',
    week: 'Aún no hay ventas esta semana',
    month: 'Aún no hay ventas este mes',
  } satisfies Record<Period, string>,
  loading: 'Cargando el resumen…',
  error: 'No pudimos cargar el resumen.',
  retry: 'Intentar de nuevo',
  offline: 'Sin internet: se muestra lo último que se cargó',
} as const;
