import type { LocalDb, SqlStatement } from '../db/types';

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

/**
 * The ids of the dishes sold in the last 14 days before `nowMs`, most pieces first; a tie goes to
 * the dish that comes first on the menu. Sent lines that still stand, of this location only.
 */
export async function readTopSellers(db: LocalDb, nowMs: number): Promise<string[]> {
  const since = new Date(nowMs - TOP_SELLERS_DAYS * 86_400_000).toISOString();
  const rows = await db.query(
    `SELECT s.menu_item_id AS id
       FROM sold_line s LEFT JOIN menu_item m ON m.id = s.menu_item_id
      WHERE s.live = 1
        AND s.location_id = (SELECT value FROM local_state WHERE key = 'location_id')
        AND julianday(s.sent_at) >= julianday(?)
      GROUP BY s.menu_item_id
      ORDER BY SUM(CASE WHEN json_extract(m.doc, '$.sold_by_weight') = 1 THEN 1.0 ELSE s.qty END) DESC, COALESCE(MIN(m.sort_order), 1e9), MIN(m.name), s.menu_item_id
      LIMIT ?`,
    [since, TOP_SELLERS_READ],
  );
  return rows.map((row) => String(row.id));
}
