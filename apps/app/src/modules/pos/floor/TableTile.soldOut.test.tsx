import type { Order, OrderEvent } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { OrderCard } from './OrderCard';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { TableTile } from './TableTile';

/**
 * #1903 (proposed, recommended default "avisar-meseros", waiter loop r68): the tile of a table
 * with a sent dish that ran out before the kitchen finished it says so in red, "Agotado: Pozole",
 * with no tap: the waiter sees which table to go to from Mesas.
 */
const TABLE = { id: id(410), area_id: id(11), label: '3', version: 1 };
const POZOLE = id(601);
const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const COOK = id(310);

const sentPozole = lineOf(1, 'Pozole', 9000, { menu_item_id: POZOLE, sent_at: at(5) });

const tile = (order: Order, soldOut?: ReadonlySet<string>) =>
  renderToStaticMarkup(
    <TableTile
      floorTable={{ table: TABLE, orders: [order] }}
      now={T0_MS + 20 * MINUTE}
      who={() => 'Ana'}
      onOpen={() => undefined}
      kitchen={new Map([[COOK, true]])}
      soldOut={soldOut}
    />,
  );

describe('the tile of a table whose sent dish ran out (#1903)', () => {
  const order = openOrderOf(1, { table: TABLE, lines: [sentPozole] });

  it('says "Agotado: Pozole" in red while the dish is agotado and not done', () => {
    const markup = tile(order, new Set([POZOLE]));
    expect(markup).toContain('data-testid="tile-sold-out"');
    expect(markup).toContain('Agotado: Pozole');
  });

  it('says nothing once the dish is for sale again, or with no sold-out list', () => {
    expect(tile(order, new Set())).not.toContain('tile-sold-out');
    expect(tile(order)).not.toContain('tile-sold-out');
  });

  it('says nothing for a dish the cook already marked done', () => {
    const done = {
      id: id(8801),
      kind: 'kitchen_ready',
      at: at(9),
      by: COOK,
      data: { station_id: id(700), line_ids: [sentPozole.id] },
    } as unknown as OrderEvent;
    expect(tile({ ...order, events: [done] }, new Set([POZOLE]))).not.toContain('tile-sold-out');
  });

  it('names the first dish and counts the others', () => {
    const gringa = lineOf(2, 'Gringa', 6500, { menu_item_id: id(602), sent_at: at(6) });
    const two = openOrderOf(1, { table: TABLE, lines: [sentPozole, gringa] });
    expect(tile(two, new Set([POZOLE, id(602)]))).toContain('Agotado: Pozole y 1 más');
  });
});

// #1903 round 1: a take-out has no tile; its card on Mesas says it the same way, so Cocina's
// "Las tablets ya muestran…" is true for it too.
describe('the card of a take-out whose sent dish ran out (#1903)', () => {
  const takeout = openOrderOf(2, { channel: 'takeout', lines: [sentPozole] });
  const card = (outDishes?: readonly string[]) =>
    renderToStaticMarkup(
      <OrderCard
        order={takeout}
        now={T0_MS + 20 * MINUTE}
        who={() => 'Ana'}
        onOpen={() => undefined}
        outDishes={outDishes}
      />,
    );

  it('says "Agotado: Pozole" in red', () => {
    const markup = card(['Pozole']);
    expect(markup).toContain('data-testid="card-sold-out"');
    expect(markup).toContain('Agotado: Pozole');
  });

  it('says nothing with no dish out', () => {
    expect(card([])).not.toContain('card-sold-out');
    expect(card()).not.toContain('card-sold-out');
  });
});
