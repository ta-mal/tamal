import type { MenuItem, Station } from '@tamal/api-client';
import { OPEN_PRICE_FLOOR } from '../../../local/orderDocs';
import { parsePesos } from '../pay/pesos';

/**
 * #1930 (proposed, "platillo-libre"): what the sheet of a dish that is not on the menu checks and
 * hands back. Pure, so the sheet and the tests read the same rules; the order's own checks
 * (`lineOf`) stay the last word.
 */

/** The longest name a waiter types (the menu's own `Name` limit). */
export const OFF_MENU_NAME_MAX = 120;

export interface OffMenuForm {
  name: string;
  /** Pesos as typed ("95", "95.50"). */
  priceText: string;
  qty: number;
  stationId: string | null;
  /** The location's `off_menu_pin_above`, centavos a unit. */
  limit: number;
  /** A manager with a PIN is on this tablet (`authority.priceApprovers`). */
  hasApprover: boolean;
}

export type OffMenuProblem =
  'name_required' | 'price_required' | 'price_invalid' | 'price_too_low' | 'price_needs_manager';

export interface OffMenuCheck {
  /** The typed price in centavos; null while it is not a price. */
  unit: number | null;
  /** What it charges, centavos: count times price; null while there is no price. */
  amount: number | null;
  problem: OffMenuProblem | null;
  /** Above the limit and a manager can allow it: the PIN pad is next, not an error. */
  needsManager: boolean;
}

/** The first thing wrong with the form, and whether a manager's PIN is what it waits for. */
export function checkOffMenu(form: OffMenuForm): OffMenuCheck {
  const unit = parsePesos(form.priceText);
  const priced = unit !== null && unit >= 1 ? unit : null;
  const amount = priced === null ? null : priced * form.qty;
  const above = priced !== null && priced >= OPEN_PRICE_FLOOR && priced > form.limit;
  const needsManager = above && form.hasApprover;
  let problem: OffMenuProblem | null = null;
  if (form.name.trim() === '') problem = 'name_required';
  else if (priced === null) {
    problem = form.priceText.trim() === '' ? 'price_required' : 'price_invalid';
  } else if (priced < OPEN_PRICE_FLOOR) problem = 'price_too_low';
  else if (above && !form.hasApprover) problem = 'price_needs_manager';
  return { unit: priced, amount, problem, needsManager };
}

export interface OffMenuChoice {
  name: string;
  /** Centavos a unit, with IVA. */
  unitPrice: number;
  /** Whole, from 1. */
  qty: number;
  stationId: string | null;
}

/** What the order takes for the dish: call it only when `checkOffMenu` found no problem. */
export function offMenuChoice(form: OffMenuForm): OffMenuChoice {
  return {
    name: form.name.trim(),
    unitPrice: parsePesos(form.priceText) ?? 0,
    qty: form.qty,
    stationId: form.stationId,
  };
}

/** The station the sheet starts on: the off-menu item's own, else the first kitchen, else any. */
export function defaultStationId(
  stations: readonly Station[],
  item: Pick<MenuItem, 'station_id'>,
): string | null {
  return (
    stations.find((s) => s.id === item.station_id)?.id ??
    stations.find((s) => s.kind === 'kitchen')?.id ??
    stations[0]?.id ??
    null
  );
}
