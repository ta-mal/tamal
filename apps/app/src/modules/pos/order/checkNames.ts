import type { Check, Order, OrderLine } from '@tamal/api-client';
import { canPick, checkPickable } from '../../../local/activeCheck';
import type { Origins } from '../../../local/lineOrigins';
import { S } from '../../../strings';
import { ticketRows } from './lines';
import { originCheckName } from './origins';
import { seatCheckName } from './seatChecks';

/**
 * #1737: the short name of a check of a split by dish, as the strip names it but with no " de 3":
 * "Asiento 6" (#1321), "Mesa 2" (#1621), else "Cuenta 2". Null when the order has no current
 * check (not split by dish, one check, not open) or the check is not in the order.
 */
export function checkShortName(
  order: Order,
  checkId: string | null | undefined,
  origins: Origins | null = null,
): string | null {
  if (checkId == null || !checkPickable(order)) return null;
  const check = order.checks.find((c) => c.id === checkId);
  if (check === undefined) return null;
  return nameOf(order, check, origins);
}

function nameOf(order: Order, check: Check, origins: Origins | null): string {
  return (
    seatCheckName(order, check) ??
    originCheckName(order, origins, check) ??
    S.pos.split.checkAlone(check.seq)
  );
}

/** "en la Cuenta 2" for the notice after a dish is added; null when the order has no current check. */
export function addedWhere(
  order: Order,
  checkId: string | null | undefined,
  origins: Origins | null = null,
): string | null {
  const name = checkShortName(order, checkId, origins);
  return name === null ? null : S.pos.split.inCheck(name);
}

/**
 * "Cuenta 2", the check the ticket row `rowKey` of the order as saved is on (the row's newest
 * line), for the one-row notice, which leads with it so a long dish name never cuts it off; null
 * with no saved order or no current check.
 */
export function rowWhere(
  saved: Order | undefined,
  rowKey: string,
  origins: Origins | null = null,
): string | null {
  if (saved === undefined) return null;
  const row = ticketRows(saved).find((each) => each.key === rowKey);
  // #2018: a dish shared al centro says by how many checks: "Entre 4 cuentas · 1 × Flan".
  const shares = row?.line.share_check_ids ?? [];
  const byDish = saved.split_mode === 'by_item' || saved.split_mode === 'by_seat';
  if (byDish && shares.length > 1) return S.pos.split.sharedAmong(shares.length);
  if (!checkPickable(saved)) return null;
  return row === undefined ? null : checkShortName(saved, row.line.check_id, origins);
}

/**
 * What a line says about its check after a split by dish: "Cuenta 2", or "½ en cada cuenta" for a
 * dish checks share. Null with no current check, or when the check is named for the line's own
 * seat ("Asiento 6" is already said under the dish).
 */
export function lineCheckTag(
  order: Order,
  line: OrderLine,
  origins: Origins | null = null,
): string | null {
  if (!checkPickable(order)) return null;
  const shares = line.share_check_ids ?? [];
  if (shares.length > 1) return S.pos.split.sharedIn(shares.length);
  const name = checkShortName(order, line.check_id, origins);
  if (name === null || (line.seat != null && name === S.pos.item.seatN(line.seat))) return null;
  return name;
}

/**
 * The checks "Pasar a" offers for a line: every other check of the split with no payment
 * standing (none can take a dish, `move_check_paid`), by number. A dish on a check with a cobro
 * still offers them: the tap says why it stays (`move_line_paid`).
 */
export function moveTargets(
  order: Order,
  line: OrderLine,
  origins: Origins | null = null,
): { id: string; name: string }[] {
  if (!checkPickable(order)) return [];
  const shared = (line.share_check_ids ?? []).length > 1;
  return order.checks
    .filter((c) => canPick(order, c.id) && (shared || c.id !== line.check_id))
    .sort((a, b) => a.seq - b.seq)
    .map((c) => ({ id: c.id, name: nameOf(order, c, origins) }));
}
