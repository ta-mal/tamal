import { ApiError, type ItemAvailability, type ItemAvailabilityRequest } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { authorizationMessage } from '../pin/pinCrypto';
import { applyPull, applySnapshot } from './apply';
import { type AvailabilityCall, marksWaiting, markAvailability, pushMarks } from './availability';
import { id, PASTOR, pullOf, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { readMenu } from './queries';

const DEVICE = id(900);
const T = Date.parse('2026-12-20T18:00:00Z');

async function fresh(): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ menu_items: [PASTOR] }));
  return db;
}

const keys = () => ({ proofKey: new Uint8Array(32).fill(7) });

async function mark(db: LocalDb, isAvailable: boolean, nowMs = T): Promise<void> {
  await markAvailability(db, {
    itemId: PASTOR.id,
    isAvailable,
    deviceId: DEVICE,
    authorizer: { staffId: VOID_MANAGER.id, keys: keys() },
    nowMs,
  });
}

async function looks(db: LocalDb): Promise<boolean | undefined> {
  return (await readMenu(db)).flatMap((c) => c.items).find((i) => i.id === PASTOR.id)?.available;
}

function answers(decide: (body: ItemAvailabilityRequest) => ItemAvailability | Error): {
  call: AvailabilityCall;
  asked: ItemAvailabilityRequest[];
} {
  const asked: ItemAvailabilityRequest[] = [];
  const call: AvailabilityCall = (_itemId, body) => {
    asked.push(body);
    const out = decide(body);
    return out instanceof Error ? Promise.reject(out) : Promise.resolve(out);
  };
  return { call, asked };
}

const refused = (status: number) =>
  new ApiError({
    operation: 'setItemAvailability',
    code: status === 404 ? 'not_found' : 'forbidden',
    status,
    message: 'no',
    messageEs: 'no',
  });

describe('the message a mark signs', () => {
  it('has its own subject for each way, over the dish and the instant', () => {
    expect(authorizationMessage(id(1), id(2), 'item_sold_out', id(3), T)).toBe(
      `tamal/pin-authorization/v1\n${id(1)}\n${id(2)}\nitem_sold_out\n${id(3)}\n${String(T)}`,
    );
    expect(authorizationMessage(id(1), id(2), 'item_available', id(3), T)).not.toBe(
      authorizationMessage(id(1), id(2), 'item_sold_out', id(3), T),
    );
  });
});

describe('a manager marks a dish on the tablet', () => {
  it('shows it at once, with no network, and keeps the mark and its proof', async () => {
    const db = await fresh();
    expect(await looks(db)).toBe(true);
    await mark(db, false);
    expect(await looks(db)).toBe(false);
    expect(await marksWaiting(db)).toBe(1);
  });

  it('a pull that still carries the old copy does not undo a mark that waits', async () => {
    const db = await fresh();
    await mark(db, false);
    await applyPull(db, pullOf('5', { menu_items: { upserts: [PASTOR] } }));
    expect(await looks(db)).toBe(false);
    await applySnapshot(db, snapshotOf({ menu_items: [PASTOR] }));
    expect(await looks(db)).toBe(false);
  });

  it('sends the mark with its proof and clock, and shows what the server answers', async () => {
    const db = await fresh();
    await mark(db, false);
    const server = answers((body) => ({
      menu_item_id: PASTOR.id,
      is_available: body.is_available,
      changed_at: body.changed_at,
      applied: true,
    }));
    await pushMarks(db, server.call);
    expect(server.asked).toHaveLength(1);
    expect(server.asked[0]).toMatchObject({
      is_available: false,
      changed_at: new Date(T).toISOString(),
      authorized_by: VOID_MANAGER.id,
    });
    expect(server.asked[0]?.authorization_proof).toHaveLength(44);
    expect(await marksWaiting(db)).toBe(0);
    expect(await looks(db)).toBe(false);
  });

  it('a mark that lost to a later change shows what stands', async () => {
    const db = await fresh();
    await mark(db, false);
    await pushMarks(
      db,
      answers(() => ({
        menu_item_id: PASTOR.id,
        is_available: true,
        changed_at: new Date(T + 60_000).toISOString(),
        applied: false,
      })).call,
    );
    expect(await looks(db)).toBe(true);
    expect(await marksWaiting(db)).toBe(0);
  });

  it('with no network the mark stays for the next cycle', async () => {
    const db = await fresh();
    await mark(db, false);
    const down = answers(() => new Error('offline'));
    await expect(pushMarks(db, down.call)).rejects.toThrow('offline');
    expect(await marksWaiting(db)).toBe(1);
    expect(await looks(db)).toBe(false);
  });

  it('a refusal drops the mark and puts the dish back as it was', async () => {
    const db = await fresh();
    await mark(db, false);
    await pushMarks(db, answers(() => refused(403)).call);
    expect(await marksWaiting(db)).toBe(0);
    expect(await looks(db)).toBe(true);
  });

  it('a newer mark made while the older one was on its way is kept', async () => {
    const db = await fresh();
    await mark(db, false);
    const call: AvailabilityCall = async (_item, body) => {
      await mark(db, true, T + 5_000); // the manager changes their mind during the request
      return {
        menu_item_id: PASTOR.id,
        is_available: body.is_available,
        changed_at: body.changed_at,
        applied: true,
      };
    };
    await pushMarks(db, call);
    expect(await marksWaiting(db)).toBe(1);
    expect(await looks(db)).toBe(true);
  });

  it('two marks before a send keep the first look to put back, and send only the last', async () => {
    const db = await fresh();
    await mark(db, false);
    await mark(db, true, T + 1000);
    const server = answers(() => refused(404));
    await pushMarks(db, server.call);
    expect(server.asked).toHaveLength(1);
    expect(server.asked[0]?.is_available).toBe(true);
    expect(await looks(db)).toBe(true);
  });
});
