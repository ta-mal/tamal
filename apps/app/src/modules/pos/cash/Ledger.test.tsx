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
          staffNames: new Map(),
        }}
        labelOf={(code) => code}
        onCorrect={() => undefined}
        onRemoveTwice={() => Promise.resolve()}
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

  it('offers "Quitar de este cajón" only on a receipt another drawer also took (#1508)', () => {
    const [twice, once] = [receipt(1), receipt(2)];
    const html = renderToStaticMarkup(
      <Ledger
        desk={{
          movements: [twice, once],
          receivedTwice: new Set([twice.id]),
          refused: new Set(),
          staffNames: new Map(),
        }}
        labelOf={(code) => code}
        onCorrect={() => undefined}
        onRemoveTwice={() => Promise.resolve()}
      />,
    );
    const rows = html.split('data-testid="cash-row"').slice(1);
    expect(rows[0]).toContain(S.pos.cash.removeFromDrawer);
    expect(rows[1]).not.toContain(S.pos.cash.removeFromDrawer);
  });

  it('shows no amount and no correction on a drop it is told to hide (#1669)', () => {
    const drop = {
      ...receipt(1),
      kind: 'withdrawal' as const,
      amount: centavos(75000),
      note: 'eran 750',
    };
    const mine = { ...receipt(2), kind: 'withdrawal' as const, amount: centavos(50000) };
    const html = renderToStaticMarkup(
      <Ledger
        desk={{
          movements: [drop, mine],
          receivedTwice: new Set(),
          refused: new Set(),
          staffNames: new Map(),
        }}
        hidden={new Set([drop.id])}
        labelOf={(code) => code}
        onCorrect={() => undefined}
        onRemoveTwice={() => Promise.resolve()}
      />,
    );
    const rows = html.split('data-testid="cash-row"').slice(1);
    expect(rows[0]).not.toContain('$750.00');
    expect(rows[0]).not.toContain('eran 750');
    expect(rows[0]).toContain(S.pos.cash.dropAmountLater);
    expect(rows[0]).toContain('data-testid="cash-amount-hidden"');
    expect(rows[0]).not.toContain(S.pos.cash.correct);
    expect(rows[1]).toContain('$500.00');
    expect(rows[1]).toContain(S.pos.cash.correct);
    expect(rows[1]).not.toContain(S.pos.cash.dropAmountLater);
  });

  it('names the waiter whose cash a receipt took in (#1510)', () => {
    const named = { ...receipt(1), from_staff_id: '00000000-0000-4000-8000-000000000301' };
    const html = renderToStaticMarkup(
      <Ledger
        desk={{
          movements: [named],
          receivedTwice: new Set(),
          refused: new Set(),
          staffNames: new Map([[named.from_staff_id, 'Ana']]),
        }}
        labelOf={(code) => code}
        onCorrect={() => undefined}
        onRemoveTwice={() => Promise.resolve()}
      />,
    );
    expect(html).toContain(S.pos.cash.fromWaiter('Ana'));
  });

  it('says a correction of a tip payout does not count, and only on it (#1758)', () => {
    const payout = { ...receipt(1), kind: 'tip_payout' as const, reason_code: 'waiter_card_tips' };
    const fix = (n: number, aim: string): CashMovement => ({
      ...receipt(n),
      kind: 'correction',
      amount: centavos(8000),
      corrects_id: aim,
    });
    const other = receipt(4);
    const html = renderToStaticMarkup(
      <Ledger
        desk={{
          movements: [payout, fix(2, payout.id), other, fix(3, other.id)],
          receivedTwice: new Set(),
          refused: new Set(),
          staffNames: new Map(),
        }}
        labelOf={(code) => code}
        onCorrect={() => undefined}
        onRemoveTwice={() => Promise.resolve()}
      />,
    );
    const rows = html.split('data-testid="cash-row"').slice(1);
    expect(rows.map((r) => r.includes(S.pos.cash.payoutFixIgnored))).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });

  it('labels a correction as the drawer counts it: of a refused payout, of another drawer (#1760)', () => {
    // a payout the server refused is in no drawer, so a correction of it corrects nothing here:
    // it does not count, but not because a payout "is never corrected"
    const payout = { ...receipt(1), kind: 'tip_payout' as const, reason_code: 'waiter_card_tips' };
    const fix = (n: number, aim: string): CashMovement => ({
      ...receipt(n),
      kind: 'correction',
      amount: centavos(8000),
      corrects_id: aim,
    });
    const kept = { ...receipt(5), kind: 'tip_payout' as const, reason_code: 'waiter_card_tips' };
    const away = '00000000-0000-4000-8000-000000000899'; // another drawer's, not held here
    const html = renderToStaticMarkup(
      <Ledger
        desk={{
          movements: [payout, fix(2, payout.id), fix(3, away), kept, fix(6, kept.id)],
          receivedTwice: new Set(),
          refused: new Set([payout.id]),
          staffNames: new Map(),
        }}
        labelOf={(code) => code}
        onCorrect={() => undefined}
        onRemoveTwice={() => Promise.resolve()}
      />,
    );
    const rows = html.split('data-testid="cash-row"').slice(1);
    const label = (r: string) =>
      r.includes(S.pos.cash.payoutFixIgnored)
        ? 'payout'
        : r.includes(S.pos.cash.fixElsewhere)
          ? 'elsewhere'
          : r.includes(S.pos.cash.movementRefused)
            ? 'refused'
            : '';
    expect(rows.map(label)).toEqual(['refused', 'elsewhere', 'elsewhere', '', 'payout']);
  });

  it("reads each row's time as Caja's clock gives it: the server's, dated off today (#1776)", () => {
    const [yesterday, today] = [receipt(1), { ...receipt(2), created_at: '2026-12-27T14:00:00Z' }];
    // Caja's clock (`stampOnServer`): what the tablet stamped, on the server's clock and zone
    const stamps: Record<string, { date: string | null; time: string }> = {
      [yesterday.created_at]: { date: 'sáb 26 dic', time: '11:21 a. m.' },
      [today.created_at]: { date: null, time: '08:05 a. m.' },
    };
    const html = renderToStaticMarkup(
      <Ledger
        desk={{
          movements: [yesterday, today],
          receivedTwice: new Set(),
          refused: new Set(),
          staffNames: new Map(),
        }}
        labelOf={(code) => code}
        onCorrect={() => undefined}
        onRemoveTwice={() => Promise.resolve()}
        stampOf={(iso) => stamps[iso] ?? null}
      />,
    );
    const times = [
      ...html.matchAll(/<span class="cash-time">(.*?)<\/span><span class="cash-what">/g),
    ];
    expect(times.map((m) => m[1])).toEqual([
      '<span class="cash-date">sáb 26 dic</span> 11:21 a. m.',
      '08:05 a. m.',
    ]);
  });
});

describe('Caja lists the change corrections of the drawer (#1810)', () => {
  const desk = (changeFixes: { eventId: string; difference: number }[]) => ({
    movements: [],
    receivedTwice: new Set<string>(),
    refused: new Set<string>(),
    staffNames: new Map<string, string>(),
    changeFixes: changeFixes.map((f) => ({
      ...f,
      orderId: '00000000-0000-4000-8000-000000000005',
      folio: 'C-0001',
      at: '2026-12-13T18:00:00Z',
    })),
  });
  const html = (changeFixes: { eventId: string; difference: number }[]) =>
    renderToStaticMarkup(
      <Ledger
        desk={desk(changeFixes)}
        labelOf={(code) => code}
        onCorrect={() => undefined}
        onRemoveTwice={() => Promise.resolve()}
      />,
    );

  it('shows each one as a row with its folio and what it moved, and no "Corregir"', () => {
    const out = html([
      { eventId: 'e1', difference: 5000 },
      { eventId: 'e2', difference: -1000 },
    ]);
    const rows = out.split('data-testid="cash-fix-row"').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('Cambio corregido · C-0001 · +$50.00');
    expect(rows[1]).toContain('Cambio corregido · C-0001 · -$10.00');
    expect(out).not.toContain(S.pos.cash.correct);
    expect(out).not.toContain(S.pos.cash.noMovements);
  });

  it('says there is nothing yet when there is no movement and no correction', () => {
    expect(html([])).toContain(S.pos.cash.noMovements);
  });
});
