import type { Order, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { inRoundOrder, latestRound, repeatNotice, roundsOf } from './rounds';
import { ticketRows, type TicketRow } from './lines';

const row = (
  id: string,
  sentAt: string | null,
  roundId: string | null = null,
  voided = false,
): TicketRow => ({
  key: id,
  weight: false,
  line: {
    id,
    sent_at: sentAt,
    round_id: roundId,
    qty: '1',
    created_at: '2026-12-20T17:59:00Z',
    replaces_line_id: null,
    superseded_by: null,
    void: voided ? { at: '2026-12-20T18:05:00Z' } : null,
  } as unknown as OrderLine,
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

  it('tells rounds apart by their round id even when they went out in the same minute (#1261)', () => {
    // Food, then drinks seconds later, then a second tablet's drink: three taps.
    const rows = [
      row('food1', '2026-12-20T18:00:00Z', 'r1'),
      row('food2', '2026-12-20T18:00:01Z', 'r1'),
      row('drink1', '2026-12-20T18:00:20Z', 'r2'),
      row('drink2', '2026-12-20T18:00:21Z', 'r2'),
      row('drink3', '2026-12-20T18:00:22Z', 'r2'),
      row('beer', '2026-12-20T18:00:40Z', 'r3'),
    ];
    const rounds = roundsOf(rows);
    expect([...rounds.keys()]).toEqual(['food1', 'drink1', 'beer']);
    expect(rounds.get('food1')?.lineIds).toEqual(['food1', 'food2']);
    expect(latestRound(rounds)?.lineIds).toEqual(['beer']);
    expect(rounds.get('drink1')?.lineIds).toEqual(['drink1', 'drink2', 'drink3']);
  });

  it('gathers each round under its own header, the dishes still to send last (#1261)', () => {
    // The soda was added with the food but held back, so it went out with the drinks.
    const rows = [
      row('food', '2026-12-20T18:00:00Z', 'r1'),
      row('soda', '2026-12-20T18:00:20Z', 'r2'),
      row('draft', null),
      row('beer', '2026-12-20T18:00:21Z', 'r2'),
      row('food2', '2026-12-20T18:00:01Z', 'r1'),
    ];
    const rounds = roundsOf(rows);
    const shown = inRoundOrder(rows, rounds).map((each) => each.key);
    expect(shown).toEqual(['food', 'food2', 'soda', 'beer', 'draft']);
    // A header stands above the first row of its round, and its lines are the ones that follow.
    expect([...rounds.keys()]).toEqual(['food', 'soda']);
    expect(rounds.get('soda')?.lineIds).toEqual(['soda', 'beer']);
  });

  it('keeps one round together when its stations were stamped far apart', () => {
    const rows = [
      row('kitchen', '2026-12-20T18:00:00Z', 'r1'),
      // The bar printer took a minute: a time gap would have cut the round in two.
      row('bar', '2026-12-20T18:01:00Z', 'r1'),
    ];
    expect(roundsOf(rows).get('kitchen')?.lineIds).toEqual(['kitchen', 'bar']);
  });

  it('the latest round is the one with the latest send, not the last row on the ticket', () => {
    const rows = [
      row('old', '2026-12-20T18:00:00Z', 'r1'),
      row('new', '2026-12-20T18:00:30Z', 'r2'),
      // Created before "new" but held back, then sent with the next tap.
      row('held', '2026-12-20T18:00:50Z', 'r3'),
    ];
    const rounds = roundsOf(rows);
    expect(latestRound(rounds)?.lineIds).toEqual(['held']);
  });

  it('a voided line is not in its round: the round of voided lines is not offered', () => {
    const lines = [
      row('a', '2026-12-20T18:00:00Z', 'r1').line,
      row('b', '2026-12-20T18:00:30Z', 'r2', true).line,
      row('c', '2026-12-20T18:00:31Z', 'r2').line,
    ];
    const rounds = roundsOf(ticketRows({ lines } as unknown as Order));
    expect(latestRound(rounds)?.lineIds).toEqual(['c']);
    const only = roundsOf(ticketRows({ lines: lines.slice(0, 2) } as unknown as Order));
    expect(latestRound(only)?.lineIds).toEqual(['a']);
  });

  it('a line without a round id (older device) never joins a round with one', () => {
    const rows = [
      row('old1', '2026-12-20T18:00:00Z'),
      row('old2', '2026-12-20T18:00:05Z'),
      row('new1', '2026-12-20T18:00:06Z', 'r1'),
    ];
    const rounds = roundsOf(rows);
    expect(rounds.get('old1')?.lineIds).toEqual(['old1', 'old2']);
    expect(rounds.get('new1')?.lineIds).toEqual(['new1']);
  });

  it('two tablets sending in the same second are two rounds, and either can be the latest', () => {
    const rows = [row('a', '2026-12-20T18:00:00Z', 'ra'), row('b', '2026-12-20T18:00:00Z', 'rb')];
    const rounds = roundsOf(rows);
    expect(rounds.size).toBe(2);
    // The same answer whatever the order the rows came in.
    const again = latestRound(roundsOf([...rows].reverse()));
    expect(latestRound(rounds)?.lineIds).toEqual(again?.lineIds);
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
