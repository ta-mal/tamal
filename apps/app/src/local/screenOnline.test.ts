import { describe, expect, it } from 'vitest';
import { pushesGoThrough } from './screenOnline';
import type { SyncState } from './sync';

/** TM-2116: a send reaches a Cocina screen only when the tablet's pushes go through. */
describe('pushesGoThrough', () => {
  const ok = {
    active: true,
    problem: null,
    outbox: { problem: null },
  } as unknown as SyncState;

  it('a tablet in step with the server', () => {
    expect(pushesGoThrough(ok, null)).toBe(true);
  });

  it('no network, or no server', () => {
    expect(pushesGoThrough(ok, 'network')).toBe(false);
    expect(pushesGoThrough(ok, 'server')).toBe(false);
  });

  it('a push the server keeps failing leaves the sale here: not reached', () => {
    const failing = { ...ok, outbox: { problem: 'failed' } } as unknown as SyncState;
    expect(pushesGoThrough(failing, null)).toBe(false);
  });

  it('a sync in trouble, or not paired', () => {
    expect(pushesGoThrough({ ...ok, problem: 'upgradeRequired' }, null)).toBe(false);
    expect(pushesGoThrough({ ...ok, active: false }, null)).toBe(false);
  });
});
