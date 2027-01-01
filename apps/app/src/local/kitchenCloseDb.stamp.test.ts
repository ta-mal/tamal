import type { KitchenMarkResult, KitchenStateRequest, PinSession } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { kitchenStatement, setKitchen } from './kitchenCloseDb';

// #1837: a person's change is stamped after the mark that stands, so a mark from a fast clock
// never makes a reopen (or any change) lose.

const NOW = Date.parse('2026-12-27T04:50:00.000Z');
const session = { started_at: '2026-12-27T04:00:00.000Z' } as unknown as PinSession;

async function stampOf(standing: string | null, state: 'open' | 'closed' | 'last_call') {
  const db = openTestDb();
  await migrate(db);
  if (standing !== null) {
    await db.batch([
      kitchenStatement({
        state: 'closed',
        changed_at: standing,
        minutes: null,
        closes_at: standing,
        ends_at: null,
        by: null,
      }),
    ]);
  }
  const sent: KitchenStateRequest[] = [];
  await setKitchen(
    db,
    (body) => {
      sent.push(body);
      return Promise.resolve({ state: body.state, applied: true } as unknown as KitchenMarkResult);
    },
    { state, ...(state === 'last_call' ? { minutes: 15 } : {}) },
    session,
    NOW,
  );
  return sent[0]?.changed_at;
}

describe('the clock a kitchen change is stamped with (#1837)', () => {
  it('is the estimated server now when no mark stands or the mark is older', async () => {
    expect(await stampOf(null, 'closed')).toBe('2026-12-27T04:50:00.000Z');
    expect(await stampOf('2026-12-27T04:40:00.000Z', 'open')).toBe('2026-12-27T04:50:00.000Z');
  });

  it('is one millisecond after a mark from a fast clock, for every kind of change', async () => {
    const fast = '2026-12-27T05:10:00.000Z';
    for (const state of ['open', 'closed', 'last_call'] as const) {
      expect(await stampOf(fast, state)).toBe('2026-12-27T05:10:00.001Z');
    }
  });

  it('is one millisecond after a mark of this very instant', async () => {
    expect(await stampOf('2026-12-27T04:50:00.000Z', 'open')).toBe('2026-12-27T04:50:00.001Z');
  });
});
