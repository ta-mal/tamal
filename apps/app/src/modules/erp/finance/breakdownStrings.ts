/** Mexican Spanish texts of the full account of Finanzas (#1354, #2058). */
export const B = {
  title: 'Cuenta completa',
  line: 'Concepto',
  ofSales: '% de ventas',
  amount: 'Importe',
  effect: 'Efecto',
  change: 'Cambio',
  noData: 'sin dato',
  ofSalesShort: (pct: string) => `${pct}% ventas`,
  before: 'antes',
  hints: {
    net_sales: 'sin IVA',
    net_profit: 'antes de impuestos',
  } as Partial<Record<string, string>>,
  figures: {
    tickets: 'Cuentas',
    average: 'Ticket promedio',
    breakEven: 'Punto de equilibrio',
    prime: 'Costo primo',
  },
} as const;
