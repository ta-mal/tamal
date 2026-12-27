import type { CashMovement } from '@tamal/api-client';
import { isSafeDrop } from './safeDrop';

/**
 * #1666 (proposed, recommended default "conteo-ciego"; design 08 section 6.2): the blind count.
 * While a shift is open, what its drawer should hold (Caja's "Efectivo en caja ahora", the close's
 * "Debía haber", and the drop sheet's figures it can be worked out from) is shown only to
 * someone who may reopen (`pos.reopen`: an owner, an admin or a manager); once the shift is
 * counted it is no secret. The server's `tamal_pos_core.blind_count.may_see_drawer_cash` is the same rule, and
 * both are tested against `packages/api-contracts/vectors/blind_count.json`.
 */
export const SEES_OPEN_DRAWER = 'pos.reopen';

/** May a holder of `permissions` see what the drawer should hold? Always once `counted`. */
export function maySeeDrawerCash(permissions: readonly string[], counted: boolean): boolean {
  return counted || permissions.includes(SEES_OPEN_DRAWER);
}

/**
 * #1669 (proposed, recommended default "retiro-contado"): may a holder of `permissions` see the
 * amount of a drop to the safe? A drop of "all but the float" (offered only to who sees the
 * drawer) tells what the drawer held, so someone else's drop shows by `maySeeDrawerCash`; her
 * `own` drop she chose, so she always sees it. The server's
 * `tamal_pos_core.blind_count.may_see_drop_amount`; vectors `blind_drop.json`.
 */
export function maySeeDropAmount(
  permissions: readonly string[],
  counted: boolean,
  own: boolean,
): boolean {
  return own || maySeeDrawerCash(permissions, counted);
}

/**
 * The ids of the open drawer's movements whose amount Caja hides from the person at the screen
 * (`viewer`, null: nobody): each drop to the safe someone else made that they may not see
 * (`maySeeDropAmount`), and each correction of such a drop (its signed amount would give the
 * drop's back).
 */
export function hiddenDropAmounts(
  movements: readonly CashMovement[],
  viewer: string | null,
  permissions: readonly string[],
): Set<string> {
  const hidden = new Set<string>();
  for (const m of movements) {
    if (isSafeDrop(m) && !maySeeDropAmount(permissions, false, m.created_by === viewer)) {
      hidden.add(m.id);
    }
  }
  for (const m of movements) {
    if (m.kind === 'correction' && m.corrects_id != null && hidden.has(m.corrects_id)) {
      hidden.add(m.id);
    }
  }
  return hidden;
}
