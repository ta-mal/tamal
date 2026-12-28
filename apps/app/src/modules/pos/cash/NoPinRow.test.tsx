import type { PosStaff } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NoPinNote } from './NoPinRow';

/**
 * #1884 (proposed, recommended default, waiter loop r63): a manager's Caja lists the people on
 * the tablet's list with no PIN, "Sin PIN, no puede entrar", and says what to do. Never a PIN,
 * a verifier or anybody the tablet does not hold; only a manager is shown it.
 */
const VERIFIER = { digits: 4, iterations: 1, salt_b64: 'SALTSALT', hash_b64: 'HASHHASH' };
const person = (name: string, over: Partial<PosStaff> = {}): PosStaff => ({
  id: `id-${name}`,
  display_name: name,
  role: 'waiter',
  permissions: [],
  is_active: true,
  pin: VERIFIER,
  ...over,
});
const text = (markup: string) => markup.replace(/<[^>]+>/g, '');

describe('the manager line for people with no PIN (#1884)', () => {
  const staff = [person('Beto'), person('Pepe', { pin: null })];

  it('names the person and says they cannot sign in', () => {
    const markup = renderToStaticMarkup(<NoPinNote staff={staff} allowed />);
    expect(text(markup)).toBe(
      'Sin PIN, no puede entrar: Pepe. Un gerente le pone el PIN en Personal.',
    );
    expect(markup).toContain('data-testid="cash-no-pin"');
  });

  it('shows nothing to who is not told, nor when everybody has a PIN', () => {
    expect(renderToStaticMarkup(<NoPinNote staff={staff} allowed={false} />)).toBe('');
    expect(renderToStaticMarkup(<NoPinNote staff={[person('Beto')]} allowed />)).toBe('');
    expect(renderToStaticMarkup(<NoPinNote staff={null} allowed />)).toBe('');
  });

  it('never prints a verifier, and names only the people it was given', () => {
    const markup = renderToStaticMarkup(
      <NoPinNote staff={[person('Pepe', { pin: null }), person('Beto')]} allowed />,
    );
    expect(markup).not.toContain('SALTSALT');
    expect(markup).not.toContain('HASHHASH');
    expect(markup).not.toContain('Beto');
  });
});
