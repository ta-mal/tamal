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
