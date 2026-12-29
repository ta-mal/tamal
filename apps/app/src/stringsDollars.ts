/**
 * TM-2105 (proposed, recommended default "dolares"; design 08 sections 6.1 and 6.2): the copy of
 * US dollar payments, apart from `strings.ts` so that file does not grow. Mexican Spanish.
 */
import { handInMoves, type HandInUsd, NO_USD } from './local/handInDollars';
import { formatCentavos, S } from './strings';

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
  // skeptic round 2: a rate outside 5 to 50 pesos per dollar asks once more ("172.5" for "17.25")
  rateSure: (rate: string) => `¿Seguro? $${rateText(rate)} por dólar`,
  rateSureYes: 'Sí, guardar',
  rateSureFix: 'Corregir',
} as const;

/**
 * TM-2105 (skeptic round 2): a waiter's hand-in holding dollars, in the cashier's words for
 * Caja's rows ("US$20.00 · le das $85.00": she hands the dollars, he gives back the change she
 * paid from her pocket; "US$20.00 y $15.00": pesos her way too). No dollars: the pesos alone.
 */
export function cashierHandIn(pending: number, usd: HandInUsd | undefined): string {
  const moves = handInMoves(pending, usd ?? NO_USD);
  if (moves === null) return formatCentavos(pending);
  const dollars = formatUsd(moves.usd);
  if (moves.pesos < 0) return `${dollars} · le das ${formatCentavos(-moves.pesos)}`;
  return moves.pesos > 0 ? `${dollars} y ${formatCentavos(moves.pesos)}` : dollars;
}

/** The same in her words on Mi turno: "Entrega {big} {rest}". */
export function mineHandIn(
  pending: number,
  usd: HandInUsd | undefined,
): { big: string; rest: string } {
  const moves = handInMoves(pending, usd ?? NO_USD);
  if (moves === null) return { big: formatCentavos(pending), rest: 'al cajero' };
  const big = formatUsd(moves.usd);
  if (moves.pesos < 0) return { big, rest: `al cajero y recibe ${formatCentavos(-moves.pesos)}` };
  return {
    big,
    rest: moves.pesos > 0 ? `y ${formatCentavos(moves.pesos)} al cajero` : 'al cajero',
  };
}

/**
 * Mi turno's line for a hand-in already received (TM-2100 "Entregaste $170.00 a Beto a las …"),
 * worded like `mineHandIn` when the receipt took dollars: "Entregaste US$20.00 a Beto y
 * recibiste $85.00 a las …", or "Entregaste US$20.00 y $15.00 a Beto a las …".
 */
export function handedInLine(
  amount: number,
  usd: HandInUsd | undefined,
  cashier: string | null,
  when: { date: string | null; time: string } | null,
): string {
  const moves = handInMoves(amount, usd ?? NO_USD);
  if (moves === null) return S.pos.mine.handedIn(formatCentavos(amount), cashier, when);
  const dollars = formatUsd(moves.usd);
  const what = moves.pesos > 0 ? `${dollars} y ${formatCentavos(moves.pesos)}` : dollars;
  const back = moves.pesos < 0 ? ` y recibiste ${formatCentavos(-moves.pesos)}` : '';
  const time =
    when === null ? '' : `${when.date === null ? '' : ` el ${when.date}`} a las ${when.time}`;
  return `Entregaste ${what} ${cashier === null ? 'al cajero' : `a ${cashier}`}${back}${time}`;
}
