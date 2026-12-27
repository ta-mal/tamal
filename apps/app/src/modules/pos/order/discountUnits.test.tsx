import type { Discount } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { AGUA, GRINGA, id, LOCATION_ID } from '../../../local/fixtures.testing';
import { addLine, type Actor, openOrder, PosError, sendLines } from '../../../local/orderDocs';
import { S } from '../../../strings';
import { messageOf } from '../useOrderActions';
import { readDraft, previewOff, tagOf, totalWith } from './discount';
import { courtesyRefusal } from './DiscountSheet';

/**
 * #1744 (proposed, recommended default "cortesia-por-plato", waiter loop r35): the Cortesía sheet
 * on a dish of 2 asks "¿Cuántos?" (1 at first) and previews the bill; a dish of one does not ask.
 */
const D = S.pos.discount;
const draft = (count?: number) => ({
  kind: 'courtesy' as const,
  percent: '',
  pesos: '',
  ...(count === undefined ? {} : { count }),
});

describe('how many units a courtesy frees (#1744)', () => {
  it('on a dish of 2, 1 at first: a courtesy on 1 unit', () => {
    expect(readDraft(draft(), 13000, 2)).toEqual({ ok: true, value: { kind: 'courtesy', qty: 1 } });
  });

  it('all of them, or a dish of one (or by weight: no units), is the courtesy of before', () => {
    expect(readDraft(draft(2), 13000, 2)).toEqual({ ok: true, value: { kind: 'courtesy' } });
    expect(readDraft(draft(), 6500, 1)).toEqual({ ok: true, value: { kind: 'courtesy' } });
    expect(readDraft(draft(), 6500, null)).toEqual({ ok: true, value: { kind: 'courtesy' } });
  });

  it('previews one unit off and the bill it leaves: "Cortesía en 1 de 2 · −$65.00"', () => {
    expect(previewOff(13000, { kind: 'courtesy', qty: 1 }, '2' as never)).toBe(6500);
    const T = Date.parse('2026-12-27T18:00:00Z');
    const ana = (offset: number): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
    const LOCATION = {
      id: LOCATION_ID,
      timezone: 'America/Mexico_City',
      business_day_cutoff: '04:00',
    };
    const empty = openOrder({ location: LOCATION, folio: 'A-0001', table: null }, ana(0));
    const two = addLine(addLine(empty, { item: GRINGA, qty: 2 }, ana(1)), { item: AGUA }, ana(2));
    const order = sendLines(two, [], null, ana(3));
    const gringa = order.lines?.find((l) => l.menu_item_id === GRINGA.id)?.id ?? '';
    expect(order.totals.total).toBe(16000);
    expect(totalWith(order, gringa, { kind: 'courtesy', qty: 1 })).toBe(9500);
    expect(totalWith(order, gringa, { kind: 'courtesy' })).toBe(3000);
    expect(D.courtesyPreview(1, 2, '$65.00', '$95.00')).toBe(
      'Cortesía en 1 de 2 · −$65.00 · la cuenta queda en $95.00',
    );
  });

  it('the dish then reads "1 cortesía", a whole one still "Cortesía"', () => {
    const say = {
      percent: D.percentTag,
      amount: D.amountTag,
      courtesy: D.courtesyTag,
      courtesyUnits: D.courtesyUnitsTag,
    };
    const free = { kind: 'courtesy' } as Discount;
    expect(tagOf(free, say, String, 1)).toBe('1 cortesía');
    expect(tagOf(free, say, String, 2)).toBe('2 cortesías');
    expect(tagOf(free, say, String)).toBe('Cortesía');
  });

  it('a paid unit or a closed bill is refused in plain words', () => {
    const paid = courtesyRefusal(new PosError('paid_over_total', 'x'));
    expect(messageOf(paid)).toBe(
      'Ese platillo ya está pagado, así que no se puede dar de cortesía. Si lo regresan después de cerrar la cuenta, usa Devolver un platillo.',
    );
    expect(messageOf(courtesyRefusal(new PosError('order_not_open', 'x')))).toContain(
      'Devolver un platillo',
    );
    const other = new PosError('authorization_needed', 'x');
    expect(courtesyRefusal(other)).toBe(other);
  });
});
