import type { Period } from './summary';

/** Mexican Spanish texts of Finanzas › Desglose (#1114). */
export const B = {
  title: 'Estado de resultados',
  line: 'Renglón',
  diff: 'Diferencia',
  ofSales: '% de ventas',
  same: 'Igual',
  review: 'Revisa',
  loading: 'Cargando el desglose…',
  error: 'No pudimos cargar el desglose.',
  empty: {
    day: 'Aún no hay ventas hoy',
    week: 'Aún no hay ventas esta semana',
    month: 'Aún no hay ventas este mes',
  } satisfies Record<Period, string>,
} as const;
export const breakdownRetry = 'Intentar de nuevo';
