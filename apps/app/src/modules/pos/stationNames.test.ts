import type { Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { joinNames, joinNamesLower, sendTargets, sendToLine } from './stationNames';

const station = (id: string, name: string, kind: string): Station =>
  ({ id, name, kind }) as Station;
const stations = [station('s-bar', 'Barra', 'bar'), station('s-kit', 'Cocina', 'kitchen')];

describe('joinNames', () => {
  it('reads as a sentence', () => {
    expect(joinNames(['Cocina'])).toBe('Cocina');
    expect(joinNames(['Cocina', 'Barra'])).toBe('Cocina y Barra');
    expect(joinNames(['Cocina', 'Barra', 'Postres'])).toBe('Cocina, Barra y Postres');
    expect(joinNamesLower(['Cocina', 'Barra'])).toBe('cocina y barra');
  });
});

describe('sendToLine', () => {
  it('names where it goes, or the station with no printer first', () => {
    expect(sendToLine({ names: ['Barra', 'Cocina'], noPrinter: [] })).toBe('a Barra y Cocina');
    expect(sendToLine({ names: ['Barra', 'Cocina'], noPrinter: ['Barra'] })).toBe(
      'Barra sin impresora',
    );
    expect(sendToLine({ names: ['Barra', 'Cocina'], noPrinter: ['Barra', 'Cocina'] })).toBe(
      'Sin impresora: Barra y Cocina',
    );
  });
});

describe('sendTargets', () => {
  it('lists the stations of the unsent lines in the order the stations are listed', () => {
    const lines = [{ station_id: 's-kit' }, { station_id: 's-bar' }, { station_id: 's-kit' }];
    expect(sendTargets(lines, stations, () => true)).toEqual({
      names: ['Barra', 'Cocina'],
      noPrinter: [],
    });
  });

  it('sends a dish with no station to the first kitchen, and flags a station with no printer', () => {
    const lines = [{ station_id: null }, { station_id: 'gone' }];
    expect(sendTargets(lines, stations, (id) => id === 's-bar')).toEqual({
      names: ['Cocina'],
      noPrinter: ['Cocina'],
    });
  });

  it('is empty with nothing to send', () => {
    expect(sendTargets([], stations, () => false)).toEqual({ names: [], noPrinter: [] });
  });
});
