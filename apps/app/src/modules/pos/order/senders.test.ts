import type { OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { TicketRow } from './lines';
import { firstNameOf, roundWho } from './senders';

const row = (id: string, by: string): TicketRow => ({
  key: id,
  weight: false,
  line: { id, created_by: by, sent_at: '2026-12-20T18:00:00Z' } as unknown as OrderLine,
});

const names = { ana: 'Ana García', beto: 'Beto Ruiz', ana2: 'Ana López' };

describe('firstNameOf', () => {
  it('keeps the first name only', () => {
    expect(firstNameOf('Ana García')).toBe('Ana');
    expect(firstNameOf('  Beto ')).toBe('Beto');
  });
});

describe('roundWho (TM-1935)', () => {
  it('names the one person who rang a round, and labels no line', () => {
    const rows = [row('l1', 'ana'), row('l2', 'ana')];
    const who = roundWho(rows, ['l1', 'l2'], names);
    expect(who.header).toBe('Ana');
    expect(who.byLine.size).toBe(0);
  });

  it('names both people of a round and says which line is whose', () => {
    const rows = [row('flan', 'ana'), row('cerveza', 'beto')];
    const who = roundWho(rows, ['flan', 'cerveza'], names);
    expect(who.header).toBe('Ana y Beto');
    expect(who.byLine.get('flan')).toBe('Ana');
    expect(who.byLine.get('cerveza')).toBe('Beto');
  });

  it('only counts the lines of its own round', () => {
    const rows = [row('l1', 'ana'), row('l2', 'beto')];
    expect(roundWho(rows, ['l1'], names).header).toBe('Ana');
  });

  it('uses full names when two people share a first name', () => {
    const rows = [row('l1', 'ana'), row('l2', 'ana2')];
    expect(roundWho(rows, ['l1', 'l2'], names).header).toBe('Ana García y Ana López');
  });

  it('leaves out someone the staff list does not name, and says nothing if nobody is', () => {
    const rows = [row('l1', 'ghost'), row('l2', 'beto')];
    const who = roundWho(rows, ['l1', 'l2'], names);
    expect(who.header).toBe('Beto');
    expect(who.byLine.has('l1')).toBe(false);
    expect(roundWho([row('l1', 'ghost')], ['l1'], names).header).toBeNull();
  });
});
