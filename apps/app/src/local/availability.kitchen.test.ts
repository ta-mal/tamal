import type { ItemAvailability, ItemAvailabilityRequest, PinSession } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { type AvailabilityCall, markAvailability, marksWaiting, pushMarks } from './availability';
import { id, PASTOR, snapshotOf } from './fixtures.testing';
import { readMenu } from './queries';

/**
 * #1664 (proposed, recommended default "cocina-agota"): the cook marks a dish agotado from Cocina
 * in her own PIN session, with no manager's PIN. The mark goes to the server with the session in
 * place of a manager's proof, and waits like any mark with no network.
 */

const DEVICE = id(900);
const T = Date.parse('2026-12-26T14:00:00Z');
const SESSION: PinSession = {
  id: id(77),
  staff_id: id(44),
  device_id: DEVICE,
  started_at: new Date(T - 3_600_000).toISOString(),
  proof: 'B'.repeat(43) + '=',
};

async function fresh(upTo?: number): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db, upTo);
  await applySnapshot(db, snapshotOf({ menu_items: [PASTOR] }));
  return db;
}

async function looks(db: LocalDb): Promise<boolean | undefined> {
  return (await readMenu(db)).flatMap((c) => c.items).find((i) => i.id === PASTOR.id)?.available;
}

function server(): { call: AvailabilityCall; asked: ItemAvailabilityRequest[] } {
  const asked: ItemAvailabilityRequest[] = [];
  const call: AvailabilityCall = (_itemId, body) => {
    asked.push(body);
    const answer: ItemAvailability = {
      menu_item_id: PASTOR.id,
      is_available: body.is_available,
      changed_at: body.changed_at,
      applied: true,
    };
    return Promise.resolve(answer);
  };
  return { call, asked };
}

describe('the cook marks a dish from Cocina with her own PIN session', () => {
  it('shows it at once and waits with no network', async () => {
    const db = await fresh();
    await markAvailability(db, {
      itemId: PASTOR.id,
      isAvailable: false,
      deviceId: DEVICE,
      session: SESSION,
      nowMs: T,
    });
    expect(await looks(db)).toBe(false);
    expect(await marksWaiting(db)).toBe(1);
  });

  it('sends the session in place of a manager, never a manager proof', async () => {
    const db = await fresh();
    await markAvailability(db, {
      itemId: PASTOR.id,
      isAvailable: false,
      deviceId: DEVICE,
      session: SESSION,
      nowMs: T,
    });
    const answers = server();
    await pushMarks(db, answers.call);
    expect(answers.asked).toEqual([
      { is_available: false, changed_at: new Date(T).toISOString(), pin_session: SESSION },
    ]);
    expect(await marksWaiting(db)).toBe(0);
    expect(await looks(db)).toBe(false);
  });

  it('puts it back the same way ("Hay de nuevo")', async () => {
    const db = await fresh();
    for (const [isAvailable, at] of [
      [false, T],
      [true, T + 2_000],
    ] as const) {
      await markAvailability(db, {
        itemId: PASTOR.id,
        isAvailable,
        deviceId: DEVICE,
        session: SESSION,
        nowMs: at,
      });
    }
    const answers = server();
    await pushMarks(db, answers.call);
    expect(answers.asked.map((b) => [b.is_available, b.pin_session?.id])).toEqual([
      [true, SESSION.id],
    ]);
    expect(await looks(db)).toBe(true);
  });

  it('a mark is never stamped before the PIN that stands behind it', async () => {
    const db = await fresh();
    // A tablet running ahead of the server: the server's clock reads before the PIN was typed.
    await markAvailability(db, {
      itemId: PASTOR.id,
      isAvailable: false,
      deviceId: DEVICE,
      session: SESSION,
      nowMs: Date.parse(SESSION.started_at) - 60_000,
    });
    const answers = server();
    await pushMarks(db, answers.call);
    expect(answers.asked[0]?.changed_at).toBe(SESSION.started_at);
  });

  it('"Deshacer" right after the PIN on a tablet running ahead still comes after the mark', async () => {
    const db = await fresh();
    // The PIN was typed on a clock 2 minutes ahead of the server's: both marks would clamp to it.
    const ahead = { ...SESSION, started_at: new Date(T + 120_000).toISOString() };
    const answers = server();
    for (const [isAvailable, at] of [
      [false, T],
      [true, T + 3_000],
    ] as const) {
      await markAvailability(db, {
        itemId: PASTOR.id,
        isAvailable,
        deviceId: DEVICE,
        session: ahead,
        nowMs: at,
      });
      await pushMarks(db, answers.call);
    }
    const [out, back] = answers.asked.map((b) => Date.parse(b.changed_at));
    expect(out).toBe(T + 120_000);
    // A tie would keep it agotado (sold out wins an equal clock): the undo must be later.
    expect(back).toBeGreaterThan(out ?? Infinity);
  });

  it('a mark that waited across the app update keeps its manager proof', async () => {
    const db = await fresh(10);
    await db.batch([
      {
        sql: `INSERT INTO availability_pending
                (item_id, is_available, changed_ms, authorized_by, proof, was_available, queued_at)
              VALUES (?, 0, ?, ?, ?, 1, ?)`,
        params: [PASTOR.id, T, id(5), 'C'.repeat(43) + '=', T],
      },
    ]);
    await migrate(db);
    const answers = server();
    await pushMarks(db, answers.call);
    expect(answers.asked).toEqual([
      {
        is_available: false,
        changed_at: new Date(T).toISOString(),
        authorized_by: id(5),
        authorization_proof: 'C'.repeat(43) + '=',
      },
    ]);
  });
});
