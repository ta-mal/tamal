import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { TableTile } from './TableTile';

/**
 * Waiter loop r87 (proposed, recommended default "tiempo-abierta", TM-1974): a tile with no
 * kitchen wait (a table with only a drink sent, or one whose food is served) names what its
 * minutes count: "Abierta 13 min", as a food table says "En cocina 13 min", never a bare "13 min".
 */
const TABLE = { id: id(411), area_id: id(11), label: '7', version: 1 };

const tileAt = (minutes: number) =>
  renderToStaticMarkup(
    <TableTile
      floorTable={{
        table: TABLE,
        orders: [
          openOrderOf(1, {
            table: TABLE,
            lines: [lineOf(1, 'Cerveza', 4500, { sent_at: new Date(T0_MS).toISOString() })],
          }),
        ],
      }}
      now={T0_MS + minutes * MINUTE}
      who={() => 'Ana'}
      onOpen={() => undefined}
    />,
  );

describe('the tile of a table with no kitchen wait (TM-1974)', () => {
  it('says the minutes are the time the table has been open', () => {
    expect(tileAt(13)).toContain('Abierta 13 min');
  });

  it('is said aloud the same way', () => {
    expect(tileAt(13)).toContain('Abierta hace 13 minutos');
  });
});
