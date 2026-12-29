import { describe, expect, it } from 'vitest';
import { signInFields } from '../manager/signInFields';
import { afterReset } from './afterReset';

// #1990 review round 2: what the lock screen does once a new PIN is saved, and what the manager's
// sign-in on a shared tablet asks of the browser.

describe('after a new PIN is saved on the tablet (#1990)', () => {
  it('with the list fetched again, picks the person and says they can sign in', () => {
    expect(afterReset('ok', 'p-1', 'Laura')).toEqual({
      pick: 'p-1',
      note: 'Listo. Laura ya puede entrar con su PIN nuevo.',
    });
  });

  it('with the list not fetched, opens no pad (the old PIN would check) and says to refresh', () => {
    for (const got of ['failed', 'skipped'] as const) {
      expect(afterReset(got, 'p-1', 'Laura')).toEqual({
        pick: null,
        note: 'PIN nuevo de Laura guardado, pero esta tablet no pudo actualizar la lista. Revisa el internet y toca «¿No apareces? Actualizar».',
      });
    }
  });
});

describe("the manager's sign-in fields (#1990)", () => {
  it('on a shared tablet, asks the browser and password managers not to fill in or keep them', () => {
    const { form, email, password } = signInFields(true);
    expect(form.autoComplete).toBe('off');
    expect(email).toMatchObject({
      autoComplete: 'off',
      'data-1p-ignore': '',
      'data-lpignore': 'true',
    });
    expect(password).toMatchObject({
      autoComplete: 'one-time-code',
      'data-1p-ignore': '',
      'data-lpignore': 'true',
    });
  });

  it("on the manager's own device, keeps the usual sign-in hints", () => {
    const { form, email, password } = signInFields(false);
    expect(form.autoComplete).toBeUndefined();
    expect(email).toEqual({ autoComplete: 'username' });
    expect(password).toEqual({ autoComplete: 'current-password' });
  });
});
