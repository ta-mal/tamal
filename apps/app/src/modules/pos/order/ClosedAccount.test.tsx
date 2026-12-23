import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { ClosedAccount } from './ClosedAccount';

// #1391: an old closed line with no `sold_by_weight` is told apart from a count by the menu.
const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-19T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

function oldKilos(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(403), label: '3' } },
    ana(),
  );
  const two = addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: PASTOR }, ana(2));
  return computeOrder({
    ...two,
    status: 'closed',
    // An old line says nothing about weight (no `sold_by_weight`).
    lines: (two.lines ?? []).map((line) => ({ ...line, sold_by_weight: null })),
  });
}

const rows = (weightItems?: ReadonlySet<string>) =>
  (
    renderToStaticMarkup(
      <ClosedAccount
        order={oldKilos()}
        names={{}}
        weightItems={weightItems}
        onReopen={() => undefined}
      />,
    ).match(/<li>/g) ?? []
  ).length;

describe('the closed account on screen (#1391)', () => {
  it('merges two old lines of one dish when the menu does not say kilos', () => {
    expect(rows()).toBe(1);
  });

  it('keeps them as two rows when the menu says the dish is sold by weight', () => {
    expect(rows(new Set([PASTOR.id]))).toBe(2);
  });
});
