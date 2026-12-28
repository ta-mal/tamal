import { describe, expect, it } from 'vitest';
import {
  appNumberMax,
  appNumberText,
  appOrderName,
  appsFor,
  DELIVERY_APPS,
  deliveryAppOf,
} from './deliveryApps';
import { otherReference } from './paymentDocs';

/**
 * #1888 (proposed, recommended default, waiter loop r64): a Rappi, Uber Eats or DiDi Food order
 * at the counter is named with one chip, and its name says which app pays it.
 */
describe('the delivery apps of a counter or take-out order (#1888)', () => {
  it('offers Rappi, Uber Eats and DiDi Food on a counter or take-out order, none at a table', () => {
    expect(DELIVERY_APPS).toEqual(['Rappi', 'Uber Eats', 'DiDi Food']);
    expect(appsFor('counter')).toEqual(DELIVERY_APPS);
    expect(appsFor('takeout')).toEqual(DELIVERY_APPS);
    expect(appsFor('dine_in')).toEqual([]);
  });

  it('a chip names the order with the app, and the order number after it when given', () => {
    expect(appOrderName('Rappi', '4821')).toBe('Rappi 4821');
    expect(appOrderName('Uber Eats', '  A7B3 ')).toBe('Uber Eats A7B3');
    expect(appOrderName('DiDi Food', '')).toBe('DiDi Food');
    expect(appOrderName('DiDi Food', '   ')).toBe('DiDi Food');
    // The name keeps to its 40 letters: the number is cut, never the app.
    expect(appOrderName('Uber Eats', '9'.repeat(60))).toHaveLength(40);
  });

  it('reads the app back from a name or a payment, spelled as the chip writes it', () => {
    expect(deliveryAppOf('Rappi 4821')).toBe('Rappi');
    expect(deliveryAppOf('Rappi')).toBe('Rappi');
    expect(deliveryAppOf('  Uber   Eats  12 ')).toBe('Uber Eats');
    expect(deliveryAppOf('DiDi Food 77')).toBe('DiDi Food');
    expect(deliveryAppOf('Rappi#4821')).toBe('Rappi');
    expect(deliveryAppOf('Rappi-4821')).toBe('Rappi');
  });

  it('a guest named by hand like an app is no app order (skeptic review R1)', () => {
    expect(deliveryAppOf('Didi')).toBeNull();
    expect(deliveryAppOf('didi')).toBeNull();
    expect(deliveryAppOf('DiDi')).toBeNull();
    expect(deliveryAppOf('rappi 12')).toBeNull();
    expect(deliveryAppOf('UBER EATS')).toBeNull();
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

  it('the number field keeps only what the payment reference takes (security review R1)', () => {
    expect(appNumberMax('Rappi')).toBe(24);
    expect(appNumberMax('DiDi Food')).toBe(20);
    expect(appNumberText('Rappi', '#4821')).toBe('4821');
    expect(appNumberText('Rappi', 'A-12.3 (Juan)')).toBe('A-12.3 Juan');
    expect(appNumberText('Uber Eats', 'A'.repeat(40))).toHaveLength(20);
    // whatever is typed, the full name stays a reference "Otro" keeps, number included
    // 13 digits or more would make "Otro" refuse it: the 13th is never kept (security review R2)
    expect(appNumberText('Rappi', '1234567890123')).toBe('123456789012');
    for (const typed of ['#4821', 'A-12.3 (Juan)', 'x'.repeat(40), '1234 5678 9012 3456']) {
      for (const app of DELIVERY_APPS) {
        const name = appOrderName(app, appNumberText(app, typed));
        expect(otherReference(name)).toBe(name);
      }
    }
  });
});
