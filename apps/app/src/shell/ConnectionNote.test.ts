import { describe, expect, it } from 'vitest';
import { tabletChip } from './ConnectionNote';

/**
 * TM-1568 (design 9: one sync chip): on Mesas the greeting showed "Sin internet: la tablet sigue
 * funcionando." next to the sync chip's "Sin internet · se guarda aquí". While the sync chip says
 * it, the connection chip steps aside; it still speaks when the sync chip says something else.
 */
describe("the tablet's connection chip", () => {
  it('no network and the sync chip says "Sin internet": only the sync chip', () => {
    expect(tabletChip({ network: 'offline', api: 'unknown' }, 'offline')).toBeNull();
  });

  it('the server does not answer and the sync chip says "Sin internet": only the sync chip', () => {
    expect(tabletChip({ network: 'online', api: 'unreachable' }, 'offline')).toBeNull();
  });

  it('no network while the sync chip says the app is too old: both are said', () => {
    expect(tabletChip({ network: 'offline', api: 'unknown' }, 'update')).toBe('offline');
  });

  it('not paired yet (no sync chip): it says there is no internet', () => {
    expect(tabletChip({ network: 'offline', api: 'unknown' }, 'off')).toBe('offline');
  });

  it('the server answered: "Con internet", as before', () => {
    expect(tabletChip({ network: 'online', api: 'reachable' }, 'upToDate')).toBe('online');
  });

  it('nothing asked yet: nothing', () => {
    expect(tabletChip({ network: 'online', api: 'unknown' }, 'syncing')).toBeNull();
  });
});
