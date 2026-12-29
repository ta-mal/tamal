import type { TicketRow } from './lines';

/**
 * The row of a dish that the tap just wrote: its newest line. A tap that merged writes a line
 * that replaces an older one, so the row keeps its place in the ticket and is not always the
 * last row of the dish (#2078). Ties go to the later row.
 */
export function addedRow(rows: readonly TicketRow[], menuItemId: string): TicketRow | undefined {
  let found: TicketRow | undefined;
  for (const row of rows) {
    if (row.line.menu_item_id !== menuItemId) continue;
    if (
      found === undefined ||
      Date.parse(row.line.created_at) >= Date.parse(found.line.created_at)
    ) {
      found = row;
    }
  }
  return found;
}
