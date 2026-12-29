import type { Order, Table } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { FloorTable } from '../../../local/queries';
import { heldBy, isFree } from './tableActions';
import { TableTile } from './TableTile';

/**
 * TM-1830 (proposed, recommended default, waiter loop r52): a table whose bill was joined into
 * another table's reads "Unida a Mesa 5" in the occupied style, never "Libre"; the table that
 * took it in reads "Mesa 5 + 6"; an order another tablet opened on the joined table says so.
 */
const t5 = { id: 't5', area_id: 'a', label: '5', seats: 4, version: 1 } as unknown as Table;
const t6 = { id: 't6', area_id: 'a', label: '6', seats: 4, version: 1 } as unknown as Table;
const host = {
  id: 'h',
  table_id: 't5',
  assigned_to: 'ana',
  opened_at: '2026-12-27T18:00:00Z',
  status: 'open',
  lines: [],
  checks: [],
  payments: [],
  totals: { total: 0, paid: 0, due: 0 },
} as unknown as Order;
const stale = { ...host, id: 's', table_id: 't6', assigned_to: 'beto' } as unknown as Order;
// (the join above is at 18:05; `host` opened at 18:00)

const tile = (floorTable: FloorTable) =>
  renderToStaticMarkup(
    <TableTile
      floorTable={floorTable}
      now={Date.parse('2026-12-27T18:10:00Z')}
      who={() => 'Ana'}
      onOpen={() => undefined}
    />,
  );

describe('the tile of a joined table', () => {
  const since = Date.parse('2026-12-27T18:05:00Z') * 1000;
  const joined: FloorTable = {
    table: t6,
    orders: [],
    joinedInto: { order: host, table: t5, since },
  };

  it('reads "Unida a Mesa 5", in the occupied style, never "Libre"', () => {
    const markup = tile(joined);
    expect(markup).toContain('Unida a Mesa 5');
    expect(markup).not.toContain('Libre');
    expect(markup).toContain('is-open');
    expect(markup).not.toContain('is-free');
  });

  it('is not free and is held by the waiter of the bill that took it in', () => {
    expect(isFree(joined)).toBe(false);
    expect(isFree({ table: t6, orders: [] })).toBe(true);
    expect(heldBy(joined, 'ana')).toBe(true);
    expect(heldBy(joined, 'beto')).toBe(false);
  });

  it('is "Mesa 5 + 6" on the tile that holds it', () => {
    const markup = tile({ table: t5, orders: [host], holds: [t6] });
    expect(markup.replace(/<[^>]+>/g, '')).toContain('Mesa 5 + 6');
  });

  it('keeps an order another tablet opened on it, with the notice for a manager', () => {
    const late: Order = { ...stale, opened_at: '2026-12-27T18:08:00Z' };
    const markup = tile({ ...joined, orders: [late] });
    expect(markup).toContain('Mesa unida a Mesa 5 · revisar');
    expect(markup).not.toContain('Libre');
  });

  it('adds no notice to a bill the table already had well before the join', () => {
    const old: Order = { ...stale, opened_at: '2026-12-27T17:00:00Z' };
    expect(tile({ ...joined, orders: [old] })).not.toContain('revisar');
  });
});
