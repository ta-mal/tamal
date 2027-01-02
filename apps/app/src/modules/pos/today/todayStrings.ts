/** #1757 (proposed, recommended default "ventas-hoy"): the words of "Ventas de hoy". */
export const TODAY_ES = {
  title: 'Ventas de hoy',
  day: (date: string) => {
    const [y, m, d] = date.split('-').map(Number);
    const local = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
    const words = local.toLocaleDateString('es-MX', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
    return `Día de trabajo: ${words}`;
  },
  sold: 'Vendido',
  bills: (n: number) => (n === 1 ? '1 cuenta cobrada' : `${n} cuentas cobradas`),
  tips: (amount: string) => `Propinas ${amount}`,
  // TM-2030 (proposed, recommended default; waiter loop r105): under "Vendido", only with one
  refunds: (amount: string) => `Devoluciones −${amount}`,
  // DECISION (proposed, 2026-12-28, #1994): under the total (which already leaves them out), the
  // bills a guest left without paying and what they still owe.
  walkouts: (count: number, amount: string) => `Se fueron sin pagar: ${count} · ${amount}`,
  byHour: 'Por hora',
  byWaiter: 'Por mesero',
  waiterLine: (bills: number, tips: string) =>
    `${bills === 1 ? '1 cuenta' : `${bills} cuentas`}, propinas ${tips}`,
  // #1998 (proposed, "falta-motivo"): the drawers that closed short or over today
  cashTitle: 'Diferencias de caja',
  cashLine: (name: string, over: boolean, amount: string, note: string | null) =>
    `Caja de ${name} · ${over ? 'Sobra' : 'Falta'} ${amount} · ${note ?? 'Sin motivo'}`,
  // #1859 (proposed, recommended default "mas-vendido"; waiter loop r59)
  topTitle: 'Lo más vendido hoy',
  unitsSold: (units: string) => (units === '1' ? '1 vendido' : `${units} vendidos`),
  kilos: (units: string) => `${units} kg`,
  seeAll: (n: number) => `Ver todos (${String(n)})`,
  noDishes: 'Todavía no se vende nada hoy.',
  dishesSum: (amount: string) => `Suma de los platillos: ${amount}`,
  refundsOut: (amount: string) => `No incluye ${amount} de platillos devueltos.`,
  dishesFailed: 'No se pudo leer lo más vendido. Se vuelve a intentar cada minuto.',
  none: 'Todavía no hay ventas hoy.',
  noneByWaiter: 'Nadie ha cobrado una cuenta hoy.',
  updated: (time: string) => `Actualizado ${time}`,
  loading: 'Leyendo las ventas…',
  failed: 'No se pudieron leer las ventas. Se vuelve a intentar cada minuto.',
  // not "Sin conexión": a server error while online lands here too
  failedStale: (time: string) =>
    `No se pudieron leer las ventas; estas son las de las ${time}. Se vuelve a intentar cada minuto.`,
  // a 403: retrying will not help, so it does not promise to
  refused:
    'Tu PIN no tiene permiso para ver las ventas. Pídeselo a quien administra el restaurante.',
  // DECISION (proposed, recommended default "anulaciones-del-dia", 2026-12-28, #1970, waiter
  // loop r90): the day's voids as one line with their count and sum, opening with one tap to
  // each one, in the corte's "Cancelaciones" words: who took it off, who allowed it, why
  voids: 'Cancelaciones',
  voidsMore: (n: number) => `Y ${n} más antes`,
  // DECISION (proposed, recommended default, blind loop r176, TM-2345): under "Cancelaciones", one
  // closed line "Descuentos y cortesías N · $X" (the bills of the day on this tablet); one tap
  // lists them in the corte's words (who, when, what, why, how much)
  given: 'Descuentos y cortesías',
};
