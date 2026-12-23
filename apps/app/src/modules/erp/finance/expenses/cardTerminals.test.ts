import type { CardTerminal } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { byBranch, parseFee, terminalUpdateBody, terminalWhen } from './cardTerminals';

const row = (over: Partial<CardTerminal> = {}): CardTerminal => ({
  id: 't1',
  location_id: 'a',
  name: 'Banorte',
  fee_pct: '3.4' as CardTerminal['fee_pct'],
  starts_on: '2026-03-01',
  ends_on: null,
  version: 2,
  ...over,
});

describe('parseFee', () => {
  it('takes a percentage from 0 to 100 with up to 4 decimals, a comma too', () => {
    expect(parseFee(' 3.4 ')).toBe('3.4');
    expect(parseFee('3,45')).toBe('3.45');
    expect(parseFee('0')).toBe('0');
    expect(parseFee('100')).toBe('100');
  });
  it('refuses the rest', () => {
    for (const bad of ['', '-1', '101', '3.45678', 'tres', '3.4%'])
      expect(parseFee(bad)).toBeNull();
  });
});

describe('terminalUpdateBody', () => {
  const same = { name: 'Banorte', fee: '3.4', from: '2026-03-01', endsOn: '' };
  it('carries the version and only what changed', () => {
    expect(terminalUpdateBody(row(), same)).toEqual({ version: 2 });
    expect(terminalUpdateBody(row(), { ...same, fee: '3.6', endsOn: '2026-03-09' })).toEqual({
      version: 2,
      fee_pct: '3.6',
      ends_on: '2026-03-09',
    });
  });
  it('clears the last day with null', () => {
    expect(terminalUpdateBody(row({ ends_on: '2026-03-09' }), same)).toEqual({
      version: 2,
      ends_on: null,
    });
  });
});

describe('the list', () => {
  it('says since when, and when it stopped or will stop', () => {
    expect(terminalWhen(row(), '2026-03-20')).toEqual(['desde 1 mar 2026']);
    expect(terminalWhen(row({ ends_on: '2026-03-09' }), '2026-03-20')).toEqual([
      'desde 1 mar 2026',
      'Terminó el 9 mar 2026',
    ]);
    expect(terminalWhen(row({ ends_on: '2026-03-20' }), '2026-03-20')).toEqual([
      'desde 1 mar 2026',
      'Termina el 20 mar 2026',
    ]);
  });
  it('goes by branch, the ones in use before the ended ones, then by name', () => {
    const rows = [
      row({ id: '1', location_id: 'b', name: 'Clip' }),
      row({ id: '2', name: 'Santander', ends_on: '2026-03-09' }),
      row({ id: '3', name: 'Banorte' }),
      row({ id: '4', name: 'Azul' }),
    ];
    const places: Record<string, string> = { a: 'Centro', b: 'Norte' };
    expect(byBranch(rows, (id) => places[id] ?? '', '2026-03-20').map((r) => r.id)).toEqual([
      '4',
      '3',
      '2',
      '1',
    ]);
  });
});
