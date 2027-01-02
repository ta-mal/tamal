import { afterEach, describe, expect, it } from 'vitest';
import { forgetKeptArea, keepArea, keptArea } from './areaKept';

/** TM-2253: the area chip lasts while the same person stays signed in on the tablet. */
describe('the area chosen on Mesas is kept for the same sign-in', () => {
  afterEach(forgetKeptArea);

  it('comes back for the same person in the same sign-in', () => {
    keepArea('ana', 's1', 'barra');
    expect(keptArea('ana', 's1')).toBe('barra');
  });

  it('is gone when someone else signs in', () => {
    keepArea('ana', 's1', 'barra');
    expect(keptArea('beto', 's2')).toBeNull();
    // and Ana does not get it back later either
    expect(keptArea('ana', 's1')).toBe('barra');
    keepArea('beto', 's2', 'patio');
    expect(keptArea('ana', 's1')).toBeNull();
  });

  it('is gone when the same person signs in again', () => {
    keepArea('ana', 's1', 'barra');
    expect(keptArea('ana', 's3')).toBeNull();
  });

  it('"Todas las áreas" forgets it', () => {
    keepArea('ana', 's1', 'barra');
    keepArea('ana', 's1', null);
    expect(keptArea('ana', 's1')).toBeNull();
  });

  it('keeps nothing when nobody is signed in', () => {
    keepArea(null, null, 'barra');
    expect(keptArea(null, null)).toBeNull();
  });
});
