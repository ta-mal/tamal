import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Order } from '@tamal/api-client';
import { id } from '../../../local/fixtures.testing';
import type { Floor, FloorTable } from '../../../local/queries';
import { S } from '../../../strings';
import { ActionsSheet } from './ActionsSheet';

/**
 * #1718 "pasar-todas" (waiter loop r30): from Mesas, the table's actions offer "Pasar todas sus
 * mesas a…" to a manager or the waiter herself when she has more than one open table; the row
 * names them, and the next tap is the name (3 taps for any number of tables).
 */
const A = S.pos.floor.actions;
const ANA = id(315);
const BETO = id(316);
const MARISOL = id(313);

function table(n: number, holder: string): FloorTable {
  const order = {
    id: id(900 + n),
    folio: `A-000${n}`,
    status: 'open',
    channel: 'dine_in',
    table_id: id(500 + n),
    table_label: String(n),
    opened_at: new Date(Date.UTC(2026, 11, 27, 20, n)).toISOString(),
    assigned_to: holder,
    lines: [],
    payments: [],
    totals: { total: 0, due: 0 },
  } as unknown as Order;
  return {
    table: { id: id(500 + n), area_id: id(400), label: String(n), version: 1 },
    orders: [order],
  };
}

const first = table(1, ANA);
const tables = [first, table(2, ANA), table(3, BETO), table(4, ANA)];
const floor: Floor = {
  areas: [{ area: { id: id(400), name: 'Salón' } as Floor['areas'][number]['area'], tables }],
  elsewhere: [],
  names: { [ANA]: 'Ana', [BETO]: 'Beto', [MARISOL]: 'Marisol' },
  waiters: [
    { id: ANA, name: 'Ana' },
    { id: BETO, name: 'Beto' },
  ],
};

const html = (me: string, may: boolean) =>
  renderToStaticMarkup(
    <ActionsSheet
      floorTable={first}
      floor={floor}
      canSell
      who={(staffId) => floor.names[staffId] ?? null}
      onAct={() => undefined}
      onHandOver={() => Promise.resolve()}
      mayHandAll={() => may}
      me={me}
      onHandOverAll={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('"Pasar todas sus mesas a…" on a table\'s actions (#1718)', () => {
  it('is offered to a manager, naming every open table of the waiter', () => {
    const markup = html(MARISOL, true);
    expect(markup).toContain('data-action="waiter-all"');
    expect(markup).toContain(A.handAll);
    expect(markup).toContain(A.handAllWhich('Ana', 'Mesa 1, Mesa 2 y Mesa 4'));
  });

  it('says "mis mesas" to the waiter herself', () => {
    expect(html(ANA, true)).toContain(A.handAllMine);
  });

  it('is not offered to someone the rule leaves out', () => {
    expect(html(BETO, false)).not.toContain('data-action="waiter-all"');
  });

  it('lists the tables in words', () => {
    expect(A.tableList(['Mesa 1'])).toBe('Mesa 1');
    expect(A.tableList(['Mesa 1', 'Mesa 2'])).toBe('Mesa 1 y Mesa 2');
    expect(A.tableList(['M1', 'M2', 'M3', 'M4', 'M5', 'M6'])).toBe('M1, M2, M3 y 3 más');
  });
});
