import type { OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { repeatNotice, roundsOf } from './rounds';
import type { TicketRow } from './lines';

const row = (id: string, sentAt: string | null): TicketRow => ({
  key: id,
  weight: false,
  line: { id, sent_at: sentAt } as OrderLine,
});

describe('roundsOf', () => {
  it('groups lines sent a few seconds apart and splits a later send', () => {
    const rows = [
      row('a', '2026-12-20T18:00:00Z'),
      // A bar printer that took 14 s to answer: still the same Enviar.
      row('b', '2026-12-20T18:00:14Z'),
      row('c', '2026-12-20T18:10:00Z'),
      row('d', null),
    ];
    const rounds = roundsOf(rows);
    expect([...rounds.keys()]).toEqual(['a', 'c']);
    expect(rounds.get('a')?.lineIds).toEqual(['a', 'b']);
    expect(rounds.get('c')?.lineIds).toEqual(['c']);
  });
});

describe('repeatNotice', () => {
  it('names what came back and what ran out', () => {
    expect(repeatNotice({ pieces: 3, skipped: [{ name: 'Guacamole', why: 'sold_out' }] })).toBe(
      'Se repitieron 3. Guacamole está agotado.',
    );
    expect(repeatNotice({ pieces: 1, skipped: [] })).toBe('Se repitió 1.');
    expect(
      repeatNotice({
        pieces: 0,
        skipped: [
          { name: 'A', why: 'sold_out' },
          { name: 'B', why: 'sold_out' },
        ],
      }),
    ).toBe('No se repitió nada. A y B están agotados.');
  });
});
