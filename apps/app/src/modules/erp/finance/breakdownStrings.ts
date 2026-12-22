import type { Period } from './summary';

/** Mexican Spanish texts of Finanzas › Desglose (#1354). */
export const B = {
  title: 'Estado de resultados',
  line: 'Concepto',
  ofSales: '% de ventas',
  effect: 'Efecto en utilidad',
  ofSalesShort: (pct: string) => `${pct}% ventas`,
  legend: { lead: 'Efecto en tu utilidad:', added: '+ te sumó', took: '− te restó' },
  before: 'antes',
  hints: {
    net_sales: 'sin IVA',
    gross_profit: 'ventas − insumos',
    net_profit: 'antes de impuestos',
  } as Partial<Record<string, string>>,
  hero: {
    ofSales: (pct: string) => `${pct}% de tus ventas`,
    versus: (name: string) => `contra ${name}`,
    same: (name: string) => `Igual que ${name}`,
  },
  breakEven: {
    title: 'Punto de equilibrio',
    what: 'Lo que tenías que vender para no perder.',
    passed: (amount: string) => `Lo pasaste por ${amount}`,
    short: (amount: string) => `Te faltaron ${amount}`,
    covers: 'Cubre tus costos',
    sold: (amount: string) => `Vendiste ${amount}`,
    noSales: 'No se puede calcular: no hay ventas en este periodo.',
    noRatio: 'No se puede calcular: cada peso que vendes no alcanza para tus costos variables.',
    noKinds: 'No se puede calcular: no pudimos separar tus gastos fijos y variables.',
  },
  prime: {
    title: 'Costo primo',
    what: 'Insumos y nómina. No incluye gastos fijos ni variables.',
    better: (pts: string, was: string) => `Mejoró ${pts} pts · antes ${was}%`,
    worse: (pts: string, was: string) => `Subió ${pts} pts · antes ${was}%`,
    same: (was: string) => `Igual que antes: ${was}%`,
    high: 'Arriba de lo normal',
    range: 'Rango normal: 55–65% de tus ventas',
  },
  retry: 'Intentar de nuevo',
  loading: 'Cargando el desglose…',
  error: 'No pudimos cargar el desglose.',
  empty: {
    day: 'Aún no hay ventas hoy',
    week: 'Aún no hay ventas esta semana',
    month: 'Aún no hay ventas este mes',
  } satisfies Record<Period, string>,
} as const;
