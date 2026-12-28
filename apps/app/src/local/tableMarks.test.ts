import {
  ApiError,
  type PinSession,
  type Table,
  type TableMarkRequest,
  type TableMarks,
} from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applyPull, applySnapshot, clearLocal } from './apply';
import { id, pullOf, snapshotOf } from './fixtures.testing';
import {
  markTable,
  pushTableMarks,
  type TableMarkCall,
  tableMarksWaiting,
  tableRefusals,
} from './tableMarks';

/**
 * #1923 (proposed, "apartar-mesa"): a person holds a free table for a guest, or takes a table out
 * of service, on this tablet. It shows at once, waits in `table_mark_pending` until the server
 * answers, and a pull's older copy never undoes it.
 */
const DEVICE = id(900);
const TABLE = id(401);
const T = Date.parse('2026-12-28T20:00:00Z');
const SESSION: PinSession = {
  id: id(77),
  staff_id: id(44),
  device_id: DEVICE,
  started_at: new Date(T - 3_600_000).toISOString(),
  proof: 'B'.repeat(43) + '=',
};

async function fresh(): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf());
  return db;
}

interface Doc {
  hold: { held: boolean; held_for: string | null; name: string | null } | null;
  service: { out_of_service: boolean } | null;
}
async function doc(db: LocalDb): Promise<Doc> {
  const [row] = await db.query(`SELECT doc FROM floor_table WHERE id = ?`, [TABLE]);
  return JSON.parse(String(row?.doc)) as Doc;
}

const hold = (db: LocalDb, nowMs = T, over: Partial<Parameters<typeof markTable>[1]> = {}) =>
  markTable(db, {
    tableId: TABLE,
    kind: 'hold',
    on: true,
    heldFor: '21:00',
    name: 'García',
    session: SESSION,
    nowMs,
    ...over,
  });

function answers(decide: (body: TableMarkRequest) => TableMarks | Error) {
  const asked: TableMarkRequest[] = [];
  const call: TableMarkCall = (_tableId, body) => {
    asked.push(body);
    const out = decide(body);
    return out instanceof Error ? Promise.reject(out) : Promise.resolve(out);
  };
  return { call, asked };
}

const failure = (status: number) =>
  new ApiError({
    operation: 'setTableMark',
    code: status === 404 ? 'not_found' : 'forbidden',
    status,
    message: 'no',
    messageEs: 'No tienes permiso.',
  });

/** What the server holds after a request that applied. */
const accepted = (body: TableMarkRequest): TableMarks => ({
  table_id: TABLE,
  applied: true,
  hold:
    body.kind === 'hold'
      ? {
          held: body.on,
          held_for: body.on ? (body.held_for ?? null) : null,
          name: body.on ? (body.name ?? null) : null,
          changed_at: body.changed_at,
          by: SESSION.staff_id,
        }
      : null,
  service:
    body.kind === 'out_of_service'
      ? { out_of_service: body.on, changed_at: body.changed_at, by: SESSION.staff_id }
      : null,
});

describe('a person holds a table on the tablet', () => {
  it('shows the hold at once, with no network, and keeps the mark', async () => {
    const db = await fresh();
    await hold(db);
    expect((await doc(db)).hold).toMatchObject({ held: true, held_for: '21:00', name: 'García' });
    expect(await tableMarksWaiting(db)).toBe(1);
  });

  it('sends it with the PIN session and its own clock, then drops it', async () => {
    const db = await fresh();
    await hold(db);
    const server = answers(accepted);
    await pushTableMarks(db, server.call);
    expect(server.asked).toHaveLength(1);
    expect(server.asked[0]).toMatchObject({
      kind: 'hold',
      on: true,
      held_for: '21:00',
      name: 'García',
      pin_session: SESSION,
    });
    expect(await tableMarksWaiting(db)).toBe(0);
    expect((await doc(db)).hold?.name).toBe('García');
  });

  it('taking it off is its own mark, stamped after the hold', async () => {
    const db = await fresh();
    await hold(db);
    // The same instant: the clear must still come later, or a tie keeps the table held.
    await markTable(db, { tableId: TABLE, kind: 'hold', on: false, session: SESSION, nowMs: T });
    expect((await doc(db)).hold?.held).toBe(false);
    const server = answers(accepted);
    await pushTableMarks(db, server.call);
    expect(server.asked).toHaveLength(1);
    expect(server.asked[0]).toMatchObject({ kind: 'hold', on: false });
    expect(Date.parse(server.asked[0]?.changed_at ?? '')).toBeGreaterThan(T);
  });

  it('is never stamped before the PIN session started', async () => {
    const db = await fresh();
    await hold(db, SESSION.started_at ? Date.parse(SESSION.started_at) - 60_000 : 0);
    const server = answers(accepted);
    await pushTableMarks(db, server.call);
    expect(Date.parse(server.asked[0]?.changed_at ?? '')).toBeGreaterThanOrEqual(
      Date.parse(SESSION.started_at),
    );
  });

  it('keeps the hold and the service mark apart', async () => {
    const db = await fresh();
    await hold(db);
    await markTable(db, {
      tableId: TABLE,
      kind: 'out_of_service',
      on: true,
      session: SESSION,
      nowMs: T,
    });
    const shown = await doc(db);
    expect(shown.hold?.held).toBe(true);
    expect(shown.service?.out_of_service).toBe(true);
    expect(await tableMarksWaiting(db)).toBe(2);
  });
});

describe('a table out of service', () => {
  it('is sent as its own kind and back in service clears it', async () => {
    const db = await fresh();
    const out = { tableId: TABLE, kind: 'out_of_service', session: SESSION } as const;
    await markTable(db, { ...out, on: true, nowMs: T });
    const server = answers(accepted);
    await pushTableMarks(db, server.call);
    expect(server.asked[0]).toMatchObject({ kind: 'out_of_service', on: true });
    expect(server.asked[0]?.held_for).toBeUndefined();
    await markTable(db, { ...out, on: false, nowMs: T + 1000 });
    expect((await doc(db)).service?.out_of_service).toBe(false);
  });
});

describe('what the server answers', () => {
  it('a mark that lost to a later change shows what stands', async () => {
    const db = await fresh();
    await hold(db);
    await pushTableMarks(
      db,
      answers((body) => ({
        ...accepted(body),
        applied: false,
        hold: { held: false, changed_at: '2026-12-28T21:00:00Z', by: id(5) },
      })).call,
    );
    expect((await doc(db)).hold?.held).toBe(false);
    expect(await tableMarksWaiting(db)).toBe(0);
  });

  it('a refusal puts the table back as it was and says so in Spanish', async () => {
    const db = await fresh();
    await hold(db);
    const said: (string | null)[] = [];
    const stop = tableRefusals.subscribe(() => {
      said.push(tableRefusals.get());
    });
    await pushTableMarks(db, answers(() => failure(403)).call);
    stop();
    expect((await doc(db)).hold).toBeNull();
    expect(await tableMarksWaiting(db)).toBe(0);
    expect(said.at(-1)).toContain('Mesa 1');
    expect(said.at(-1)).toContain('No tienes permiso.');
    tableRefusals.say(null);
  });

  it('a refused clear puts the earlier hold back', async () => {
    const db = await fresh();
    await hold(db);
    await pushTableMarks(db, answers(accepted).call);
    await markTable(db, { tableId: TABLE, kind: 'hold', on: false, session: SESSION, nowMs: T });
    await pushTableMarks(db, answers(() => failure(403)).call);
    expect((await doc(db)).hold).toMatchObject({ held: true, name: 'García' });
    tableRefusals.say(null);
  });

  it('with no network the mark waits for the next cycle', async () => {
    const db = await fresh();
    await hold(db);
    const down = new ApiError({
      operation: 'setTableMark',
      code: 'unavailable',
      status: 503,
      message: 'down',
      messageEs: 'sin red',
    });
    await expect(pushTableMarks(db, answers(() => down).call)).rejects.toBe(down);
    expect(await tableMarksWaiting(db)).toBe(1);
    expect((await doc(db)).hold?.held).toBe(true);
  });
});

describe('a pull and the marks that wait', () => {
  it('a pull that still carries the old table does not undo a hold that waits', async () => {
    const db = await fresh();
    await hold(db);
    const old: Table = { id: TABLE, area_id: id(400), label: '1', version: 2 };
    await applyPull(db, pullOf('11', { tables: { upserts: [old] } }));
    expect((await doc(db)).hold).toMatchObject({ held: true, name: 'García' });
    await applySnapshot(db, snapshotOf());
    expect((await doc(db)).hold?.held).toBe(true);
  });

  it('once the server has answered, a pull brings what the server holds', async () => {
    const db = await fresh();
    await hold(db);
    await pushTableMarks(db, answers(accepted).call);
    const theirs: Table = {
      id: TABLE,
      area_id: id(400),
      label: '1',
      version: 3,
      hold: { held: false, changed_at: '2026-12-28T22:00:00Z', by: id(5) },
    };
    await applyPull(db, pullOf('12', { tables: { upserts: [theirs] } }));
    expect((await doc(db)).hold?.held).toBe(false);
  });

  it('leaving the location drops the marks', async () => {
    const db = await fresh();
    await hold(db);
    await clearLocal(db);
    expect(await tableMarksWaiting(db)).toBe(0);
  });
});
