import type { Order } from '@tamal/api-client';
import { PosError, uuidv7 } from '@tamal/pos-documents';
import { firstRow, type Reader, tags, type Tx } from './core';
import { putState, stored } from './rows';

/**
 * Who this device is to the server: an id it makes once and keeps (it is the `device_id` of
 * the pairing request and of every fact the device writes), and the short prefix the server
 * gave it when it was paired, which starts every folio it issues (`B-0017`).
 *
 * Both live in the local database, with the folio counter, and outlive a new snapshot: a
 * device that forgot its counter would repeat a folio.
 */
export interface DeviceIdentity {
  deviceId: string;
  /** Null until the device is paired (#141). Without it the device cannot open an order. */
  folioPrefix: string | null;
}

export async function readDevice(db: Reader): Promise<DeviceIdentity | null> {
  const row = await firstRow(db, `SELECT value FROM local_state WHERE key = 'device'`);
  return row === undefined ? null : stored('device', row.value);
}

/** The device's identity, made now if this is the first time anything asks. */
export async function ensureDevice(tx: Tx): Promise<DeviceIdentity> {
  const known = await readDevice(tx);
  if (known !== null) return known;
  const made: DeviceIdentity = { deviceId: uuidv7(tx.nowMs), folioPrefix: null };
  tx.add(putState('device', JSON.stringify(made)));
  tx.touch(tags.state);
  return made;
}

const PREFIX = /^[A-Za-z0-9]{1,8}$/;

export async function setFolioPrefix(tx: Tx, folioPrefix: string): Promise<DeviceIdentity> {
  if (!PREFIX.test(folioPrefix)) {
    throw new PosError('invalid', `not a folio prefix: ${folioPrefix}`);
  }
  const device = { ...(await ensureDevice(tx)), folioPrefix };
  tx.add(putState('device', JSON.stringify(device)));
  tx.touch(tags.state);
  return device;
}

async function folioCounter(db: Reader): Promise<number> {
  const row = await firstRow(db, `SELECT value FROM local_state WHERE key = 'folio_counter'`);
  const counter = Number(row?.value ?? 0);
  return Number.isSafeInteger(counter) && counter > 0 ? counter : 0;
}

function folioOf(prefix: string, counter: number): string {
  return `${prefix}-${String(counter).padStart(4, '0')}`;
}

/**
 * The device's next folio. The counter moves in the same transaction as the order that takes
 * the number, so a number is never given twice and never skipped by a failed save.
 */
export async function nextFolio(tx: Tx, device: DeviceIdentity): Promise<string> {
  if (device.folioPrefix === null) {
    throw new PosError('device_not_ready', 'the device has no folio prefix: pair it first');
  }
  const counter = (await folioCounter(tx)) + 1;
  tx.add(putState('folio_counter', String(counter)));
  return folioOf(device.folioPrefix, counter);
}

/**
 * A device that lost its database and was paired again starts counting from what the server
 * still shows of its own orders, instead of from 1: the counter never stays below a folio of
 * this device that a snapshot or a pull brings back.
 */
export async function keepCounterAbove(
  tx: Tx,
  device: DeviceIdentity | null,
  orders: readonly Order[],
): Promise<void> {
  if (device?.folioPrefix == null) return;
  const start = `${device.folioPrefix}-`;
  let highest = 0;
  for (const order of orders) {
    if (order.device_id !== device.deviceId || !order.folio.startsWith(start)) continue;
    const digits = order.folio.slice(start.length);
    if (/^\d{1,15}$/.test(digits)) highest = Math.max(highest, Number(digits));
  }
  if (highest > (await folioCounter(tx))) tx.add(putState('folio_counter', String(highest)));
}
