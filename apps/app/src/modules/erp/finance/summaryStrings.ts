import type { CompareMode } from './periods';
import type { Period } from './summary';

/** Mexican Spanish texts of Finanzas › Resumen (#1111). */
export const SUMMARY_ES = {
  tabs: { label: 'Vista de finanzas', summary: 'Resumen', breakdown: 'Desglose' },
  periods: {
    day: 'Día',
    week: 'Semana',
    month: 'Mes',
    year: 'Año',
    custom: 'Elegir fechas',
  } satisfies Record<Period, string>,
  compare: {
    previous: 'Periodo anterior',
    year: 'Año pasado',
    other: 'Otras fechas',
  } satisfies Record<CompareMode, string>,
  panel: {
    title: 'Periodo',
    view: 'Ver',
    from: 'Desde',
    to: 'Hasta',
    compare: 'Comparar con',
    previous: 'Periodo anterior',
    year: 'Mismo periodo del año pasado',
    other: 'Otras fechas',
    otherHint: 'Las que tú elijas',
    start: 'Empieza el',
    ends: (date: string, days: number) =>
      days === 1
        ? { lead: 'Termina el ', date, tail: ': el mismo día.' }
        : { lead: 'Termina el ', date, tail: `: los mismos ${days} días.` },
    apply: 'Ver comparación',
    errors: {
      missing: 'Escribe las dos fechas.',
      order: 'El inicio no puede ser después del fin.',
      future: 'No se pueden elegir fechas futuras.',
      long: 'Elige 366 días como máximo.',
    },
    otherError: (latest: string) =>
      `Para terminar antes de hoy, empieza a más tardar el ${latest}.`,
    otherMissing: 'Escribe en qué fecha empieza.',
  },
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
  // a compared period that cannot be compared in full (#1374)
  gap: {
    none: 'Sin comparación',
    noSales: 'sin ventas en ese periodo',
    noCostsOf: (name: string) => `sin costos de ${name} para comparar`,
    partCostsOf: (name: string) => `sin costos de parte de ${name} para comparar`,
    hasNoCosts: (name: string) => `${name} no tiene costos`,
    partHasNoCosts: (name: string) => `Parte de ${name} no tiene costos`,
    noCostsWhy:
      'Esas ventas vienen de Soft Restaurant, así que solo comparamos ventas y ticket promedio.',
    partWhy:
      'Algunas ventas vienen de Soft Restaurant, así que solo comparamos ventas y ticket promedio.',
    noSalesTitle: (name: string) => `${name}: sin ventas en ese periodo`,
    noSalesWhy: 'No hay con qué comparar.',
  },
  review: 'Revisa',
  points: 'pts',
  empty: {
    day: 'Aún no hay ventas hoy',
    week: 'Aún no hay ventas esta semana',
    month: 'Aún no hay ventas este mes',
    year: 'Aún no hay ventas este año',
    custom: 'No hay ventas en esas fechas',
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
    by: { day: 'día', week: 'semana', month: 'mes' },
    what: { sales: 'Ventas netas', profit: 'Utilidad' },
    best: 'Mejor',
    worst: 'Peor',
    bar: (day: string, value: string) => `${day}: ${value}`,
    lost: (value: string) => `perdiste ${value}`,
    met: '✓ Meta',
    short: 'Faltó',
    going: 'Van',
    of: 'de',
    goalMet: 'meta cumplida',
    goalShort: (value: string) => `faltaron ${value} para la meta`,
    goalGoing: (goal: string) => `la meta de hoy es ${goal}`,
  },
  goals: {
    open: 'Metas',
    dayLine: 'Meta del día',
    progress: (reached: number, days: number, pct: number) =>
      `Llegaste ${reached} de ${days} ${days === 1 ? 'día' : 'días'} · ${pct}% de la meta`,
    title: 'Metas de venta',
    place: 'Sucursal',
    pickPlace: 'Elige una sucursal',
    note: 'Sin IVA, por día. Deja vacío el día que no quieras medir.',
    past: 'Cambiar una meta también cambia cómo se comparan las semanas pasadas.',
    day: 'Día',
    goal: 'Meta',
    thisWeek: 'Esta semana',
    weekdays: ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'],
    total: 'Meta de la semana',
    invalid: 'Escribe cada meta en pesos, mayor que cero, o deja el día vacío.',
    cancel: 'Cancelar',
    save: 'Guardar metas',
    saving: 'Guardando…',
    offline: 'Sin conexión',
    failed: 'No se pudieron guardar las metas. Intenta de nuevo.',
    saved: 'Metas guardadas',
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
  star: 'Mayor ganancia',
  little: 'Menor ganancia',
  left: (pesos: string) => `dejó ${pesos}`,
  sold: (pesos: string) => `vendió ${pesos}`,
  noRecipe: 'Sin receta',
} as const;

const times = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Texts of "Dinero perdido" (#210). */
export const LOST_ES = {
  titulo: 'Dinero perdido',
  hastaHoy: (month: string) => `${month}, hasta hoy`,
  hastaEl: (month: string, day: number) => `${month}, hasta el ${day}`,
  parte: { shortage: 'Faltó al contar', waste: 'Merma', price_rises: 'Subidas de precio' },
  explica: {
    shortage: 'Lo que debía haber y no estaba.',
    waste: 'Lo que se anotó como merma.',
    price_rises: 'Lo que pagaste de más por precios que subieron 20% o más.',
  },
  enConteos: (qty: string, n: number) => `${qty} en ${times(n, 'conteo', 'conteos')}`,
  enMermas: (qty: string, n: number) => `${qty} en ${times(n, 'merma', 'mermas')}`,
  subida: (more: string, unit: string, qty: string) => `${more} más por ${unit}, en ${qty}`,
  sinContar: (qty: string) =>
    `De lo que compraste, ${qty} ya están en faltantes o merma. No se suman otra vez.`,
  sinConteo: 'Cuenta tu inventario para ver este número',
  sinConteoTexto: 'Sin un conteo no se sabe cuánto falta.',
  // a count made today is not of a period that ended: nothing to ask for
  sinConteoPasado: 'No se contó el inventario en estas fechas',
  contar: 'Contar',
  verConteos: 'Ver conteos',
  nada: 'Nada en este mes',
  faltaUna: (place: string) => `Incompleto: falta contar en ${place}.`,
  faltanVarias: (n: number) => `Incompleto: falta contar en ${times(n, 'sucursal', 'sucursales')}.`,
  partes: 'De dónde sale el dinero perdido',
  cargando: 'Cargando el dinero perdido…',
  error: 'No pudimos cargar el dinero perdido.',
} as const;

/** Texts of "Tu resumen del sábado" (#214), on the screen and in the message to share. */
export const DAILY_ES = {
  titulo: (weekday: string) => `Tu resumen del ${weekday}`,
  entrada: 'Ventas, utilidad y lo que hay que revisar',
  sinVentasAyer: 'Ayer no hubo ventas',
  ultimo: (day: string) => `Tu último resumen es del ${day}.`,
  volver: 'Finanzas',
  won: (loss: boolean) => (loss ? 'Perdiste' : 'Ganaste'),
  ofSales: (pct: string) => `${pct}% de tus ventas`,
  sold: 'Vendiste ',
  inTickets: (n: number, change: string) =>
    ` en ${n === 1 ? '1 cuenta' : `${n.toLocaleString('es-MX')} cuentas`}${change}.`,
  change: (pct: number | null, was: string) =>
    pct === null
      ? ''
      : pct === 0
        ? `, igual que ${was}`
        : `, ${Math.abs(pct)}% ${pct > 0 ? 'más' : 'menos'} que ${was}`,
  gross: (pesos: string, margin: string | null) =>
    `Quitando insumos y merma te quedaron ${pesos}${margin === null ? '' : `, un margen de ${margin}%`}.`,
  costs: (pesos: string) => `La nómina, los gastos y las comisiones del día fueron ${pesos}.`,
  notEnough: (pesos: string) =>
    `No alcanzó para la nómina, los gastos y las comisiones del día, que fueron ${pesos}.`,
  split: (loss: boolean) =>
    loss ? 'No alcanzó para los gastos del día' : 'A dónde se fue lo que vendiste',
  piece: { sales: 'Vendiste', supplies: 'Insumos y merma', costs: 'Nómina, gastos y comisiones' },
  rest: (loss: boolean) => (loss ? 'Te faltó' : 'Te quedó'),
  week: 'Ventas de los últimos 7 días',
  noSales: 'sin ventas',
  places: 'Por sucursal',
  placeSold: (pesos: string) => `Vendió ${pesos}`,
  placeWon: (loss: boolean) => (loss ? 'Perdió' : 'Ganó'),
  placeLine: (name: string, sales: string, loss: boolean, profit: string) =>
    `${name}: vendió ${sales} y ${loss ? 'perdió' : 'ganó'} ${profit}.`,
  review: 'Para revisar',
  held: (n: number) =>
    n === 1
      ? '1 cuenta en revisión no suma ventas ni costos'
      : `${n} cuentas en revisión no suman ventas ni costos`,
  heldTitle: 'Cuentas en revisión',
  heldWhy: 'Todavía no cuentan en tus ventas.',
  heldTotal: 'Sin contar',
  ticket: (folio: string) => `Cuenta ${folio}`,
  alerts: (n: number) => times(n, 'alerta pendiente', 'alertas pendientes'),
  more: (n: number) => ` y ${n} más`,
  inFinance: 'Ver en Finanzas',
  share: 'Compartir',
  loading: 'Cargando tu resumen…',
  error: 'No pudimos cargar tu resumen.',
  partial: 'No pudimos cargar las sucursales o lo que hay que revisar.',
} as const;
