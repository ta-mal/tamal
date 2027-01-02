import { describe, expect, it } from 'vitest';
import { K } from './kitchenStrings';
import { otherStationWithTickets, stationCounts } from './stationCounts';

/**
 * TM-2148 (proposed, recommended default, waiter loop r129): each station chip on Cocina carries
 * its pending count, and an empty station points at the one that has tickets.
 */

const cocina = { id: 'st-cocina', name: 'Cocina' };
const barra = { id: 'st-barra', name: 'Barra' };
const stations = [cocina, barra];
const ticket = (key: string, stationId: string) => ({ key, stationId });
/** Mesa 1 sent drinks to Barra (two orders) and a dish to Cocina, which was marked Listo. */
const lists: Record<string, ReturnType<typeof ticket>[]> = {
  [cocina.id]: [ticket('o1:e1', cocina.id)],
  [barra.id]: [ticket('o1:e1', barra.id), ticket('o2:e2', barra.id)],
};
const ticketsOf = (id: string) => lists[id] ?? [];

describe('station chip counts (TM-2148)', () => {
  it('counts each station by the list its own screen draws', () => {
    const counts = stationCounts(stations, ticketsOf);
    expect(counts.get(barra.id)).toBe(2);
    expect(counts.get(cocina.id)).toBe(1);
  });

  it('leaves out a ticket whose "Listo" waits out its "Deshacer", at its own station only', () => {
    // One send to two stations gives two tickets with the same key: only Cocina's is held.
    const counts = stationCounts(stations, ticketsOf, [ticket('o1:e1', cocina.id)]);
    expect(counts.get(cocina.id)).toBe(0);
    expect(counts.get(barra.id)).toBe(2);
  });

  it('reads "Barra 2" on a chip with tickets and just the name with none', () => {
    expect(K.stationChip('Barra', 2)).toBe('Barra 2');
    expect(K.stationChip('Cocina', 0)).toBe('Cocina');
  });
});

describe('the empty station points at another (TM-2148)', () => {
  it('names the other station that has tickets, not one whose Listo is waiting', () => {
    const counts = stationCounts(stations, ticketsOf, [ticket('o1:e1', cocina.id)]);
    const other = otherStationWithTickets(stations, counts, cocina.id);
    expect(other).toEqual({ id: barra.id, name: 'Barra', count: 2 });
    expect(K.otherStation(2, 'Barra')).toBe('Hay 2 comandas en Barra.');
    expect(K.otherStation(1, 'Barra')).toBe('Hay 1 comanda en Barra.');
    const held = stationCounts(stations, ticketsOf, [
      ticket('o1:e1', barra.id),
      ticket('o2:e2', barra.id),
    ]);
    expect(otherStationWithTickets(stations, held, cocina.id)).toBeNull();
  });

  it('says nothing when every other station is empty, and never points at itself', () => {
    const counts = stationCounts(stations, (id) => (id === cocina.id ? [ticket('k', id)] : []));
    expect(otherStationWithTickets(stations, counts, cocina.id)).toBeNull();
  });

  it('picks the busiest of several, the first on a tie', () => {
    const horno = { id: 'st-horno', name: 'Horno' };
    const three = [cocina, barra, horno];
    const many = (n: number, id: string) =>
      Array.from({ length: n }, (_, i) => ticket(`${id}${String(i)}`, id));
    const tie = stationCounts(three, (id) => (id === cocina.id ? [] : many(2, id)));
    expect(otherStationWithTickets(three, tie, cocina.id)?.name).toBe('Barra');
    const more = stationCounts(three, (id) =>
      many(id === horno.id ? 4 : id === barra.id ? 2 : 0, id),
    );
    expect(otherStationWithTickets(three, more, cocina.id)?.name).toBe('Horno');
  });
});
