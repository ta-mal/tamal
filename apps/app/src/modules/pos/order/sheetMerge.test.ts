import { centavos, type MenuItem, type ModifierGroup } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder, sendLines } from '../../../local/orderDocs';
import { sheetAddMerges } from './sheetMerge';

/** #2078: a dish rung from its tile with a required choice joins the identical unsent line. */

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-29T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const fresh = () =>
  openOrder({ location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } }, ana());

const TORTILLA: ModifierGroup = {
  id: id(620),
  name: 'Elige tortilla',
  min_select: 1,
  max_select: 1,
  version: 1,
  options: [
    { id: id(621), name: 'Maíz', price_delta: centavos(0) },
    { id: id(622), name: 'Harina', price_delta: centavos(500) },
  ],
};
const TACOS: MenuItem = { ...PASTOR, modifier_group_ids: [TORTILLA.id] };
const MAIZ = { optionId: id(621) };
const HARINA = { optionId: id(622) };

/** What the tile's sheet does for a choice: the same call `OrderScreen` makes. */
function ring(
  order: ReturnType<typeof fresh>,
  tap: number,
  input: { options: { optionId: string }[]; note?: string; seat?: number },
  mode: 'face' | 'extras' | 'note' | undefined = 'face',
) {
  return addLine(
    order,
    { item: TACOS, groups: [TORTILLA], ...input, merge: sheetAddMerges(TACOS, mode) },
    ana(tap),
  );
}
const live = (order: ReturnType<typeof fresh>) =>
  (order.lines ?? []).filter((l) => l.superseded_by == null && l.void == null);

describe('a tile choice joins the identical unsent line', () => {
  it('two Maíz are one line of 2, two Harina another', () => {
    let order = fresh();
    order = ring(order, 1, { options: [MAIZ] });
    order = ring(order, 2, { options: [MAIZ] });
    order = ring(order, 3, { options: [HARINA] });
    order = ring(order, 4, { options: [HARINA] });
    expect(live(order).map((l) => [l.qty, l.modifiers?.[0]?.name])).toEqual([
      ['2', 'Maíz'],
      ['2', 'Harina'],
    ]);
  });

  it('keeps a different option, note or seat as its own line', () => {
    let order = ring(fresh(), 1, { options: [MAIZ] });
    order = ring(order, 2, { options: [HARINA] });
    order = ring(order, 3, { options: [MAIZ], note: 'sin cebolla' });
    order = ring(order, 4, { options: [MAIZ], seat: 2 });
    expect(live(order).map((l) => l.qty)).toEqual(['1', '1', '1', '1']);
  });

  it('never joins a line that was sent', () => {
    let order = ring(fresh(), 1, { options: [MAIZ] });
    order = sendLines(order, [live(order)[0]?.id ?? ''], null, ana(2));
    order = ring(order, 3, { options: [MAIZ] });
    expect(live(order).map((l) => [l.qty, l.sent_at == null])).toEqual([
      ['1', false],
      ['1', true],
    ]);
  });
});

describe('which sheet adds merge', () => {
  it('only the tile\u2019s required choice merges', () => {
    expect(sheetAddMerges(TACOS, 'face')).toBe(true);
    expect(sheetAddMerges(TACOS, 'extras')).toBe(false);
    expect(sheetAddMerges(TACOS, 'note')).toBe(false);
    expect(sheetAddMerges(TACOS, undefined)).toBe(false);
  });

  it('a weight or an open price never merges', () => {
    expect(sheetAddMerges({ ...TACOS, sold_by_weight: true }, 'face')).toBe(false);
    expect(sheetAddMerges({ ...TACOS, open_price: true }, 'face')).toBe(false);
  });
});
