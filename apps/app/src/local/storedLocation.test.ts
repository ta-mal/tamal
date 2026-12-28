import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot } from './apply';
import { markAvailability } from './availability';
import { id, PASTOR, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { readSoldOutPlace } from './kitchenMarks';

/**
 * #1776 (security review of #1770): the location row this tablet keeps (`local_state`
 * 'location') is read as none when it cannot be read, never a throw, as `topSellers.ts` does:
 * the dish is still marked sold out (with no end), and the "Agotados" list keeps its names.
 */

const T = Date.parse('2026-12-20T18:00:00Z');

async function tabletWithLocation(value: string): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ menu_items: [PASTOR], staff: [VOID_MANAGER] }));
  await db.batch([
    { sql: `UPDATE local_state SET value = ? WHERE key = 'location'`, params: [value] },
  ]);
  return db;
}

const UNREADABLE = [
  '{not json',
  'null',
  '"Centro"',
  '{"timezone": 7}',
  '{"timezone": "Foo/Bar", "business_day_cutoff": "04:00:00"}',
];

describe('a location row the tablet cannot read (#1776)', () => {
  it.each(UNREADABLE)('a dish marked "por hoy" is still marked, with no end: %s', async (row) => {
    const db = await tabletWithLocation(row);
    await markAvailability(db, {
      itemId: PASTOR.id,
      isAvailable: false,
      deviceId: id(900),
      authorizer: { staffId: VOID_MANAGER.id, keys: { proofKey: new Uint8Array(32).fill(7) } },
      nowMs: T,
    });
    const [kept] = await db.query(`SELECT sold_out FROM availability_pending`);
    expect(JSON.parse(String(kept?.sold_out))).toMatchObject({ ends_at: null });
  });

  it.each(UNREADABLE)('"Agotados" keeps its names and the default zone: %s', async (row) => {
    const place = await readSoldOutPlace(await tabletWithLocation(row));
    expect(place.names.get(VOID_MANAGER.id)).toBe(VOID_MANAGER.display_name);
    expect(place.timeZone).toBe('America/Mexico_City');
    expect(place.cutoff).toBe('05:00');
    expect(place.locationId).toBeUndefined();
  });

  it('a readable row gives "Agotados" its zone, cutoff and location (#1740 keeps it per location)', async () => {
    const row = '{"id": "loc-1", "timezone": "America/Cancun", "business_day_cutoff": "04:00:00"}';
    const place = await readSoldOutPlace(await tabletWithLocation(row));
    expect(place).toMatchObject({
      timeZone: 'America/Cancun',
      cutoff: '04:00:00',
      locationId: 'loc-1',
    });
    const noId = '{"id": 7, "timezone": "America/Cancun", "business_day_cutoff": "04:00:00"}';
    expect((await readSoldOutPlace(await tabletWithLocation(noId))).locationId).toBeUndefined();
  });
});
