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

describe('station chip counts (TM-2148)', () => {
  it('counts each station by the same list its own screen draws', () => {
    const counts = stationCounts(stations, (id) => (id === barra.id ? 2 : 0));
    expect(counts.get(barra.id)).toBe(2);
    expect(counts.get(cocina.id)).toBe(0);
  });

  it('reads "Barra 2" on a chip with tickets and just the name with none', () => {
    expect(K.stationChip('Barra', 2)).toBe('Barra 2');
    expect(K.stationChip('Cocina', 0)).toBe('Cocina');
  });
});

describe('the empty station points at another (TM-2148)', () => {
  it('names the other station that has tickets', () => {
    const counts = stationCounts(stations, (id) => (id === barra.id ? 2 : 0));
    const other = otherStationWithTickets(stations, counts, cocina.id);
    expect(other).toEqual({ id: barra.id, name: 'Barra', count: 2 });
    expect(K.otherStation(2, 'Barra')).toBe('Hay 2 comandas en Barra.');
    expect(K.otherStation(1, 'Barra')).toBe('Hay 1 comanda en Barra.');
  });

  it('says nothing when every other station is empty, and never points at itself', () => {
    const counts = stationCounts(stations, (id) => (id === cocina.id ? 3 : 0));
    expect(otherStationWithTickets(stations, counts, cocina.id)).toBeNull();
  });

  it('picks the busiest of several, the first on a tie', () => {
    const horno = { id: 'st-horno', name: 'Horno' };
    const three = [cocina, barra, horno];
    const counts = stationCounts(three, (id) => (id === cocina.id ? 0 : 2));
    expect(otherStationWithTickets(three, counts, cocina.id)?.name).toBe('Barra');
    const more = stationCounts(three, (id) => (id === horno.id ? 4 : id === barra.id ? 2 : 0));
    expect(otherStationWithTickets(three, more, cocina.id)?.name).toBe('Horno');
  });
});
