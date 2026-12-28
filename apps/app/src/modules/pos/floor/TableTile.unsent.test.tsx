import type { Order } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { TableTile } from './TableTile';

/**
 * #1813 ("espera-por-mesero", approved by ERMO 2026-12-27): a table whose dish nobody sent says
 * "· sin enviar N min" after the total on its line, and turns amber at the kitchen's slow mark.
 */
const TABLE = { id: id(410), area_id: id(11), label: '4', version: 1 };

const tileAt = (order: Order, minutes: number) =>
  renderToStaticMarkup(
    <TableTile
      floorTable={{ table: TABLE, orders: [order] }}
      now={T0_MS + minutes * MINUTE}
      who={() => 'Ana'}
      onOpen={() => undefined}
    />,
  );

describe('the tile of a table with a dish nobody sent (#1813)', () => {
  const unsent = openOrderOf(1, { table: TABLE, lines: [lineOf(1, 'Pozole', 5000)] });

  it('says how long it has waited and is amber past the slow mark', () => {
    const markup = tileAt(unsent, 28);
    expect(markup).toContain('data-testid="tile-unsent-wait"');
    expect(markup).toContain('· sin enviar 28 min');
    expect(markup).toContain('· 28 min');
    expect(markup).toContain('pos-table-time is-slow');
  });

  it('puts the total first and the wait after it, on the same line', () => {
    const markup = tileAt(unsent, 28);
    expect(markup).toContain('pos-table-foot has-unsent');
    expect(markup.indexOf('pos-table-amount')).toBeLessThan(markup.indexOf('tile-unsent-wait'));
  });

  it('is calm before the slow mark', () => {
    const markup = tileAt(unsent, 4);
    expect(markup).toContain('· sin enviar 4 min');
    expect(markup).not.toContain('is-slow');
  });

  it('shows the plain time open when every dish was sent', () => {
    const sent = openOrderOf(1, {
      table: TABLE,
      lines: [lineOf(1, 'Pozole', 5000, { sent_at: new Date(T0_MS).toISOString() })],
    });
    expect(tileAt(sent, 28)).not.toContain('tile-unsent-wait');
  });
});
