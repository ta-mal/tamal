import type { Order } from '@tamal/api-client';

/** Lower case and no accents: "López" is found by "lopez". */
function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** An amount typed as on a card ("$145.50", "1,250"), in centavos, or null when it is no amount. */
function typedPesos(token: string): { centavos: number | null; pesos: number } | null {
  const text = token.replace(/[$,]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  return {
    centavos: text.includes('.') ? Math.round(value * 100) : null,
    pesos: Math.floor(value),
  };
}

function matchesToken(
  order: Order,
  token: string,
  names: Readonly<Record<string, string | undefined>>,
) {
  if (token === 'mesa') return order.table_id != null;
  const label = plain(order.table_label ?? '');
  if (label !== '' && (label === token || (token.length > 1 && label.includes(token)))) return true;
  // The folio ("A-0012") only for three characters or more: "3" is a table, not a folio.
  const words = [
    order.name ?? '',
    token.length >= 3 ? order.folio : '',
    names[order.assigned_to] ?? '',
    names[order.opened_by] ?? '',
  ];
  if (words.some((word) => plain(word).includes(token))) return true;
  const typed = typedPesos(token);
  if (typed === null) return false;
  const total = order.totals.total;
  // "145.50" is that total exactly; "145" is any total of 145 pesos and some centavos.
  return typed.centavos === null
    ? Math.floor(total / 100) === typed.pesos
    : total === typed.centavos;
}

/** How many bills Mesas draws at once, searched or not: the rest is reached by a narrower search. */
export const CLOSED_SHOWN = 30;

/** The bills to draw out of what was found, and how many were left out. */
export function shownClosed(found: readonly Order[]): { shown: Order[]; more: number } {
  return { shown: found.slice(0, CLOSED_SHOWN), more: Math.max(0, found.length - CLOSED_SHOWN) };
}

/**
 * TM-1844: the closed bills that match what a waiter typed, by table ("12", "mesa 3"), by the
 * name of the waiter who had it or the name given to the order, or by total ("$145.50", "145").
 * Every word must match something; an empty search is every bill, in the order given.
 */
export function searchClosedChecks(
  orders: readonly Order[],
  query: string,
  names: Readonly<Record<string, string | undefined>>,
): Order[] {
  const tokens = plain(query)
    .split(/\s+/)
    .filter((token) => token !== '');
  if (tokens.length === 0) return [...orders];
  return orders.filter((order) => tokens.every((token) => matchesToken(order, token, names)));
}
