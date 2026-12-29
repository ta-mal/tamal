import type { Area, Table } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from '../../../local/fixtures.testing';
import type { FloorArea } from '../../../local/queries';
import { openTablesOldestFirst } from './floor';
import { openOrderOf } from './orders.testing';

const AREA: Area = { id: id(11), location_id: LOCATION_ID, name: 'Salón', version: 1 };
const table = (n: number, label: string): Table => ({
  id: id(600 + n),
  area_id: AREA.id,
  label,
  version: 1,
});

/** `minutes` is how long each order has been open (`openOrderOf` counts forward from a start). */
function areaOf(spec: { n: number; label: string; minutes: number[] }[]): FloorArea[] {
  return [
    {
      area: AREA,
      tables: spec.map(({ n, label, minutes }) => {
        const t = table(n, label);
        return {
          table: t,
          orders: minutes.map((m, i) => openOrderOf(n * 10 + i, { table: t, minutes: -m })),
        };
      }),
    },
  ];
}

const labels = (areas: FloorArea[]) => openTablesOldestFirst(areas).map((each) => each.table.label);

describe('openTablesOldestFirst (TM-1890)', () => {
  it('lists the open tables, the one open the longest first, and leaves out the free ones', () => {
    const areas = areaOf([
      { n: 1, label: '1', minutes: [30] },
      { n: 2, label: '2', minutes: [] },
      { n: 3, label: '3', minutes: [5] },
      { n: 4, label: '4', minutes: [0] },
    ]);
    expect(labels(areas)).toEqual(['1', '3', '4']);
  });

  it("a table's clock is its oldest order", () => {
    const areas = areaOf([
      { n: 1, label: '1', minutes: [20] },
      { n: 2, label: '2', minutes: [40, 2] },
    ]);
    expect(labels(areas)).toEqual(['2', '1']);
  });

  it('equal times keep the table order ("2" before "10"), whatever order they arrive in', () => {
    const spec = [
      { n: 1, label: '10', minutes: [10] },
      { n: 2, label: '2', minutes: [10] },
      { n: 3, label: '1', minutes: [10] },
    ];
    expect(labels(areaOf(spec))).toEqual(['1', '2', '10']);
    expect(labels(areaOf([...spec].reverse()))).toEqual(['1', '2', '10']);
  });

  it('spans every area, and does not change its input', () => {
    const [salon] = areaOf([{ n: 1, label: '1', minutes: [9] }]);
    const [terraza] = areaOf([{ n: 2, label: 'T1', minutes: [3] }]);
    if (salon === undefined || terraza === undefined) throw new Error('no areas');
    const areas = [salon, terraza];
    expect(labels(areas)).toEqual(['1', 'T1']);
    expect(areas[0]?.tables.map((each) => each.table.label)).toEqual(['1']);
  });
});
