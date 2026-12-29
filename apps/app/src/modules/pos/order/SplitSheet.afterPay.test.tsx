import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, item, LOCATION_ID } from '../../../local/fixtures.testing';
import { addLine, CENTER_PICK, openOrder, replaceLine } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { splitByItem, splitBySeat, splitEqual } from '../../../local/splitDocs';
import { splitWords } from './ChecksStrip';
import { SplitSheet } from './SplitSheet';

/**
 * #2018 (proposed, recommended default, waiter loop r103): "Dividir" after a check was paid. The
 * sheet opens on "Por platillo" for what is not paid: the paid check's dishes stay put, no dish
 * can go onto the paid check, and an empty check after it drops instead of blocking "Dividir".
 */
const actor = (offset = 0) => ({
  by: id(300),
  deviceId: id(900),
  now: Date.parse('2026-12-28T15:00:00Z') + offset,
});
const GRINGA = item(231, 'Gringa', 8500);
const FLAN = item(232, 'Flan napolitano', 4501);
const empty = openOrder(
  {
    location: { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' },
    folio: 'A-2018',
    table: { id: id(420), label: '20' },
  },
  actor(),
);
let seated = empty;
for (let seat = 1; seat <= 4; seat += 1) {
  seated = addLine(seated, { item: GRINGA, seat }, actor(seat));
}
const bySeq = (order: typeof empty) => [...order.checks].sort((a, b) => a.seq - b.seq);

/** Four seats, one check each by dish; seat 1 paid cash; a flan al centro shared by the rest. */
function paidTable() {
  const placement = new Map((seated.lines ?? []).map((line) => [line.id, line.seat ?? 1]));
  const split = splitByItem(seated, 4, placement, actor(10));
  const paid = addPayment(
    split,
    { checkId: bySeq(split)[0]?.id ?? '', method: 'cash', amount: 8500, tip: 0, tendered: 8500 },
    actor(20),
    id(700),
  );
  return addLine(paid, { item: FLAN, checkId: CENTER_PICK }, actor(30));
}

const html = (order: typeof empty, seatsEnabled = true) =>
  renderToStaticMarkup(
    <SplitSheet
      order={order}
      seatsEnabled={seatsEnabled}
      onEqual={() => Promise.resolve()}
      onByItem={() => Promise.resolve()}
      onBySeat={() => Promise.resolve()}
      onSingle={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

describe('the split sheet after a check was paid (#2018)', () => {
  it('opens on "Por platillo" for what is not paid, not on the old dead end', () => {
    const markup = html(paidTable());
    expect(markup).not.toContain('Ya hay un cobro en esta mesa');
    expect(markup).toContain('Lo ya cobrado se queda como está');
    expect(markup).not.toContain('En partes iguales');
    expect(markup).not.toContain('Por asiento');
    expect(markup).not.toContain('Volver a una cuenta');
    expect(markup).toContain('aria-label="Compartir Flan napolitano"');
  });

  it('keeps the paid dish where it is and never offers the paid check to another dish', () => {
    const markup = html(paidTable());
    // The paid seat's Gringa: no chips, it says where it stays.
    expect(markup).toContain('Cuenta 1 · ya cobrada');
    const second = /aria-label="Cuenta de Gringa"(.*?)<\/div>/g;
    const groups = [...markup.matchAll(second)].map((m) => m[1] ?? '');
    expect(groups).toHaveLength(3);
    for (const group of groups) {
      expect(group).toMatch(/<button(?=[^>]*disabled="")(?=[^>]*aria-label="Cuenta 1")[^>]*>/);
      expect(group).not.toMatch(/<button(?=[^>]*disabled="")(?=[^>]*aria-label="Cuenta 2")[^>]*>/);
    }
  });

  it('previews the saved checks: the paid one as it was, the flan divided by the others', () => {
    const markup = html(paidTable());
    // $45.01 in 3: $15.01, $15.00, $15.00.
    expect(markup).toContain('$85.00');
    expect(markup).toContain('$100.01');
    expect(markup).toContain('$100.00');
    expect(markup).not.toContain('no tiene ningún platillo');
  });

  it('says "Cambiar división" on the strip after a cobro, "Ver división" only when it is fixed', () => {
    expect(splitWords(paidTable())).toBe('Cambiar división');
    const equal = splitEqual(seated, 2, actor(10));
    const paidEqual = addPayment(
      equal,
      {
        checkId: bySeq(equal)[0]?.id ?? '',
        method: 'cash',
        amount: 17000,
        tip: 0,
        tendered: 17000,
      },
      actor(20),
      id(700),
    );
    expect(splitWords(paidEqual)).toBe('Ver división');
    expect(html(paidEqual)).toContain('Ya hay un cobro en esta mesa');
  });

  it('after seat 1 of a split by seat is paid, the sheet opens ready to regroup, not locked', () => {
    const split = splitBySeat(seated, actor(5));
    const paid = addPayment(
      split,
      { checkId: bySeq(split)[0]?.id ?? '', method: 'cash', amount: 8500, tip: 0, tendered: 8500 },
      actor(20),
      id(700),
    );
    expect(splitWords(paid)).toBe('Cambiar división');
    const markup = html(paid);
    expect(markup).not.toContain('Ya hay un cobro en esta mesa');
    expect(markup).toContain('Cuenta 1 · ya cobrada');
    expect(markup).toContain('$85.00');
    expect(markup).toContain('<span>Dividir</span>');
    expect(markup).not.toMatch(/aria-disabled="true"><span>Dividir</);
  });

  it('before any payment, a check left with no dish drops instead of blocking Dividir', () => {
    const split = splitBySeat(seated, actor(5));
    const second = split.lines?.find((l) => l.seat === 2);
    // Seat 2's dish edited to seat 3 goes on seat 3's check: check 2 is left with no dish.
    const moved = replaceLine(split, second?.id ?? '', { item: GRINGA, seat: 3 }, actor(6));
    const markup = html(moved);
    expect(markup).not.toContain('no tiene ningún platillo');
    expect(markup).toContain('$170.00');
    expect(markup.match(/<li[^>]*><span>Cuenta \d<\/span>/g)).toHaveLength(3);
  });
});
