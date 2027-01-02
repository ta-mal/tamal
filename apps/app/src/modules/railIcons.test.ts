import { ROLE_PERMISSIONS, ROLES } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { destinationsFor, posOnly } from './access';

/**
 * TM-2355: the tablet's icon rail and the phone bar show the places of the point of sale by
 * shape, so two places never share one (Mi turno and Cocina both drew the clock). A person
 * reads the rail from the side of the eye while carrying plates: one shape, one place.
 */
describe('the POS icon rail and phone bar', () => {
  it.each(ROLES)('gives every place of %s its own icon', (role) => {
    const places = destinationsFor(posOnly(ROLE_PERMISSIONS[role])).filter(
      (d) => d.group === 'pos',
    );
    const byIcon = new Map<string, string[]>();
    for (const place of places) {
      byIcon.set(place.icon, [...(byIcon.get(place.icon) ?? []), place.key]);
    }
    const shared = [...byIcon.entries()].filter(([, keys]) => keys.length > 1);
    expect(shared).toEqual([]);
  });

  it('keeps the clock for Mi turno and draws Cocina with another icon', () => {
    const places = destinationsFor(ROLE_PERMISSIONS.owner);
    expect(places.find((d) => d.key === 'pos.mine')?.icon).toBe('clock');
    const kitchen = places.find((d) => d.key === 'kitchen.screen');
    expect(kitchen?.icon).toBeDefined();
    expect(kitchen?.icon).not.toBe('clock');
  });
});
