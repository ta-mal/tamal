import type { Permission, Station } from '@tamal/api-client';
import { paper } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { authorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { cancelVoidedLineIds, failedVoidStations } from './orderDocs';
import { readOrder } from './queries';

// A dish the kitchen already has was voided (or the whole check cancelled): the station that
// got it prints a cancellation ticket (#1036). The void is saved first and stays whatever the
// printer does; a ticket that did not come out is `print_failed` on the order's trail.

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const MANAGER = id(301);
const station = (n: number, name: string, kind: Station['kind']): Station => ({
  id: id(n),
  name,
  kind,
  location_id: LOCATION_ID,
  version: 1,
});
const COCINA = station(700, 'Cocina', 'kitchen');
const BARRA = station(701, 'Barra', 'bar');
const TACO = { ...PASTOR, station_id: COCINA.id };
const BEBIDA = { ...AGUA, station_id: BARRA.id };

function printer(answer: PrintOutcome = { ok: true }) {
  const jobs: PrintJob[] = [];
  const state = { answer };
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      return Promise.resolve(state.answer);
    },
  };
  return { jobs, driver, state };
}

async function tablet(driver: PrintDriver) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA, BARRA],
      menu_items: [TACO, BEBIDA],
      staff: [ANA, VOID_MANAGER],
    }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands };
}

const keys = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });
async function hmac(key: Uint8Array<ArrayBuffer>, message: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(message))));
}
const text = (job: PrintJob | undefined) => JSON.stringify(job?.ticket.blocks ?? []).toLowerCase();

async function sentTable(commands: Awaited<ReturnType<typeof tablet>>['commands']) {
  let order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: TACO.id, qty: 2 },
  );
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  await commands.sendOrder(order.id);
  return order;
}

describe('the cancellation ticket of a void', () => {
  it('prints at the dish’s station: CANCELACIÓN, the dish, who and the note', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    const order = await sentTable(commands);
    const taco = order.lines?.find((l) => l.station_id === COCINA.id);
    jobs.length = 0;

    await commands.voidDish(order.id, taco?.id ?? '', {
      reasonCode: 'wrong_item',
      note: 'se equivocó',
      wasPrepared: false,
      authorizer: { staffId: MANAGER, keys: keys() },
    });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.stationName).toBe('Cocina');
    expect(jobs[0]?.ticket.kind).toBe('kitchen');
    expect(jobs[0]?.ticket.copy).not.toBe(true);
    const out = text(jobs[0]);
    expect(out).toContain(paper.kitchen.voidTitle.toLowerCase());
    expect(out).toContain('2 x');
    expect(out).toContain('se equivocó');
    expect(out).not.toContain('agua');
    const saved = await readOrder(db, order.id);
    expect((saved?.events ?? []).some((e) => e.kind === 'print_failed')).toBe(false);
  });

  it('a printer that fails leaves the void and records `print_failed` with the station and line', async () => {
    const { driver, state } = printer();
    const { db, commands } = await tablet(driver);
    const order = await sentTable(commands);
    state.answer = { ok: false, reason: 'paper_out' };
    const taco = order.lines?.find((l) => l.station_id === COCINA.id);

    const after = await commands.voidDish(order.id, taco?.id ?? '', {
      reasonCode: 'wrong_item',
      note: null,
      wasPrepared: false,
      authorizer: { staffId: MANAGER, keys: keys() },
    });

    expect(after.lines?.find((l) => l.id === taco?.id)?.void).toBeTruthy();
    const saved = await readOrder(db, order.id);
    const failed = (saved?.events ?? []).filter((e) => e.kind === 'print_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.data).toMatchObject({
      ticket: 'kitchen',
      station_id: COCINA.id,
      line_ids: [taco?.id],
      reason: 'paper_out',
    });
    expect(failedVoidStations(saved ?? after, [taco?.id ?? ''])).toEqual([COCINA.id]);
  });

  it('a cancel with dishes at two stations prints one ticket to each and voids every sent dish with the answer to "was it made"', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    const order = await sentTable(commands);
    jobs.length = 0;
    const managerKeys = keys();
    const secret = Uint8Array.from(managerKeys.proofKey);

    const after = await commands.cancelOrder(order.id, {
      reasonCode: 'guest_left',
      note: 'se fueron',
      wasPrepared: true,
      authorizer: { staffId: MANAGER, keys: managerKeys },
    });

    expect(after.status).toBe('cancelled');
    expect(jobs.map((j) => j.stationName).sort()).toEqual(['Barra', 'Cocina']);
    for (const line of after.lines ?? []) {
      expect(line.void).toMatchObject({
        was_prepared: true,
        authorized_by: MANAGER,
        reason_code: 'guest_left',
        note: 'se fueron',
      });
      expect(line.void?.authorization_proof).toBeTruthy();
    }
    // One proof per dish: each is the HMAC of the manager's key over its own line (#1036).
    const proofs = new Set((after.lines ?? []).map((l) => l.void?.authorization_proof));
    expect(proofs.size).toBe(2);
    for (const line of after.lines ?? []) {
      const message = authorizationMessage(
        MANAGER,
        WHO.deviceId,
        'void',
        line.id,
        Date.parse(line.void?.at ?? ''),
      );
      expect(line.void?.authorization_proof).toBe(await hmac(secret, message));
    }
    expect((await readOrder(db, order.id))?.status).toBe('cancelled');
  });

  it('"no, it was not made" voids the dishes as not prepared (stock goes back)', async () => {
    const { driver } = printer();
    const { commands } = await tablet(driver);
    const order = await sentTable(commands);

    const after = await commands.cancelOrder(order.id, {
      reasonCode: 'guest_left',
      note: null,
      wasPrepared: false,
      authorizer: { staffId: MANAGER, keys: keys() },
    });

    expect((after.lines ?? []).every((l) => l.void?.was_prepared === false)).toBe(true);
  });

  it('a cancel with dishes sent and no answer to "was it made" is refused, and the PIN key is zeroed', async () => {
    const { driver } = printer();
    const { commands } = await tablet(driver);
    const order = await sentTable(commands);
    const k = keys();

    await expect(
      commands.cancelOrder(order.id, {
        reasonCode: 'guest_left',
        note: null,
        authorizer: { staffId: MANAGER, keys: k },
      }),
    ).rejects.toMatchObject({ code: 'prepared_needed' });
    expect(k.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('a cancel of a check nothing was sent for prints nothing', async () => {
    const { jobs, driver } = printer();
    const { commands } = await tablet(driver);
    const order = await commands.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: TACO.id },
    );

    await commands.cancelOrder(order.id, { reasonCode: 'opened_by_mistake', note: null });

    expect(jobs).toHaveLength(0);
  });

  it('a failed cancel ticket leaves the cancel and says which station did not print', async () => {
    const { driver, state } = printer();
    const { db, commands } = await tablet(driver);
    const order = await sentTable(commands);
    state.answer = { ok: false, reason: 'offline' };

    const after = await commands.cancelOrder(order.id, {
      reasonCode: 'guest_left',
      note: null,
      wasPrepared: false,
      authorizer: { staffId: MANAGER, keys: keys() },
    });

    expect(after.status).toBe('cancelled');
    const saved = await readOrder(db, order.id);
    expect(
      failedVoidStations(
        saved ?? after,
        (after.lines ?? []).map((l) => l.id),
      ).sort(),
    ).toEqual([BARRA.id, COCINA.id].sort());
  });
});

describe('which stations the cancel screen says got no ticket (#1036)', () => {
  const asked = {
    reasonCode: 'wrong_item',
    note: null,
    wasPrepared: false,
    authorizer: { staffId: MANAGER, keys: keys() },
  };

  it('a copy that came out after a failed cancellation ticket clears the notice', async () => {
    const { driver, state } = printer();
    const { db, commands } = await tablet(driver);
    const order = await sentTable(commands);
    const taco = order.lines?.find((l) => l.station_id === COCINA.id);
    state.answer = { ok: false, reason: 'offline' };
    await commands.voidDish(order.id, taco?.id ?? '', {
      ...asked,
      authorizer: { staffId: MANAGER, keys: keys() },
    });
    state.answer = { ok: true };
    await commands.reprintVoid(order.id, COCINA.id);

    const saved = await readOrder(db, order.id);
    expect(failedVoidStations(saved ?? order, [taco?.id ?? ''])).toEqual([]);
  });

  it('a later failure after a good copy shows again', async () => {
    const { driver, state } = printer();
    const { db, commands } = await tablet(driver);
    const order = await sentTable(commands);
    const taco = order.lines?.find((l) => l.station_id === COCINA.id);
    state.answer = { ok: false, reason: 'offline' };
    await commands.voidDish(order.id, taco?.id ?? '', {
      ...asked,
      authorizer: { staffId: MANAGER, keys: keys() },
    });
    state.answer = { ok: true };
    await commands.reprintVoid(order.id, COCINA.id);
    state.answer = { ok: false, reason: 'paper_out' };
    await commands.reprintVoid(order.id, COCINA.id);

    const saved = await readOrder(db, order.id);
    expect(failedVoidStations(saved ?? order, [taco?.id ?? ''])).toEqual([COCINA.id]);
  });

  it('a cancel is only judged on the dishes it voided, not on one voided and failed before', async () => {
    const { driver, state } = printer();
    const { db, commands } = await tablet(driver);
    const order = await sentTable(commands);
    const taco = order.lines?.find((l) => l.station_id === COCINA.id);
    state.answer = { ok: false, reason: 'offline' };
    await commands.voidDish(order.id, taco?.id ?? '', {
      ...asked,
      authorizer: { staffId: MANAGER, keys: keys() },
    });
    state.answer = { ok: true };
    const afterCancel = await commands.cancelOrder(order.id, {
      ...asked,
      authorizer: { staffId: MANAGER, keys: keys() },
    });

    const saved = (await readOrder(db, order.id)) ?? afterCancel;
    const ids = cancelVoidedLineIds(saved);
    expect(ids).not.toContain(taco?.id);
    expect(ids).toHaveLength(1);
    expect(failedVoidStations(saved, ids)).toEqual([]);
  });

  it('a printer that throws during a whole-order cancel leaves the check cancelled', async () => {
    let broken = false;
    let tried = 0;
    const driver: PrintDriver = {
      print: () => {
        if (!broken) return Promise.resolve({ ok: true });
        tried += 1;
        return Promise.reject(new Error('socket closed'));
      },
    };
    const { db, commands } = await tablet(driver);
    const order = await sentTable(commands);
    broken = true;

    const after = await commands.cancelOrder(order.id, {
      ...asked,
      authorizer: { staffId: MANAGER, keys: keys() },
    });

    expect(tried).toBeGreaterThan(0);
    expect(after.status).toBe('cancelled');
    expect((after.lines ?? []).every((l) => l.void != null)).toBe(true);
    expect((await readOrder(db, order.id))?.status).toBe('cancelled');
  });
});

describe('reprint a cancellation ticket', () => {
  it('prints the last cancellation of a station as a copy and records `reprinted`', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    const order = await sentTable(commands);
    const taco = order.lines?.find((l) => l.station_id === COCINA.id);
    await commands.voidDish(order.id, taco?.id ?? '', {
      reasonCode: 'wrong_item',
      note: null,
      wasPrepared: false,
      authorizer: { staffId: MANAGER, keys: keys() },
    });
    jobs.length = 0;

    expect(await commands.reprintVoid(order.id, COCINA.id)).toEqual({ ok: true });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.ticket.copy).toBe(true);
    expect(text(jobs[0])).toContain(paper.kitchen.voidTitle.toLowerCase());
    const saved = await readOrder(db, order.id);
    const copies = (saved?.events ?? []).filter((e) => e.kind === 'reprinted');
    expect(copies).toHaveLength(1);
    expect(copies[0]?.data).toMatchObject({
      ticket: 'kitchen',
      station_id: COCINA.id,
      line_ids: [taco?.id],
    });
  });

  it('refuses a station with nothing cancelled', async () => {
    const { driver } = printer();
    const { commands } = await tablet(driver);
    const order = await sentTable(commands);

    await expect(commands.reprintVoid(order.id, COCINA.id)).rejects.toMatchObject({
      code: 'nothing_voided',
    });
  });
});
