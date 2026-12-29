/**
 * TM-2105 (proposed, recommended default "dolares"; design 08 sections 6.1 and 6.2): the copy of
 * US dollar payments, apart from `strings.ts` so that file does not grow. Mexican Spanish.
 */

/** US cents as a person reads them: 2000 is "US$20.00", 123456 is "US$1,234.56". */
export function formatUsd(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}US$${grouped}.${String(abs - whole * 100).padStart(2, '0')}`;
}

/** A rate as typed and stored ("17.2500" reads "17.25"; at least two decimals). */
export function rateText(rate: string): string {
  const [whole = '0', fraction = ''] = rate.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  return `${whole}.${trimmed.padEnd(2, '0')}`;
}

export const DOLLARS = {
  /** Cobrar's method row. */
  method: 'Dólares',
  todayRate: (rate: string) => `Tipo de cambio de hoy ${rateText(rate)}`,
  paysWith: 'Paga en dólares con',
  other: 'Otro',
  worth: (usd: string, pesos: string, rate: string) =>
    `${usd} = ${pesos} al tipo de cambio ${rateText(rate)}`,
  usdBad: 'Escribe los dólares que recibiste, por ejemplo 20 o 20.50.',
  usdShort: (missing: string) => `Faltan ${missing} para cubrir el cobro.`,
  /** Partial dollars: what they pay, and that the rest is still owed. */
  partial: (pesos: string) => `Los dólares cubren ${pesos}. El resto se cobra después.`,
  /** A paid bill, a closed bill and the corte's payment rows. */
  paidWith: (usd: string, rate: string) => `Pagó con ${usd} (${rateText(rate)})`,
  /** Caja's row. */
  rateTitle: 'Tipo de cambio del dólar',
  rateNone: 'Sin fijar',
  rateToday: (pesos: string) => `Dólar hoy ${pesos}`,
  set: 'Fijar',
  change: 'Cambiar',
  clear: 'Quitar',
  clearAsk: 'Hoy ya no se cobrará en dólares. Se puede volver a fijar.',
  padTitle: 'Tipo de cambio del dólar',
  padAsk: '¿Cuántos pesos por dólar?',
  padHint: 'Por ejemplo 17.25',
  save: 'Guardar',
  cancel: 'Cancelar',
  rateBad: 'Escribe un tipo de cambio como 17.25 (hasta 4 decimales).',
  managerPin: 'Pide a un gerente que escriba su PIN para fijar el tipo de cambio.',
  clearPin: 'Pide a un gerente que escriba su PIN para quitar los dólares de hoy.',
  offline:
    'Sin conexión: el tipo de cambio necesita internet. No se guardó nada; inténtalo cuando vuelva la conexión.',
  refused: 'Solo un gerente puede fijar el tipo de cambio. No se guardó nada.',
  failed: 'No se pudo guardar el tipo de cambio. No se guardó nada; inténtalo de nuevo.',
  saved: (rate: string) => `Listo: el dólar hoy vale $${rateText(rate)}.`,
  cleared: 'Listo: hoy ya no se cobra en dólares.',
  /** Count sheet and corte. */
  countRow: 'Dólares (US$)',
  countHint: 'Total en dólares y centavos',
  countBad: 'Escribe los dólares contados, por ejemplo 45 o 45.50.',
  pesosTitle: 'Pesos',
  usdTitle: 'Dólares',
  shouldHave: 'Debía haber',
  counted: 'Contaste',
  difference: 'Diferencia',
  even: 'Cuadra',
  short: (usd: string) => `Falta ${usd}`,
  over: (usd: string) => `Sobra ${usd}`,
  corteTitle: 'DÓLARES EN CAJA',
  notCounted: 'Sin contar',
} as const;
