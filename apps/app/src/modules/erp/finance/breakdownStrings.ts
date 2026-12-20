import type { Period } from './summary';

/** Mexican Spanish texts of Finanzas › Desglose (#1114). */
export const B = {
  title: 'Estado de resultados',
  line: 'Renglón',
  diff: 'Diferencia',
  ofSales: 'De cada $100',
  all: 'Todos los números',
  why: {
    of100: (n: number) => `${n} de cada $100`,
    vs: (amount: string, more: boolean, was: string) =>
      `${amount} ${more ? 'más' : 'menos'} que ${was}`,
    sameAs: (was: string) => `Igual que ${was}`,
    legend: 'Lo que subió o bajó. Barra a la derecha: te sumó; a la izquierda: te restó.',
    total: 'Tu ganancia cambió',
  },
  prime: {
    title: 'Costo primo',
    what: 'Insumos + nómina juntos: lo que más pesa en un restaurante.',
    ofSales: 'de tus ventas',
    band: { good: 'Sano', watch: 'Cuidado', high: 'Alto' },
    moved: (pts: number, before: number) =>
      `${pts > 0 ? '▲' : pts < 0 ? '▼' : '■'} ${Math.abs(pts).toFixed(1)} pts · antes ${before.toFixed(1)}%`,
    healthy: 'Sano: 60% o menos',
  },
  moves: { title: 'Lo que más cambió en gastos', new: 'nuevo' },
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
