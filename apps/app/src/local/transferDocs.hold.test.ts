import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { holdLines, onHold } from './lineHold';
import { type Actor, addLine, openOrder } from './orderDocs';
import { mergeOrders } from './transferDocs';

/**
 * #1714 (proposed, recommended default "en-espera"): a dish held back from Enviar joins the bill
 * that stays still held, with the clock of its hold, so another tablet's later "let it go" wins
 * and an older one does not.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const by = (offset: number): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

function table(n: number, item: typeof PASTOR) {
  const order = openOrder(
    { location: LOCATION, folio: `A-000${String(n)}`, table: { id: id(400 + n), label: `${n}` } },
    by(0),
  );
  return addLine(order, { item, qty: 2 }, by(10));
}

describe('a held dish in a join (#1714)', () => {
  it('its copy is still on hold, with the clock of the hold', () => {
    const source = table(1, PASTOR);
    const main = source.lines?.[0];
    if (main === undefined) throw new Error('no line');
    const held = holdLines(source, [main.id], true, by(1000));
    const { target } = mergeOrders(held, table(2, GRINGA), by(60_000));
    const copy = (target.lines ?? []).find((line) => line.menu_item_id === PASTOR.id);
    expect(copy !== undefined && onHold(copy)).toBe(true);
    expect(copy?.changed_at?.hold).toBe('2026-12-13T18:00:01.000Z');
  });
});
