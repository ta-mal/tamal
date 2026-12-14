import { describe, expect, it } from 'vitest';
import type { LocalDb } from '../db/types';
import { cachedOpener } from './opener';

/** A database that remembers which open it came from, and the crash callback it was given. */
function opens() {
  const made: { db: LocalDb; crash: () => void }[] = [];
  let failNext = false;
  const open = (onCrash: () => void): Promise<LocalDb> => {
    if (failNext) {
      failNext = false;
      return Promise.reject(new Error('will not open'));
    }
    const db = { engine: `db ${String(made.length)}` } as LocalDb;
    made.push({ db, crash: onCrash });
    return Promise.resolve(db);
  };
  return {
    open,
    made,
    failOnce: () => {
      failNext = true;
    },
  };
}

describe('the one local database (#675)', () => {
  it('opens once and hands everyone the same database', async () => {
    const o = opens();
    const localDb = cachedOpener(o.open);
    const [a, b] = await Promise.all([localDb(), localDb()]);
    expect(a).toBe(b);
    expect(o.made).toHaveLength(1);
  });

  it('an open that failed is tried again at the next need', async () => {
    const o = opens();
    const localDb = cachedOpener(o.open);
    o.failOnce();
    await expect(localDb()).rejects.toThrow('will not open');
    expect((await localDb()).engine).toBe('db 0');
  });

  it('after its worker crashed, the next need opens it again', async () => {
    const o = opens();
    const localDb = cachedOpener(o.open);
    const first = await localDb();
    o.made[0]?.crash();
    const second = await localDb();
    expect(second).not.toBe(first);
    expect(o.made).toHaveLength(2);
  });

  it('a late crash of an old database leaves the new one alone', async () => {
    const o = opens();
    const localDb = cachedOpener(o.open);
    await localDb();
    o.made[0]?.crash();
    const second = await localDb();
    o.made[0]?.crash();
    expect(await localDb()).toBe(second);
  });
});
