import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, item, LOCATION_ID } from '../../../local/fixtures.testing';
import { addLine, openOrder } from '../../../local/orderDocs';
import { splitByItem } from '../../../local/splitDocs';
import { SplitSheet } from './SplitSheet';

/** #1618 (proposed, recommended default): "Compartir" on a dish row of "Por platillo". */
const actor = (offset = 0) => ({
  by: id(300),
  deviceId: id(900),
  now: Date.parse('2026-12-26T18:00:00Z') + offset,
});
const empty = openOrder(
  {
    location: { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' },
    folio: 'A-0016',
    table: { id: id(416), label: '6' },
  },
  actor(),
);
const table = addLine(
  addLine(
    addLine(empty, { item: item(221, 'Sopa', 9000) }, actor(1)),
    { item: item(222, 'Taco', 2500) },
    actor(2),
  ),
  { item: item(223, 'Guacamole', 9001) },
  actor(3),
);
const [sopa, taco, guac] = table.lines ?? [];

const html = (order: typeof empty) =>
  renderToStaticMarkup(
    <SplitSheet
      order={order}
      onEqual={() => Promise.resolve()}
      onByItem={() => Promise.resolve()}
      onBySeat={() => Promise.resolve()}
      onSingle={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('a shared dish in the split sheet (#1618)', () => {
  const placed = new Map([
    [sopa?.id ?? '', 1],
    [taco?.id ?? '', 2],
    [guac?.id ?? '', 1],
  ]);

  it('offers "Compartir" on every dish row of "Por platillo"', () => {
    const split = splitByItem(table, 2, placed, actor(10));
    const markup = html(split);
    expect(markup).toContain('aria-label="Compartir Guacamole"');
    expect(markup).toContain('aria-label="Compartir Taco"');
    expect(markup).toMatch(/<button[^>]*aria-pressed="false"[^>]*aria-label="Compartir Guacamole"/);
  });

  it('opens a saved share with "Compartir" and both checks lit, each paying half', () => {
    const shared = splitByItem(table, 2, placed, actor(10), new Map([[guac?.id ?? '', [1, 2]]]));
    const markup = html(shared);
    expect(markup).toMatch(/<button[^>]*aria-pressed="true"[^>]*aria-label="Compartir Guacamole"/);
    expect(markup).toContain('aria-label="Cuentas que comparten Guacamole"');
    expect(markup).toContain('½ en cada cuenta');
    const group =
      /aria-label="Cuentas que comparten Guacamole"(.*?)<\/div>/.exec(markup)?.[1] ?? '';
    expect(group.match(/aria-pressed="true"/g)).toHaveLength(2);
    // Sopa $90.00 + half of $90.01 is $135.01; Taco $25.00 + $45.00 is $70.00.
    expect(markup).toContain('$135.01');
    expect(markup).toContain('$70.00');
  });
});
