import type { MenuItem } from '@tamal/api-client';
import { shownAvailable } from '../../../local/soldOutDay';
import { S } from '../../../strings';
import { isAvailable, isOffMenu } from './menu';

/** The void reason "Se acabó" (settings' code): a dish that ran out. */
export const SOLD_OUT_REASON = 'out_of_stock';

/**
 * TM-2330: the voided dish can still be marked agotado here: on this tablet's menu, for sale, and
 * not the off-menu item. A dish already agotado shows no "Y marcar agotado"; a "Por hoy" whose end
 * has passed by `serverNowMs` (this tablet's estimate of the server's clock) is for sale, as the
 * sync's sweep will show it (`shownAvailable`, the same rule the mark itself follows).
 */
export const markableOut = (item: MenuItem | undefined, serverNowMs: number): boolean =>
  item !== undefined &&
  item.is_active !== false &&
  !isOffMenu(item) &&
  (isAvailable(item) || shownAvailable(false, item.sold_out?.ends_at, serverNowMs));

export interface VoidPlan {
  /** "Y marcar agotado" shows under the reasons. */
  chip: boolean;
  /** The void and the sold-out mark go together, signed by the one manager's PIN. */
  pairs: boolean;
  /** The person at the screen voids on her own, with no PIN (#1216). */
  own: boolean;
}

/**
 * TM-2330 (proposed, recommended default, waiter loop r170): what the void sheet does. The chip
 * shows for "Se acabó" on a dish still for sale (`offerSoldOut`). With it on, the one manager's
 * PIN typed for the void also signs the mark, so a PIN is asked even of a person who may void:
 * decision D4, a manager's PIN for every sold-out mark from the menu. Off, the void is as before.
 */
export function voidPlan(
  canVoid: boolean,
  offerSoldOut: boolean,
  reason: string | null,
  markOut: boolean,
): VoidPlan {
  const chip = offerSoldOut && reason === SOLD_OUT_REASON;
  const pairs = chip && markOut;
  return { chip, pairs, own: canVoid && !pairs };
}

/**
 * What the order says once a void stands. `marked`: null when no mark was asked; true when the
 * dish now reads agotado; false when the void stood but the mark could not be made (the person is
 * told to mark it from the menu, never left thinking it is off sale).
 */
export function voidedSaid(name: string, qty: number | undefined, marked: boolean | null): string {
  if (marked === false) return S.pos.voidSheet.markOutFailed(name);
  if (marked === true) {
    return qty === undefined
      ? S.pos.voidSheet.voidedOutToast(name)
      : S.pos.voidSheet.voidedOutToastPart(qty, name);
  }
  return qty === undefined
    ? S.pos.voidSheet.voidedToast(name)
    : S.pos.voidSheet.voidedToastPart(qty, name);
}
