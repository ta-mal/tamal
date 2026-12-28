import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Order } from '@tamal/api-client';
import { GRINGA, id, LOCATION_ID, PASTOR, VOID_MANAGER } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder, sendLines } from '../../../local/orderDocs';
import type { Floor } from '../../../local/queries';
import type { Authority } from '../../../pin/authority';
import { S } from '../../../strings';
import { TransferSheet } from './TransferSheet';

const T = S.pos.transferSheet;
const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const NOW = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: NOW + offset });

const authority = {
  managers: [VOID_MANAGER],
  reopeners: [],
  priceApprovers: [],
  cashApprovers: [],
  waitOf: () => Promise.resolve(0),
  ask: () => Promise.reject(new Error('not used')),
  waitOfAny: () => Promise.resolve(0),
  askAny: () => Promise.reject(new Error('not used')),
} as Authority;

const floor: Floor = { areas: [], elsewhere: [], names: {}, waiters: [] };

/** A takeout check (no table; opened on the join below) with one dish; sent when asked. */
function check(sent: boolean): Order {
  const withDish = addLine(
    openOrder({ location: LOCATION, folio: 'A-0001', table: null }, ana()),
    { item: PASTOR },
    ana(1),
  );
  const lineId = withDish.lines?.[0]?.id ?? '';
  return sent ? sendLines(withDish, [lineId], null, ana(2)) : withDish;
}

/** The same check, reopened after its dishes were sent. */
const reopened = (order: Order): Order => ({ ...order, reopen_count: 1 });

const html = (order: Order, canVoid: boolean) =>
  renderToStaticMarkup(
    <TransferSheet
      order={order}
      floor={floor}
      authority={authority}
      canVoid={canVoid}
      canDiscount
      initialMode="merge"
      onMove={() => Promise.resolve()}
      onWaiter={() => Promise.resolve()}
      onMerge={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('the join sheet says why a manager PIN is asked (#1096, #1101)', () => {
  it('tells a manager joining a reopened check with sent dishes to type his own PIN', () => {
    const markup = html(reopened(check(true)), true);
    expect(markup).toContain(T.mergeManagerReopened);
    expect(markup).toContain('Esta cuenta se reabrió y tuvo platillos enviados a cocina');
    expect(markup).not.toContain(T.mergeManager);
  });

  it('keeps the waiter text when the person cannot void', () => {
    const markup = html(check(true), false);
    expect(markup).toContain(T.mergeManager);
    expect(markup).not.toContain(T.mergeManagerReopened);
  });

  it('asks a manager nothing for a reopened check nothing was sent from', () => {
    const markup = html(reopened(addLine(check(false), { item: GRINGA }, ana(3))), true);
    expect(markup).not.toContain(T.mergeManagerReopened);
    expect(markup).not.toContain(T.mergeManager);
  });
});

describe('the join with one other open account (#1432)', () => {
  const other = addLine(
    openOrder({ location: LOCATION, folio: 'A-0002', table: null }, ana(10)),
    { item: GRINGA },
    ana(11),
  );
  const markupWith = (others: Order[]) =>
    renderToStaticMarkup(
      <TransferSheet
        order={check(false)}
        floor={{ ...floor, elsewhere: others }}
        authority={authority}
        canVoid
        canDiscount
        initialMode="merge"
        onMove={() => Promise.resolve()}
        onWaiter={() => Promise.resolve()}
        onMerge={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );

  it('has it chosen already, so the next tap is the join', () => {
    const markup = markupWith([other]);
    expect(markup).toContain('Unir con ');
    expect(markup).toContain('data-order-id');
  });

  it('chooses nothing when there are two to pick from', () => {
    const second = { ...other, id: id(777), folio: 'A-0003' };
    const markup = markupWith([other, second]);
    expect(markup).not.toContain('Unir con ');
  });
});

describe('a bar tab moves to a free table (#1693)', () => {
  const withTables: Floor = {
    ...floor,
    areas: [
      {
        area: { id: id(400), name: 'Salón' } as Floor['areas'][number]['area'],
        tables: [{ table: { id: id(405), area_id: id(400), label: '5', version: 1 }, orders: [] }],
      },
    ],
  };

  it('opens on "Cambiar de mesa" with the free tables, no PIN, even with sent dishes', () => {
    const markup = renderToStaticMarkup(
      <TransferSheet
        order={check(true)}
        floor={withTables}
        authority={authority}
        canVoid={false}
        canDiscount
        onMove={() => Promise.resolve()}
        onWaiter={() => Promise.resolve()}
        onMerge={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );
    expect(markup).toContain('data-mode="move"');
    expect(markup).toContain(`data-table-id="${id(405)}"`);
    expect(markup).toContain(T.moveHint);
    expect(markup).not.toContain(T.mergeManager);
  });

  it('never offers a held or out-of-service table (#1923): it is not free to seat', () => {
    const at = '2026-12-13T17:00:00Z';
    const marked: Floor = {
      ...floor,
      areas: [
        {
          area: { id: id(400), name: 'Salón' } as Floor['areas'][number]['area'],
          tables: [
            { table: { id: id(405), area_id: id(400), label: '5', version: 1 }, orders: [] },
            {
              table: {
                id: id(406),
                area_id: id(400),
                label: '6',
                version: 1,
                hold: { held: true, held_for: '21:00', name: 'García', changed_at: at, by: id(1) },
              },
              orders: [],
            },
            {
              table: {
                id: id(407),
                area_id: id(400),
                label: '7',
                version: 1,
                service: { out_of_service: true, changed_at: at, by: id(1) },
              },
              orders: [],
            },
          ],
        },
      ],
    };
    const markup = renderToStaticMarkup(
      <TransferSheet
        order={check(false)}
        floor={marked}
        authority={authority}
        canVoid={false}
        canDiscount
        onMove={() => Promise.resolve()}
        onWaiter={() => Promise.resolve()}
        onMerge={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );
    expect(markup).toContain(`data-table-id="${id(405)}"`);
    expect(markup).not.toContain(`data-table-id="${id(406)}"`);
    expect(markup).not.toContain(`data-table-id="${id(407)}"`);
  });
});

describe('"Cambiar mesero": the tap on a name hands it over (#1718, design 5.7)', () => {
  it('shows the names and no confirm button after them', () => {
    const order = check(false);
    const staffed: Floor = {
      ...floor,
      names: { [order.assigned_to]: 'Ana', [id(316)]: 'Beto' },
      waiters: [
        { id: order.assigned_to, name: 'Ana' },
        { id: id(316), name: 'Beto' },
      ],
    };
    const markup = renderToStaticMarkup(
      <TransferSheet
        order={order}
        floor={staffed}
        authority={authority}
        canVoid={false}
        canDiscount
        initialMode="waiter"
        onMove={() => Promise.resolve()}
        onWaiter={() => Promise.resolve()}
        onMerge={() => Promise.resolve()}
        onClose={() => undefined}
      />,
    );
    expect(markup).toContain(`data-staff-id="${id(316)}"`);
    // the sheet's close, the three modes and Beto's name: nothing to confirm after the name
    expect(markup.match(/<button/g)?.length).toBe(5);
    expect(markup).not.toContain('btn-primary');
  });
});
