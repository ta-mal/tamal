import { describe, expect, it } from 'vitest';
import { appOrderName, appsFor, DELIVERY_APPS, deliveryAppOf } from './deliveryApps';

/**
 * #1888 (proposed, recommended default, waiter loop r64): a Rappi, Uber Eats or DiDi order at
 * the counter is named with one chip, and its name says which app pays it.
 */
describe('the delivery apps of a counter or take-out order (#1888)', () => {
  it('offers Rappi, Uber Eats and DiDi on a counter or take-out order, none at a table', () => {
    expect(DELIVERY_APPS).toEqual(['Rappi', 'Uber Eats', 'DiDi']);
    expect(appsFor('counter')).toEqual(['Rappi', 'Uber Eats', 'DiDi']);
    expect(appsFor('takeout')).toEqual(['Rappi', 'Uber Eats', 'DiDi']);
    expect(appsFor('dine_in')).toEqual([]);
  });

  it('a chip names the order with the app, and the order number after it when given', () => {
    expect(appOrderName('Rappi', '4821')).toBe('Rappi 4821');
    expect(appOrderName('Uber Eats', '  A7B3 ')).toBe('Uber Eats A7B3');
    expect(appOrderName('DiDi', '')).toBe('DiDi');
    expect(appOrderName('DiDi', '   ')).toBe('DiDi');
    // The name keeps to its 40 letters: the number is cut, never the app.
    expect(appOrderName('Uber Eats', '9'.repeat(60))).toHaveLength(40);
  });

  it('reads the app back from a name or a payment, whatever its case or spaces', () => {
    expect(deliveryAppOf('Rappi 4821')).toBe('Rappi');
    expect(deliveryAppOf('rappi')).toBe('Rappi');
    expect(deliveryAppOf('  UBER   eats  12 ')).toBe('Uber Eats');
    expect(deliveryAppOf('DiDi Food 77')).toBe('DiDi');
    expect(deliveryAppOf('Rappi#4821')).toBe('Rappi');
    expect(deliveryAppOf('Rappi-4821')).toBe('Rappi');
  });

  it('a name that only looks like an app is no app order', () => {
    expect(deliveryAppOf('Rappidito')).toBeNull();
    expect(deliveryAppOf('Ana')).toBeNull();
    expect(deliveryAppOf('Barra 1')).toBeNull();
    expect(deliveryAppOf('Uber')).toBeNull();
    expect(deliveryAppOf('')).toBeNull();
    expect(deliveryAppOf(null)).toBeNull();
    expect(deliveryAppOf(undefined)).toBeNull();
  });
});
