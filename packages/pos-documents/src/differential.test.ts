import { centavos, type Order, type Shift } from '@tamal/api-client';
import { totalsMatch } from '@tamal/money';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDate } from './businessDate';
import { canonicalOrder, mergeOrder, mergeShift } from './merge';
import { closeShift, openShift } from './shifts';
import { canAskPython, type Reference, startReference } from './testing/reference';
import { aMove, device, LOCATION, type Move, open, play } from './testing/sim';

/**
 * The device's rules against the server's (`tamal_pos_core`, in Python), on random orders.
 *
 * Pretend devices play random moves through the functions of this package (`testing/sim.ts`),
 * and the real merge engine is asked what it makes of the result:
 * - what one device writes is stored by the server exactly as the device has it, with no
 *   `totals_mismatch`: the screen shows the server's centavos before the server computes them;
 * - two devices that change the same order end the same on the server whichever pushes first;
 * - a device that pulls the server's version while its own changes are still pending, and
 *   merges the two here (`mergeOrder`), already holds what the server will hold;
 * - versions that break the contract (a rewritten line, clocks set by hand, ties) merge to the
 *   same document here and there.
 *
 * The runs are random but always the same ones (a fixed seed). To look further:
 *
 *   TAMAL_MERGE_SEED=7 TAMAL_MERGE_RUNS=20000 pnpm --filter @tamal/pos-documents test
 */
const SEED = Number(process.env.TAMAL_MERGE_SEED ?? 142);
const RUNS = Number(process.env.TAMAL_MERGE_RUNS ?? 1500);
if (!Number.isSafeInteger(SEED) || !Number.isSafeInteger(RUNS) || RUNS < 1) {
  throw new Error('TAMAL_MERGE_SEED and TAMAL_MERGE_RUNS must be whole numbers.');
}
const runs = (divisor = 1): fc.Parameters<unknown> => ({
  seed: SEED,
  numRuns: Math.ceil(RUNS / divisor),
});

const someMoves = (max: number): fc.Arbitrary<Move[]> => fc.array(aMove, { maxLength: max });
const PROOFS = [`${'A'.repeat(43)}=`, `${'B'.repeat(43)}=`] as const;

/** A document without what only the server writes. */
function facts<T extends { flags?: unknown }>(document: T): Omit<T, 'flags'> {
  const rest = { ...document };
  delete rest.flags;
  return rest;
}

describe.skipIf(!canAskPython)('against the merge engine in Python', () => {
  let python: Reference;

  beforeAll(() => {
    python = startReference();
  });
  afterAll(() => {
    python.stop();
  });

  /** The order as the API would write it back: its text forms, its defaults. */
  async function asTheServerWrites(order: Order): Promise<Order> {
    const answer = await python.ask('order', { order });
    if (!answer.ok) throw new Error(`The server refuses the order: ${answer.error}`);
    return answer.order;
  }

  /** What the server holds after `pushed` arrives. */
  async function push(stored: Order | null, pushed: Order): Promise<Order> {
    const answer = await python.ask('merge', { stored, pushed });
    if (!answer.ok) throw new Error(`The server refuses the push: ${answer.error}`);
    expect(answer.outcome).not.toBe('rejected');
    expect(answer.flags).not.toContain('totals_mismatch');
    if (answer.order === null) throw new Error('The server stored nothing.');
    return answer.order;
  }

  it('starts, and stores a new order as the device wrote it', async () => {
    const order = open(device(0));
    const stored = await push(null, order);
    expect(facts(stored)).toEqual(facts(await asTheServerWrites(order)));
  }, 120_000);

  it(`stores what one device wrote as it is, with no totals_mismatch (${RUNS} orders)`, async () => {
    await fc.assert(
      fc.asyncProperty(someMoves(25), async (moves) => {
        const order = play(open(device(0)), moves, device(0));
        expect(totalsMatch(order)).toBe(true);
        const stored = await push(null, order);
        // Already in the merged form: the server's own pass over it changes nothing.
        expect(facts(stored)).toEqual(facts(await asTheServerWrites(order)));
      }),
      runs(),
    );
  }, 300_000);

  it('merges a pulled order into pending changes to what the server ends with', async () => {
    // What the random runs reached, so this test cannot pass by never meeting a conflict.
    const reached = {
      tie: 0,
      sameFact: 0,
      sameLine: 0,
      outOfSplit: 0,
      twoStatuses: 0,
      // what contract v0.3 added: both devices sold a dish with a short name, both wrote what
      // happened to a ticket, and a discount left a gross above the total
      shortNames: 0,
      ticketEvents: 0,
      grossAboveTotal: 0,
      // what contract v0.4 added: both devices replaced the same line, and a line that is
      // superseded in the merged order
      sameLineReplaced: 0,
      superseded: 0,
    };
    const tickets = new Set(['print_failed', 'print_rerouted', 'reprinted']);
    const clocks = [
      'table',
      'guests',
      'assigned_to',
      'note',
      'channel',
      'discount',
      'split',
    ] as const;
    const note = (base: Order, a: Order, b: Order, merged: Order): void => {
      const changed = (side: Order) =>
        clocks.filter((name) => side.changed_at?.[name] !== base.changed_at?.[name]);
      const both = changed(a).filter((name) => changed(b).includes(name));
      if (both.length > 0) reached.sameFact += 1;
      if (both.some((name) => a.changed_at?.[name] === b.changed_at?.[name])) reached.tie += 1;
      const voided = (side: Order) =>
        (side.lines ?? []).filter((line) => line.void != null).map((line) => line.id);
      const known = new Set((base.lines ?? []).filter((l) => l.void == null).map((l) => l.id));
      if (voided(a).some((id) => known.has(id) && voided(b).includes(id))) reached.sameLine += 1;
      if (merged.checks.some((check) => check.in_split === false)) reached.outOfSplit += 1;
      if (a.status !== b.status) reached.twoStatuses += 1;
      const had = new Set((base.lines ?? []).map((line) => line.id));
      const named = (side: Order) =>
        (side.lines ?? []).some((line) => !had.has(line.id) && line.short_name != null);
      if (named(a) && named(b)) reached.shortNames += 1;
      const wrote = (side: Order) => (side.events ?? []).some((event) => tickets.has(event.kind));
      if (wrote(a) && wrote(b)) reached.ticketEvents += 1;
      if (merged.totals.gross > merged.totals.total) reached.grossAboveTotal += 1;
      const replaced = (side: Order) =>
        new Set(
          (side.lines ?? [])
            .filter((line) => !had.has(line.id) && line.replaces_line_id != null)
            .map((line) => line.replaces_line_id),
        );
      if ([...replaced(a)].some((lineId) => replaced(b).has(lineId))) reached.sameLineReplaced += 1;
      if ((merged.lines ?? []).some((line) => line.superseded_by != null)) reached.superseded += 1;
      // a superseded line counts for nothing, and the line it points at is in the order
      for (const line of merged.lines ?? []) {
        if (line.superseded_by == null) continue;
        expect(line.amounts.net).toBe(0);
        expect((merged.lines ?? []).some((each) => each.id === line.superseded_by)).toBe(true);
      }
      // every line of both devices kept the short name it was sold with
      for (const side of [a, b]) {
        for (const line of side.lines ?? []) {
          const kept = (merged.lines ?? []).find((each) => each.id === line.id);
          expect(kept?.short_name ?? null).toBe(line.short_name ?? null);
        }
      }
      expect(merged.totals.gross).toBe(merged.totals.total + merged.totals.discount);
    };
    await fc.assert(
      fc.asyncProperty(
        someMoves(8),
        someMoves(12),
        someMoves(12),
        async (before, movesA, movesB) => {
          const first = device(0);
          const base = await push(null, play(open(first), before, first));
          // Two devices hold the server's copy and change it without seeing each other.
          const a = play(base, movesA, device(1));
          const b = play(base, movesB, device(2));

          const afterA = await push(base, a);
          // Nothing a device did is lost when it pushes onto the copy it started from: every
          // change it made carries a clock that beats the value it replaced.
          expect(facts(afterA)).toEqual(facts(await asTheServerWrites(a)));
          const afterBoth = await push(afterA, b);
          note(base, a, b, afterBoth);
          // The server's promise: the order of arrival does not matter.
          const otherWay = await push(await push(base, b), a);
          expect(facts(otherWay)).toEqual(facts(afterBoth));

          // Device B pulls the server's copy (with A's changes) before it pushed its own.
          const onB = mergeOrder(afterA, b);
          expect(facts(await asTheServerWrites(onB))).toEqual(facts(afterBoth));
          expect(totalsMatch(onB)).toBe(true);
          // Pushing that merged copy instead of its own gives the same order.
          expect(facts(await push(afterA, onB))).toEqual(facts(afterBoth));
          // And once everything arrived, merging again changes nothing on either device.
          expect(facts(await asTheServerWrites(mergeOrder(afterBoth, a)))).toEqual(
            facts(afterBoth),
          );
          expect(facts(await asTheServerWrites(mergeOrder(afterBoth, onB)))).toEqual(
            facts(afterBoth),
          );
        },
      ),
      runs(),
    );
    for (const [what, times] of Object.entries(reached)) {
      expect(times, `runs that reached "${what}"`).toBeGreaterThan(RUNS / 200);
    }
  }, 600_000);

  it('merges versions that break the contract exactly as the server does', async () => {
    const instants = [
      '2026-12-01T14:00:00-06:00',
      '2026-12-01T20:00:00Z',
      '2026-12-01T20:00:00.000001Z',
      '2026-12-01T20:00:00.123Z',
      '2026-12-01T21:30:00+01:30',
    ];
    const anInstant = fc.constantFrom(...instants);
    const aClock = fc.option(anInstant, { nil: null });
    /** Rewrites facts a device may never rewrite, and sets clocks and set-once facts by hand. */
    const tamper = fc.record({
      table: aClock,
      guests: aClock,
      note: aClock,
      discount: aClock,
      split: aClock,
      lineCheck: aClock,
      lineDiscount: aClock,
      sentAt: aClock,
      voidAt: aClock,
      reversalAt: aClock,
      updatedAt: anInstant,
      rename: fc.boolean(),
      newNote: fc.constantFrom('z', 'ñ', '😀', 'ｅ', 'A'),
      reopen: fc.nat(2),
    });
    type Tamper = typeof tamper extends fc.Arbitrary<infer T> ? T : never;

    function tampered(order: Order, t: Tamper): Order {
      const [firstLine, ...otherLines] = order.lines ?? [];
      const [firstPayment, ...otherPayments] = order.payments ?? [];
      const by = order.opened_by;
      return {
        ...order,
        note: t.newNote,
        reopen_count: (order.reopen_count ?? 0) + t.reopen,
        changed_at: {
          ...order.changed_at,
          table: t.table,
          guests: t.guests,
          note: t.note,
          discount: t.discount,
          split: t.split,
        },
        updated_at: t.updatedAt,
        lines:
          firstLine === undefined
            ? []
            : [
                {
                  ...firstLine,
                  name: t.rename ? `${firstLine.name} (${t.newNote})` : firstLine.name,
                  // what it replaces rewritten, and a made-up `superseded_by`: one is fixed,
                  // the other is worked out again
                  replaces_line_id: t.rename
                    ? (otherLines[0]?.id ?? null)
                    : (firstLine.replaces_line_id ?? null),
                  superseded_by: t.reopen === 1 ? (otherLines[0]?.id ?? null) : null,
                  // a short name rewritten, or taken away: like the name, the first one stays
                  short_name: t.rename
                    ? t.reopen === 0
                      ? null
                      : t.newNote
                    : (firstLine.short_name ?? null),
                  changed_at: { check: t.lineCheck, discount: t.lineDiscount },
                  sent_at: t.sentAt,
                  void:
                    t.voidAt === null
                      ? null
                      : {
                          at: t.voidAt,
                          by,
                          // a proof is part of the text two voids at one instant are told by
                          authorized_by: t.reopen === 2 ? by : null,
                          authorization_proof: t.reopen === 2 ? PROOFS[t.rename ? 0 : 1] : null,
                          reason_code: 'x',
                          note: t.newNote,
                          was_prepared: t.rename,
                        },
                },
                ...otherLines,
              ],
        payments:
          firstPayment === undefined
            ? []
            : [
                {
                  ...firstPayment,
                  reversal:
                    t.reversalAt === null
                      ? null
                      : { at: t.reversalAt, by, reason_code: 'x', note: t.newNote },
                },
                ...otherPayments,
              ],
      };
    }

    await fc.assert(
      fc.asyncProperty(
        someMoves(15),
        someMoves(6),
        tamper,
        tamper,
        async (before, more, tamperStored, tamperPushed) => {
          const first = device(0);
          const base = play(open(first), before, first);
          const stored = tampered(base, tamperStored);
          const pushed = tampered(play(base, more, device(1)), tamperPushed);
          const answer = await python.ask('merge', { stored, pushed });
          if (!answer.ok) return; // the models refuse one of the two: not a document at all
          if (answer.order === null) {
            expect(() => mergeOrder(stored, pushed)).toThrow();
            return;
          }
          const mine = await asTheServerWrites(mergeOrder(stored, pushed));
          expect(facts(mine)).toEqual(facts(answer.order));
          // The canonical form is the server's pass of a document over itself.
          const alone = await python.ask('merge', { stored: null, pushed });
          if (alone.ok && alone.order !== null) {
            expect(facts(await asTheServerWrites(canonicalOrder(pushed)))).toEqual(
              facts(alone.order),
            );
          }
        },
      ),
      runs(),
    );
  }, 600_000);

  it('merges two closes of a shift as the server does', async () => {
    const opened = openShift(
      { location: LOCATION, openingFloat: centavos(150000) },
      device(0).actor,
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(0, 0, 1, 5000),
        fc.constantFrom(0, 0, 1, 5000),
        fc.constantFrom('a', 'b', 'ñ', null),
        fc.constantFrom('a', 'b', '😀', null),
        fc.boolean(),
        async (waitA, waitB, noteA, noteB, closedOnServer) => {
          const close = (wait: number, note: string | null, n: number): Shift => {
            const on = device(n);
            on.actor.now += 60_000 + wait;
            return closeShift(
              opened,
              { countedCash: centavos(150000 + n), expectedCash: centavos(150000), note },
              on.actor,
            );
          };
          const stored = closedOnServer ? close(waitA, noteA, 1) : opened;
          const pushed = close(waitB, noteB, 2);
          const answer = await python.ask('merge_shift', { stored, pushed });
          if (!answer.ok || answer.shift === null) throw new Error('The server refuses the shift.');
          const mine = await python.ask('shift', { shift: mergeShift(stored, pushed) });
          if (!mine.ok) throw new Error(mine.error);
          expect(facts(mine.shift)).toEqual(facts(answer.shift));
        },
      ),
      { seed: SEED, numRuns: 200 },
    );
  }, 120_000);

  it('gives the business date the server gives', async () => {
    const zones = [
      'America/Mexico_City',
      'America/Tijuana',
      'America/Cancun',
      'UTC',
      'Asia/Kolkata',
    ];
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2028, 0, 1) }),
        fc.constantFrom(...zones),
        fc.constantFrom('05:00:00', '00:00:00', '03:30:00', '23:59:59', '04:00'),
        async (ms, timezone, cutoff) => {
          const at = new Date(ms).toISOString();
          const answer = await python.ask('business_date', { at, timezone, cutoff });
          if (!answer.ok) throw new Error(answer.error);
          expect(businessDate(at, timezone, cutoff)).toBe(answer.date);
        },
      ),
      { seed: SEED, numRuns: 500 },
    );
  }, 120_000);
});
