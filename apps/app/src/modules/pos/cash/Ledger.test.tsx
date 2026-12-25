import { type CashMovement, centavos } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import { Ledger } from './Ledger';

const receipt = (n: number): CashMovement => ({
  id: `00000000-0000-4000-8000-00000000080${String(n)}`,
  shift_id: '00000000-0000-4000-8000-000000000701',
  kind: 'cash_in',
  amount: centavos(3500),
  reason_code: 'waiter_hand_in',
  created_at: '2026-12-13T18:00:00Z',
  created_by: '00000000-0000-4000-8000-000000000301',
  device_id: '00000000-0000-4000-8000-000000000900',
  flags: [],
});

describe('Caja’s list of movements (#1513)', () => {
  it('marks a movement the server refused and offers no correction for it', () => {
    const [refused, kept] = [receipt(1), receipt(2)];
    const html = renderToStaticMarkup(
      <Ledger
        desk={{
          movements: [refused, kept],
          receivedTwice: new Set(),
          refused: new Set([refused.id]),
        }}
        labelOf={(code) => code}
        onCorrect={() => undefined}
      />,
    );
    const rows = html.split('data-testid="cash-row"').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('data-testid="cash-refused"');
    expect(rows[0]).toContain(S.pos.cash.movementRefused);
    expect(rows[0]).not.toContain(S.pos.cash.correct);
    expect(rows[1]).not.toContain('data-testid="cash-refused"');
    expect(rows[1]).toContain(S.pos.cash.correct);
  });
});
