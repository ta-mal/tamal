/**
 * What a search reads of a closed bill: a whole `Order` or the list's card (`ClosedCheck`,
 * #1983) both have it.
 */
export interface SearchedBill {
  folio: string;
  table_id?: string | null | undefined;
  table_label?: string | null | undefined;
  name?: string | null | undefined;
  assigned_to: string;
  opened_by: string;
  totals: { total: number };
}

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
  order: SearchedBill,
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

/**
 * How many bills Mesas draws per page, searched or not (#1983): "Ver más" draws the next page, so
 * every bill found is reachable without a search, and 1,000 bills never draw 1,000 cards at once.
 */
export const CLOSED_SHOWN = 30;

/**
 * #1983: what the list holds out of what was read (`readClosedChecks` brings one bill past
 * `cap` only to say so): at most `cap` bills, and whether there were more ("Más de 3,500").
 */
export function capClosed<T>(read: readonly T[], cap: number): { all: T[]; capped: boolean } {
  const capped = read.length > cap;
  return { all: capped ? read.slice(0, cap) : [...read], capped };
}

/** The first `pages` pages of what was found (at least one), and how many are left out. */
export function shownClosed<T>(found: readonly T[], pages = 1): { shown: T[]; more: number } {
  const upTo = Math.max(1, Math.floor(pages)) * CLOSED_SHOWN;
  return { shown: found.slice(0, upTo), more: Math.max(0, found.length - upTo) };
}

/**
 * TM-1844: the closed bills that match what a waiter typed, by table ("12", "mesa 3"), by the
 * name of the waiter who had it or the name given to the order, or by total ("$145.50", "145").
 * Every word must match something; an empty search is every bill, in the order given.
 */
export function searchClosedChecks<T extends SearchedBill>(
  orders: readonly T[],
  query: string,
  names: Readonly<Record<string, string | undefined>>,
): T[] {
  const tokens = plain(query)
    .split(/\s+/)
    .filter((token) => token !== '');
  if (tokens.length === 0) return [...orders];
  return orders.filter((order) => tokens.every((token) => matchesToken(order, token, names)));
}
