import type { PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { hiddenForNoPin, noPinHint, noPinText, staffWithoutPin } from './staffToday';

/**
 * #1884 (proposed, recommended default, waiter loop r63): a person added with no PIN never shows
 * on "¿Quién eres?", so the tablet says so: a manager's Caja lists them ("Sin PIN, no puede
 * entrar"), and "Actualizar" counts them. The tablet holds the location's own people only
 * (`PosStaff`, with a verifier or none); a PIN itself is never in what these functions read.
 */
const VERIFIER = { digits: 4, iterations: 1, salt_b64: 's', hash_b64: 'h' };

function person(name: string, over: Partial<PosStaff> = {}): PosStaff {
  return {
    id: `id-${name}`,
    display_name: name,
    role: 'waiter',
    permissions: [],
    is_active: true,
    pin: VERIFIER,
    ...over,
  };
}

describe('who cannot sign in for lack of a PIN (#1884)', () => {
  const team = [
    person('Beto'),
    person('Pepe', { pin: null }),
    person('Ana', { pin: null }),
    person('Chuy', { pin: null, is_active: false }),
  ];

  it('lists the active people with no PIN, by name', () => {
    expect(staffWithoutPin(team)).toEqual(['Ana', 'Pepe']);
  });

  it('lists nobody for a team that all has a PIN, or no list yet', () => {
    expect(staffWithoutPin([person('Beto')])).toEqual([]);
    expect(staffWithoutPin(null)).toEqual([]);
    expect(staffWithoutPin(undefined)).toEqual([]);
  });

  it('counts the same people', () => {
    expect(hiddenForNoPin(team)).toBe(2);
    expect(hiddenForNoPin(null)).toBe(0);
  });

  it('says it for one person and for several', () => {
    expect(noPinText(['Pepe'])).toBe('Sin PIN, no puede entrar: Pepe');
    expect(noPinText(['Ana', 'Pepe'])).toBe('Sin PIN, no pueden entrar: Ana, Pepe');
    expect(noPinText([])).toBeNull();
    expect(noPinHint(1)).toBe('Un gerente le pone el PIN en Personal.');
    expect(noPinHint(2)).toBe('Un gerente les pone el PIN en Personal.');
  });

  it('never carries a PIN or its verifier into the words', () => {
    const words = [noPinText(staffWithoutPin(team)), noPinHint(2)].join(' ');
    expect(words).not.toMatch(/\d/);
    expect(words).not.toContain('salt');
    expect(words).not.toContain('hash');
  });
});
