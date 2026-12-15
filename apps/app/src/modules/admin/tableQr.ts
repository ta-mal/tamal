import type { Area, Table, TablePayToken } from '@tamal/api-client';
import { orderedAreas, orderedTables } from './floor';

/** Is pay-at-table on for the location? Read with `catalog.read`, so a manager sees it too. */
export type PayState = 'on' | 'off';

export function payStateOf(enabled: boolean): PayState {
  return enabled ? 'on' : 'off';
}

/**
 * What the QR line says when the status could not be read. The line keeps room for the usual
 * text (`fallback`) so its failure moves nothing below; a server message that is longer could
 * wrap onto more lines and push the list, so it is said only when it is no longer than that.
 */
export function qrLoadProblem(message: string, fallback: string): string {
  const said = message.trim();
  return said !== '' && said.length <= fallback.length ? said : fallback;
}

/** The address a guest could type, written under a QR. Never the secret after the `#`. */
export function domainOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.host : '';
  } catch {
    return '';
  }
}

/**
 * What printing the sheet has to do first. The server shows a token once, so a table whose code
 * is not in hand needs a new one: `make` are those tables, and `replaces` counts the ones that
 * already had a live code (their stuck sticker would stop working).
 */
export function sheetPlan(
  tables: readonly Pick<Table, 'id'>[],
  held: ReadonlySet<string>,
  live: ReadonlySet<string>,
): { make: string[]; replaces: number } {
  const make = tables.filter((t) => !held.has(t.id)).map((t) => t.id);
  return { make, replaces: make.filter((id) => live.has(id)).length };
}

export interface Sticker {
  table: Table;
  code: TablePayToken;
}

/** One sticker per table that has its code in hand, in the order of the floor. */
export function stickers(
  areas: readonly Area[],
  tables: readonly Table[],
  codes: ReadonlyMap<string, TablePayToken>,
): Sticker[] {
  const out: Sticker[] = [];
  for (const area of orderedAreas(areas)) {
    for (const table of orderedTables(tables.filter((t) => t.area_id === area.id))) {
      const code = codes.get(table.id);
      if (code !== undefined) out.push({ table, code });
    }
  }
  return out;
}
