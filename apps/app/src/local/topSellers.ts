import type { Location } from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';
import { onServerClock } from './serverClock';
import { businessDayStartMs } from './shiftDay';

/**
 * "Lo más pedido" (#1243, design 08 section 5.2, decision 11): the dishes this location sold
 * most in the last 14 days, worked out on the device from `sold_line` (kept by a trigger on the
 * order documents; schema 9). Two tablets may differ and that is fine: each ranks what it has.
 */

/** The tally leaves with the location (`clearLocal`); a snapshot keeps it. */
export const clearSold = (): SqlStatement => ({ sql: `DELETE FROM sold_line` });

/** The tally keeps 30 days: the tab reads 14, the rest is margin. */
export const pruneSold = (serverTime: string): SqlStatement => ({
  sql: `DELETE FROM sold_line WHERE julianday(sent_at) < julianday(?) - 30`,
  params: [serverTime],
});

export const TOP_SELLERS_DAYS = 14;
/** Shown on the tab. The reader returns more, so a sold-out or archived dish leaves room. */
export const TOP_SELLERS_SHOWN = 12;
const TOP_SELLERS_READ = 40;
/** No upper bound: later than any `sent_at` the calendar allows (2199-12-31, contract 5.1). */
const NO_END = '9999-12-31T23:59:59Z';

/**
 * The ids of the dishes sold in the last 14 days before `nowMs`, most pieces first; a tie goes to
 * the dish that comes first on the menu. Sent lines that still stand, of this location only.
 */
export async function readTopSellers(db: LocalDb, nowMs: number): Promise<string[]> {
  return rankSold(db, nowMs - TOP_SELLERS_DAYS * 86_400_000, null);
}

/**
 * #1770 (waiter loop r38 nit, proposed with "caja-de-ayer"): the ranking of the business day,
 * which stays the same all day: the 14 days before the day began (the location's cutoff, on the
 * server's clock as the last pulls told it), so a sale today never moves a tile. A location with
 * no sale before today (its first day), or a tablet with no location yet, ranks as before.
 */
export async function readTopSellersOfDay(db: LocalDb, tabletNowMs: number): Promise<string[]> {
  const nowMs = onServerClock(tabletNowMs);
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = 'location'`);
  let location: Partial<Location> | null = null;
  try {
    location = row === undefined ? null : (JSON.parse(String(row.value)) as Partial<Location>);
  } catch {
    // a row it cannot read ranks as before, never fails the menu
  }
  const start =
    location?.timezone == null || location.business_day_cutoff == null
      ? null
      : businessDayStartMs(
          { timezone: location.timezone, business_day_cutoff: location.business_day_cutoff },
          nowMs,
        );
  if (start !== null) {
    const ranked = await rankSold(db, start - TOP_SELLERS_DAYS * 86_400_000, start);
    if (ranked.length > 0) {
      // Newness is tested against every dish sold in the 14 days, not the 40 the tab reads, and
      // only dishes still on the menu take one of the new places.
      const sinceMs = start - TOP_SELLERS_DAYS * 86_400_000;
      const everSold = await rankSold(db, sinceMs, start, { limit: NO_LIMIT });
      const today = await rankSold(db, start, null, { limit: NO_LIMIT, onMenu: true });
      return withNewToday(ranked, everSold, today);
    }
  }
  return readTopSellers(db, nowMs);
}

/** TM-2248: at most this many dishes new today hold a place of the tab's `TOP_SELLERS_SHOWN`. */
const NEW_TODAY_MAX = 3;

/**
 * TM-2248 (waiter loop r146, proposed, recommended default): a dish with no sale in the 14 days
 * before today (a new dish, tonight's special) that has sold today goes in the last places of the
 * tab's 12, the one sold most today first, so it is one tap from its second ring on. The dishes
 * ranked by the 14 days keep their order (#1770); the new ones take at most three places.
 */
function withNewToday(history: string[], everSold: string[], today: string[]): string[] {
  const known = new Set(everSold);
  const fresh = today.filter((id) => !known.has(id)).slice(0, NEW_TODAY_MAX);
  if (fresh.length === 0) return history;
  // The new dishes sit before the tail of the history, not after it: the reader returns more than
  // the tab shows so an archived dish leaves room, and the tail still fills what is left.
  const at = TOP_SELLERS_SHOWN - fresh.length;
  return [...history.slice(0, at), ...fresh, ...history.slice(at)];
}

const NO_LIMIT = 100_000;

async function rankSold(
  db: LocalDb,
  sinceMs: number,
  beforeMs: number | null,
  opts: { limit?: number; onMenu?: boolean } = {},
): Promise<string[]> {
  const rows = await db.query(
    `SELECT s.menu_item_id AS id
       FROM sold_line s LEFT JOIN menu_item m ON m.id = s.menu_item_id
      WHERE s.live = 1
        AND (? = 0 OR (m.id IS NOT NULL AND COALESCE(json_extract(m.doc, '$.is_active'), 1) != 0))
        AND s.location_id = (SELECT value FROM local_state WHERE key = 'location_id')
        AND julianday(s.sent_at) >= julianday(?)
        AND julianday(s.sent_at) < julianday(?)
      GROUP BY s.menu_item_id
      ORDER BY SUM(CASE WHEN json_extract(m.doc, '$.sold_by_weight') = 1 THEN 1.0 ELSE s.qty END) DESC, COALESCE(MIN(m.sort_order), 1e9), MIN(m.name), s.menu_item_id
      LIMIT ?`,
    [
      opts.onMenu === true ? 1 : 0,
      new Date(sinceMs).toISOString(),
      beforeMs === null ? NO_END : new Date(beforeMs).toISOString(),
      opts.limit ?? TOP_SELLERS_READ,
    ],
  );
  return rows.map((row) => String(row.id));
}
