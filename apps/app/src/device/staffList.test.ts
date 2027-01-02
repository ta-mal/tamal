import { describe, expect, it } from 'vitest';
import type { PosStaff } from '@tamal/api-client';
import { MemoryKeyValue } from './store';
import { accessChanged, accessLost, mergeStaff } from './staffList';
import { Tablet } from './tablet';

/**
 * #1764 ("personal-al-momento"): the tablet's staff list (with each person's PIN verifier, the
 * only copy the tablet keeps) follows what the sync brings, fact by fact: a person by id, added
 * or replaced whole, and a deleted id taken away. A whole list (a download) and a few people (a
 * pull) never undo a newer one: the server's clock of each decides.
 */

const VERIFIER = { salt_b64: 'c2FsdA', hash_b64: 'aGFzaA', iterations: 1, digits: 4 };
const person = (id: string, name: string, more: Partial<PosStaff> = {}): PosStaff => ({
  id,
  display_name: name,
  role: 'waiter',
  permissions: ['pos.sell'],
  is_active: true,
  pin: VERIFIER,
  ...more,
});
const ANA = person('p-ana', 'Ana');
const BETO = person('p-beto', 'Beto', { role: 'cashier' });
const PEPE = person('p-pepe', 'Pepe');
const T1 = '2026-12-27T18:00:00.000Z';
const T2 = '2026-12-27T18:00:05.000Z';
const PAIRED = {
  deviceId: 'dev-1',
  name: 'Mesas',
  folioPrefix: 'A',
  tenant: { id: 't1', name: 'Taquería' },
  location: { id: 'l1', name: 'Centro' },
};
/** The location the tablet is paired to: what each download and pull here was asked for. */
const L1 = 'l1';

/** A tablet that is paired: a staff list is kept only then. */
async function pairedTablet(kv = new MemoryKeyValue()): Promise<Tablet> {
  await kv.set('paired', PAIRED);
  return new Tablet(kv);
}

describe('merging what a pull says about the staff (#1764)', () => {
  it('adds a new person after the others', () => {
    expect(mergeStaff([ANA, BETO], [PEPE], [])).toEqual([ANA, BETO, PEPE]);
  });

  it('replaces a person by id, in place, with what the server sent', () => {
    const renamed = { ...ANA, display_name: 'Ana María' };
    expect(mergeStaff([ANA, BETO], [renamed], [])).toEqual([renamed, BETO]);
  });

  it('takes a deleted id away, and a deletion wins over an upsert of the same page', () => {
    expect(mergeStaff([ANA, BETO], [], ['p-ana'])).toEqual([BETO]);
    expect(mergeStaff([ANA, BETO], [PEPE], ['p-pepe'])).toEqual([ANA, BETO]);
  });

  it('keeps one copy of a person sent twice, the last', () => {
    const later = { ...PEPE, display_name: 'José' };
    expect(mergeStaff([ANA], [PEPE, later], [])).toEqual([ANA, later]);
  });

  it('gives the same list for the same facts, whatever was there', () => {
    const once = mergeStaff([ANA, BETO], [PEPE], ['p-beto']);
    expect(mergeStaff(once, [PEPE], ['p-beto'])).toEqual(once);
  });
});

describe('the tablet keeps the newest staff list (#1764)', () => {
  it('merges a pull into the list kept, and says whether it changed', async () => {
    const tablet = await pairedTablet();
    await tablet.saveStaff([ANA, BETO], T1);
    expect(await tablet.mergeStaff([PEPE], ['p-beto'], T2, L1)).toBe(true);
    expect(await tablet.loadStaff()).toEqual({ staff: [ANA, PEPE], savedAt: T2 });
    expect(await tablet.mergeStaff([PEPE], ['p-beto'], T2, L1)).toBe(false);
  });

  it('merges nothing into no list: the download brings the whole of it', async () => {
    const tablet = await pairedTablet();
    expect(await tablet.mergeStaff([PEPE], [], T2, L1)).toBe(false);
    expect(await tablet.loadStaff()).toBeNull();
  });

  it('never lets an older download undo a newer pull', async () => {
    const tablet = await pairedTablet();
    await tablet.saveStaff([ANA, BETO], T1);
    await tablet.mergeStaff([], ['p-ana'], T2, L1);
    // a download generated before Ana left answers late
    expect(await tablet.replaceStaff([ANA, BETO], T1, L1)).toBe(false);
    expect((await tablet.loadStaff())?.staff).toEqual([BETO]);
    // one generated after it is the whole truth
    expect(await tablet.replaceStaff([BETO, PEPE], T2, L1)).toBe(true);
    expect((await tablet.loadStaff())?.staff).toEqual([BETO, PEPE]);
  });

  it('never lets an older pull undo a newer download', async () => {
    const tablet = await pairedTablet();
    await tablet.replaceStaff([BETO], T2, L1);
    expect(await tablet.mergeStaff([ANA], [], T1, L1)).toBe(false);
    expect((await tablet.loadStaff())?.staff).toEqual([BETO]);
  });

  it('two tabs merging at once both land', async () => {
    const kv = new MemoryKeyValue();
    const [a, b] = [await pairedTablet(kv), new Tablet(kv)];
    await a.saveStaff([ANA], T1);
    await Promise.all([a.mergeStaff([PEPE], [], T2, L1), b.mergeStaff([BETO], [], T2, L1)]);
    const ids = (await a.loadStaff())?.staff.map((p) => p.id);
    expect(ids?.sort()).toEqual(['p-ana', 'p-beto', 'p-pepe']);
  });

  it('a download that answers after the tablet was un-paired saves nothing', async () => {
    const tablet = await pairedTablet();
    await tablet.replaceStaff([ANA], T1, L1);
    await tablet.forget('revoked');
    expect(await tablet.replaceStaff([ANA, PEPE], T2, L1)).toBe(false);
    expect(await tablet.mergeStaff([PEPE], [], T2, L1)).toBe(false);
    expect(await tablet.loadStaff()).toBeNull();
  });

  // #1768: un-paired and paired to another location while a download was on its way
  it("never saves a list asked for another pairing's location", async () => {
    const kv = new MemoryKeyValue();
    const tablet = await pairedTablet(kv);
    await tablet.replaceStaff([ANA], T1, L1);
    await tablet.forget('revoked');
    await kv.set('paired', { ...PAIRED, location: { id: 'l2', name: 'Norte' } });
    expect(await tablet.replaceStaff([ANA, PEPE], T2, L1)).toBe(false);
    expect(await tablet.loadStaff()).toBeNull();
    expect(await tablet.replaceStaff([BETO], T1, 'l2')).toBe(true);
    expect(await tablet.mergeStaff([PEPE], [], T2, L1)).toBe(false);
    expect((await tablet.loadStaff())?.staff).toEqual([BETO]);
    expect(await tablet.mergeStaff([PEPE], [], T2, 'l2')).toBe(true);
  });
});

describe('who lost their access by the list the tablet keeps (#1768)', () => {
  it('a person still on the list, active, keeps it', () => {
    expect(accessLost([ANA, PEPE], 'p-pepe')).toBe(false);
  });

  it('a person given up (gone from the list) or marked inactive lost it', () => {
    expect(accessLost([ANA], 'p-pepe')).toBe(true);
    expect(accessLost([ANA, { ...PEPE, is_active: false }], 'p-pepe')).toBe(true);
    expect(accessLost([], 'p-pepe')).toBe(true);
  });

  it('no list known says nothing', () => {
    expect(accessLost(null, 'p-pepe')).toBe(false);
  });

  it('a pull that gives the person up takes their access within that one sync', async () => {
    const tablet = await pairedTablet();
    await tablet.replaceStaff([ANA, PEPE], T1, L1);
    expect(accessLost((await tablet.loadStaff())?.staff ?? null, 'p-pepe')).toBe(false);
    await tablet.mergeStaff([], ['p-pepe'], T2, L1);
    expect(accessLost((await tablet.loadStaff())?.staff ?? null, 'p-pepe')).toBe(true);
    expect(accessLost((await tablet.loadStaff())?.staff ?? null, 'p-ana')).toBe(false);
  });
});

describe('whose powers changed while signed in (TM-2312)', () => {
  const MANAGER = ['pos.discount', 'pos.kitchen', 'pos.pay', 'pos.sell', 'pos.void'] as const;
  const RENE = person('p-rene', 'Rene', { role: 'manager', permissions: [...MANAGER] });
  const OMAR = person('p-omar', 'Omar');

  it('a manager demoted to waiter, or a waiter moved to the kitchen, has other powers', () => {
    expect(accessChanged([ANA, { ...RENE, role: 'waiter', permissions: ['pos.sell'] }], RENE)).toBe(
      true,
    );
    const cook = { ...OMAR, role: 'kitchen' as const, permissions: ['pos.kitchen' as const] };
    expect(accessChanged([ANA, cook], OMAR)).toBe(true);
  });

  it('a permission added or taken away with the same role counts too', () => {
    expect(accessChanged([{ ...OMAR, permissions: ['pos.sell', 'pos.pay'] }], OMAR)).toBe(true);
    expect(accessChanged([{ ...RENE, permissions: ['pos.sell'] }], RENE)).toBe(true);
    expect(accessChanged([{ ...OMAR, role: 'cashier' }], OMAR)).toBe(true);
  });

  it('an edit that leaves the powers alone does not: a new name, a new PIN, the same list in another order', () => {
    const renamed = { ...RENE, display_name: 'René', permissions: [...MANAGER].reverse() };
    expect(accessChanged([ANA, renamed], RENE)).toBe(false);
    const newPin = { ...OMAR, pin: { ...VERIFIER, salt_b64: 'b3Rybw' } };
    expect(accessChanged([newPin], OMAR)).toBe(false);
    expect(accessChanged([ANA, OMAR], OMAR)).toBe(false);
  });

  it('no list known, or a person gone or inactive (that is #1768), says nothing here', () => {
    expect(accessChanged(null, OMAR)).toBe(false);
    expect(accessChanged([ANA], OMAR)).toBe(false);
    expect(accessChanged([{ ...OMAR, is_active: false, role: 'kitchen' }], OMAR)).toBe(false);
  });

  it('a pull that demotes the person signed in changes their powers within that one sync', async () => {
    const tablet = await pairedTablet();
    await tablet.replaceStaff([ANA, RENE], T1, L1);
    expect(accessChanged((await tablet.loadStaff())?.staff ?? null, RENE)).toBe(false);
    const demoted = { ...RENE, role: 'waiter' as const, permissions: ['pos.sell' as const] };
    await tablet.mergeStaff([demoted], [], T2, L1);
    expect(accessChanged((await tablet.loadStaff())?.staff ?? null, RENE)).toBe(true);
    expect(accessChanged((await tablet.loadStaff())?.staff ?? null, ANA)).toBe(false);
  });
});
