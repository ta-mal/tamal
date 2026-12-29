import type { Area, Table } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from '../../../local/fixtures.testing';
import type { FloorTable } from '../../../local/queries';
import { lineOf, openOrderOf, T0_MS, MINUTE, ANA_ID } from './orders.testing';
import { OpenTables } from './OpenTables';

/** TM-1890: a row is one button, so one tap opens the table; it says table, waiter, time, total. */
const AREA: Area = { id: id(11), location_id: LOCATION_ID, name: 'Salón', version: 1 };
const table = (n: number, label: string): Table => ({
  id: id(700 + n),
  area_id: AREA.id,
  label,
  version: 1,
});
const T4 = table(4, '4');
const T1 = table(1, '1');
const rows: FloorTable[] = [
  {
    table: T4,
    orders: [openOrderOf(1, { table: T4, minutes: -35, lines: [lineOf(1, 'Cena', 60000)] })],
  },
  {
    table: T1,
    orders: [openOrderOf(2, { table: T1, minutes: 0, lines: [lineOf(2, 'Té', 4500)] })],
  },
];

const draw = (tables: FloorTable[]) =>
  renderToStaticMarkup(
    <OpenTables
      tables={tables}
      now={T0_MS + 0 * MINUTE}
      who={(staff) => (staff === ANA_ID ? 'Ana' : null)}
      onOpen={() => undefined}
    />,
  );

describe('OpenTables (TM-1890)', () => {
  it('draws one button per table, in the order given, each with table, waiter, time and total', () => {
    const html = draw(rows);
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html.indexOf('Mesa 4')).toBeLessThan(html.indexOf('Mesa 1'));
    expect(html).toContain('Ana');
    expect(html).toContain('35 min');
    expect(html).toContain('$600.00');
  });

  it('says so when no table is open', () => {
    expect(draw([])).toContain('No hay mesas abiertas.');
  });
});
