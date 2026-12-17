import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { isHeld } from '../../../local/shiftRules';
import { S } from '../../../strings';
import { HeldNote } from './HeldNote';

describe('the held notice on the closed shift (#175)', () => {
  it('knows a shift is held only by its sync_conflict flag', () => {
    expect(isHeld({ flags: ['sync_conflict'] })).toBe(true);
    expect(isHeld({ flags: ['identity_unverified'] })).toBe(false);
    expect(isHeld({ flags: [] })).toBe(false);
    expect(isHeld({})).toBe(false);
    expect(isHeld(null)).toBe(false);
  });

  it('tells the cashier a held shift waits for a manager, and says nothing otherwise', () => {
    const held = renderToStaticMarkup(<HeldNote held />);
    expect(held).toContain('data-testid="cash-held"');
    expect(held).toContain(S.pos.cash.closedHeld);
    expect(held).toContain('role="status"');
    expect(renderToStaticMarkup(<HeldNote held={false} />)).toBe('');
  });
});
