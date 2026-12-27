import type { ItemAvailability, ItemAvailabilityRequest, PinSession } from '@tamal/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { proveAuthorization } from '../pin/pinCrypto';
import { applyPull, applySnapshot } from './apply';
import {
  type AvailabilityCall,
  expireMarks,
  markAvailability,
  markWrites,
  pushMarks,
} from './availability';
import { id, PASTOR, pullOf, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { soldOutMeta } from './kitchenMarks';
import { readMenu, type MenuEntry } from './queries';
import { noteServerTime, onServerClock, resetServerClock } from './serverClock';

/**
 * #1728 (proposed, recommended default "agotado-por-hoy"): a dish marked agotado "Por hoy" is for
 * sale again at the start of the location's next business day (the fixture's cutoff is 04:00 in
 * Mexico City), read on the server's clock, never the tablet's midnight; "Hasta que lo quite"
 * stays; the "Agotados" list says who marked it and when.
 */

const DEVICE = id(900);
const COOK = id(44);
// 21:04 in Mexico City (UTC-6): "Por hoy" ends at 04:00 the next morning, 10:00 UTC.
const T = Date.parse('2026-12-27T03:04:00Z');
const ENDS = '2026-12-27T10:00:00.000Z';
const SESSION: PinSession = {
  id: id(77),
  staff_id: COOK,
  device_id: DEVICE,
  started_at: new Date(T - 3_600_000).toISOString(),
  proof: 'B'.repeat(43) + '=',
};

afterEach(() => {
  resetServerClock();
});

async function fresh(): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ menu_items: [PASTOR] }));
  return db;
}

async function entry(db: LocalDb): Promise<MenuEntry | undefined> {
  return (await readMenu(db)).flatMap((c) => c.items).find((i) => i.id === PASTOR.id);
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
      sold_out: body.is_available
        ? null
        : {
            since: body.changed_at,
            ends_at: body.until === 'removed' ? null : '2026-12-27T10:00:00Z',
            by: COOK,
          },
    };
    return Promise.resolve(answer);
  };
  return { call, asked };
}

async function cookMarks(db: LocalDb, until?: 'day_end' | 'removed'): Promise<void> {
  await markAvailability(db, {
    itemId: PASTOR.id,
    isAvailable: false,
    deviceId: DEVICE,
    session: SESSION,
    nowMs: T,
    ...(until === undefined ? {} : { until }),
  });
}

describe('"Por hoy" is the default and ends at the business day start', () => {
  it('shows who, since when and the next 04:00, and sends "day_end"', async () => {
    const db = await fresh();
    await cookMarks(db);
    expect((await entry(db))?.soldOut).toEqual({
      since: new Date(T).toISOString(),
      ends_at: ENDS,
      by: COOK,
    });
    const answers = server();
    await pushMarks(db, answers.call);
    expect(answers.asked[0]?.until).toBe('day_end');
    // The server's answer stands: its own end and person.
    expect((await entry(db))?.soldOut?.ends_at).toBe('2026-12-27T10:00:00Z');
  });

  it('"Hasta que lo quite" has no end and a manager signs its own subject', async () => {
    const db = await fresh();
    await markAvailability(db, {
      itemId: PASTOR.id,
      isAvailable: false,
      deviceId: DEVICE,
      authorizer: { staffId: VOID_MANAGER.id, keys: { proofKey: new Uint8Array(32).fill(7) } },
      nowMs: T,
      until: 'removed',
    });
    expect((await entry(db))?.soldOut?.ends_at).toBeNull();
    const answers = server();
    await pushMarks(db, answers.call);
    const kept = await proveAuthorization(
      { proofKey: new Uint8Array(32).fill(7) },
      VOID_MANAGER.id,
      DEVICE,
      'item_sold_out_kept',
      PASTOR.id,
      T,
    );
    expect(answers.asked[0]).toMatchObject({ until: 'removed', authorization_proof: kept });
    await expireMarks(db, Date.parse('2026-12-30T12:00:00Z'));
    expect((await entry(db))?.available).toBe(false);
  });
});

describe('the tablet follows the server clock, not its own', () => {
  it('stays agotado past the tablet midnight and comes back at the cutoff', async () => {
    const db = await fresh();
    await cookMarks(db);
    expect(await expireMarks(db, Date.parse('2026-12-27T06:30:00Z'))).toBe(0); // 00:30 local
    expect((await entry(db))?.available).toBe(false);
    const before = markWrites.getCount();
    expect(await expireMarks(db, Date.parse(ENDS))).toBe(1);
    expect(markWrites.getCount()).toBe(before + 1); // the menus read again
    expect(await entry(db)).toMatchObject({ available: true });
    expect((await entry(db))?.soldOut).toBeUndefined();
  });

  it('a tablet clock hours ahead does not bring it back early', async () => {
    const db = await fresh();
    await cookMarks(db);
    const tablet = Date.parse('2026-12-27T12:00:00Z'); // past the cutoff on the tablet's clock
    noteServerTime('2026-12-27T06:00:00Z', tablet - 1_000); // the server says it is 00:00 local
    noteServerTime('2026-12-27T06:00:01Z', tablet);
    expect(await expireMarks(db, onServerClock(tablet))).toBe(0);
    expect((await entry(db))?.available).toBe(false);
    expect(await expireMarks(db, onServerClock(tablet + 4 * 3_600_000))).toBe(1);
  });

  it('a pull of the old copy keeps a waiting mark with its end, which still ends', async () => {
    const db = await fresh();
    await cookMarks(db);
    await applyPull(db, pullOf('5', { menu_items: { upserts: [PASTOR] } }));
    expect((await entry(db))?.soldOut?.ends_at).toBe(ENDS);
    expect(await expireMarks(db, Date.parse(ENDS))).toBe(1);
    expect((await entry(db))?.available).toBe(true);
  });

  it('a pulled document whose mark ended shows for sale at the next sweep', async () => {
    const db = await fresh();
    const out = {
      ...PASTOR,
      is_available: false,
      sold_out: { since: '2026-12-27T03:00:00Z', ends_at: '2026-12-27T10:00:00Z', by: COOK },
    };
    await applyPull(db, pullOf('6', { menu_items: { upserts: [out] } }));
    expect((await entry(db))?.available).toBe(false);
    await expireMarks(db, Date.parse('2026-12-27T10:00:01Z'));
    expect((await entry(db))?.available).toBe(true);
  });
});

describe('the Agotados list says who and when', () => {
  const place = {
    names: new Map([[COOK, 'Toño']]),
    timeZone: 'America/Mexico_City',
    cutoff: '04:00:00',
  };
  const words = {
    day: 'por hoy',
    kept: 'hasta que lo quiten',
    join: (p: readonly string[]) => p.join(' · '),
  };

  it('"Toño · 21:04 · por hoy"', () => {
    const item = { soldOut: { since: new Date(T).toISOString(), ends_at: ENDS, by: COOK } };
    expect(soldOutMeta(item, place, T + 60_000, words)).toBe('Toño · 21:04 · por hoy');
  });

  it('names the day of an older mark and says it stays', () => {
    const item = { soldOut: { since: '2026-12-25T03:04:00Z', ends_at: null, by: COOK } };
    expect(soldOutMeta(item, place, T, words)).toBe('Toño · 24 dic 21:04 · hasta que lo quiten');
  });

  it('leaves out a person this tablet does not know, and the back office', () => {
    const item = { soldOut: { since: new Date(T).toISOString(), ends_at: null, by: null } };
    expect(soldOutMeta(item, place, T, words)).toBe('21:04 · hasta que lo quiten');
  });
});
