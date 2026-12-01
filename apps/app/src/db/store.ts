import type { Centavos } from '@tamal/api-client';

/**
 * One line of the test ticket of the diagnostics screen, as `printing/ticket.ts` reads it.
 *
 * This is all that is left of the stack proof's own store (#138). The app's data lives in the
 * local database of #142 (`src/local`), and the diagnostics screen makes these from the lines
 * of a real order.
 */
export interface DraftLine {
  id: string;
  menu_item_id: string;
  name: string;
  unit_price: Centavos;
  station_id: string | null;
  created_at: string;
}
