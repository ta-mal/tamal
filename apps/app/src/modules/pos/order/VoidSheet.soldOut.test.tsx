import type { MenuItem, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Authority } from '../../../pin/authority';
import { VoidSheet } from './VoidSheet';
import { markableOut, voidedSaid, voidPlan } from './voidSoldOut';

/**
 * TM-2330 (proposed, recommended default, waiter loop r170): on the void sheet, the reason
 * "Se acabó" brings a chip "Y marcar agotado", on by default, unless the dish is already agotado.
 * With it on, the one manager's PIN typed for the void also signs the mark, so the PIN is asked
 * even of a person who may void (decision D4: a manager's PIN for every sold-out mark). Off, the
 * void is as before.
 */
const authorityOf = (permissions: string[]) =>
  ({
    managers: [{ id: 'm1', display_name: 'Marisol', pin: { digits: 4 }, permissions }],
    reopeners: [],
    priceApprovers: [],
    cashApprovers: [],
    waitOf: () => Promise.resolve(0),
    ask: () => Promise.reject(new Error('not used')),
    waitOfAny: () => Promise.resolve(0),
    askAny: () => Promise.reject(new Error('not used')),
  }) as unknown as Authority;
const authority = authorityOf(['pos.void', 'pos.sold_out']);

const REASONS = [
  { code: 'wrong_item', label: 'Se capturó mal' },
  { code: 'out_of_stock', label: 'Se acabó' },
];

const html = (
  canVoid: boolean,
  offerSoldOut: boolean,
  preset?: { reasonCode: string; prepared: boolean },
  approvers: Authority = authority,
) =>
  renderToStaticMarkup(
    <VoidSheet
      line={{ id: 'l1', name: 'Gringa', qty: '1', menu_item_id: 'd1' } as OrderLine}
      authority={approvers}
      canVoid={canVoid}
      paid={false}
      reasons={REASONS}
      offerSoldOut={offerSoldOut}
      onConfirm={() => Promise.resolve()}
      onClose={() => undefined}
      preset={preset}
    />,
  );

const OUT = { reasonCode: 'out_of_stock', prepared: false };
const WRONG = { reasonCode: 'wrong_item', prepared: false };
const CHIP = 'data-testid="void-mark-out"';

describe('the plan of a void with "Se acabó" (TM-2330)', () => {
  it('shows the chip only for "Se acabó" on a dish still for sale', () => {
    expect(voidPlan(false, true, 'out_of_stock', true).chip).toBe(true);
    expect(voidPlan(false, true, 'wrong_item', true).chip).toBe(false);
    expect(voidPlan(false, true, null, true).chip).toBe(false);
    expect(voidPlan(false, false, 'out_of_stock', true).chip).toBe(false);
  });

  it('with the chip on, the void and the mark go together and a PIN is asked, even of a manager', () => {
    expect(voidPlan(true, true, 'out_of_stock', true)).toEqual({
      chip: true,
      pairs: true,
      own: false,
    });
    expect(voidPlan(false, true, 'out_of_stock', true).pairs).toBe(true);
  });

  it('with the chip off, or another reason, a manager voids on her own as before', () => {
    expect(voidPlan(true, true, 'out_of_stock', false)).toEqual({
      chip: true,
      pairs: false,
      own: true,
    });
    expect(voidPlan(true, true, 'wrong_item', true).own).toBe(true);
    expect(voidPlan(false, true, 'out_of_stock', false).own).toBe(false);
  });
});

describe('which dish offers "Y marcar agotado" (TM-2330)', () => {
  const NOW = Date.parse('2026-12-13T18:00:00Z');
  const dish = (fields: Partial<MenuItem>) => ({ id: 'd1', name: 'Gringa', ...fields }) as MenuItem;

  it('a dish for sale does; one agotado, the off-menu item or none does not', () => {
    expect(markableOut(dish({ is_available: true }), NOW)).toBe(true);
    expect(markableOut(dish({ is_available: false, sold_out: null }), NOW)).toBe(false);
    expect(markableOut(dish({ is_available: true, off_menu: true }), NOW)).toBe(false);
    expect(markableOut(undefined, NOW)).toBe(false);
  });

  it('a "Por hoy" whose end has passed counts as for sale, one still running does not', () => {
    const ended = { since: '2026-12-12T20:00:00Z', ends_at: '2026-12-13T11:00:00Z', by: 'm1' };
    const running = { ...ended, ends_at: '2026-12-14T11:00:00Z' };
    expect(markableOut(dish({ is_available: false, sold_out: ended }), NOW)).toBe(true);
    expect(markableOut(dish({ is_available: false, sold_out: running }), NOW)).toBe(false);
  });
});

describe('what the order says after the void (TM-2330)', () => {
  it('says the dish is agotado only when the mark was made', () => {
    expect(voidedSaid('Gringa', undefined, true)).toBe('Gringa anulado y agotado.');
    expect(voidedSaid('Gringa', undefined, null)).toBe('Gringa anulado.');
    expect(voidedSaid('Gringa', 2, true)).toBe('2 × Gringa anulado. Gringa quedó agotado.');
    expect(voidedSaid('Gringa', undefined, false)).toBe(
      'Gringa anulado, pero no se pudo marcar agotado. Márcalo desde el menú.',
    );
  });
});

describe('the void sheet with "Se acabó" (TM-2330)', () => {
  it('a waiter sees "Y marcar agotado" on, and the pad says the PIN does both', () => {
    const markup = html(false, true, OUT);
    expect(markup).toContain(CHIP);
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Y marcar agotado</);
    expect(markup).toContain('pos-void-pad');
    expect(markup).toContain('escriba su PIN para anular y marcar agotado.');
  });

  it('a manager at the screen gets the PIN pad with the chip on, and no confirm of her own', () => {
    const markup = html(true, true, OUT);
    expect(markup).toContain(CHIP);
    expect(markup).toContain('pos-void-pad');
    expect(markup).not.toContain('data-testid="void-confirm"');
  });

  it('a dish already agotado shows no chip, and a manager confirms with one tap as before', () => {
    const markup = html(true, false, OUT);
    expect(markup).not.toContain(CHIP);
    expect(markup).toContain('data-testid="void-confirm"');
    expect(markup).not.toContain('pos-void-pad');
  });

  it('no chip when no approver on file may mark a dish sold out (the server would refuse it)', () => {
    const markup = html(false, true, OUT, authorityOf(['pos.void']));
    expect(markup).not.toContain(CHIP);
    expect(markup).toContain('escriba su PIN para anular.');
  });

  it('another reason shows no chip', () => {
    expect(html(false, true, WRONG)).not.toContain(CHIP);
    expect(html(false, true)).not.toContain(CHIP);
  });
});
