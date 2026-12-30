import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, item, LOCATION_ID } from '../../../local/fixtures.testing';
import { addLine, openOrder, replaceLine } from '../../../local/orderDocs';
import { splitBySeat, splitEqual } from '../../../local/splitDocs';
import { SplitSheet } from './SplitSheet';

const actor = (offset = 0) => ({
  by: id(300),
  deviceId: id(900),
  now: Date.parse('2026-12-20T18:00:00Z') + offset,
});
const empty = openOrder(
  {
    location: { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' },
    folio: 'A-0009',
    table: { id: id(409), label: '9' },
  },
  actor(),
);
const dinner = addLine(empty, { item: item(210, 'Cena', 21100), qty: 1 }, actor(1));

const html = (order: typeof empty, seatsEnabled = false) =>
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

describe('the split sheet (#1165)', () => {
  it('shows the numbers 2 to 6 and Otro, and no Dividir button to press after a number', () => {
    const markup = html(dinner);
    for (const n of [3, 4, 5, 6]) expect(markup).toContain(`aria-label="Entre ${n}"`);
    // TM-1974: the pay sheet's word, and the half findable on its own chip
    expect(markup).toContain('aria-label="Entre 2 (mitad)"');
    expect(markup).toContain('2 (mitad)</button>');
    expect(markup).not.toContain('partes"');
    expect(markup).not.toContain('>Partes<');
    expect(markup).toContain('Otro');
    expect(markup).not.toContain('>Dividir<');
    expect(markup).not.toContain('Volver a una cuenta');
  });

  it('marks the number the order is already split in and offers to go back to one check', () => {
    const markup = html(splitEqual(dinner, 3, actor(10)));
    expect(markup).toMatch(
      /aria-label="Entre 3"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*aria-label="Entre 3"/,
    );
    expect(markup).not.toMatch(/aria-label="Entre 2 \(mitad\)"[^>]*aria-pressed="true"/);
    expect(markup).toContain('Volver a una cuenta');
  });

  it('opens on the stepper, with Dividir, when the order is split in more than 6', () => {
    const markup = html(splitEqual(dinner, 8, actor(10)));
    expect(markup).not.toContain('aria-label="Entre 2 (mitad)"');
    expect(markup).toContain('Una parte más');
    expect(markup).toContain('>Dividir<');
  });

  it('with no dish, the numbers are disabled and the sheet says why', () => {
    const markup = html(empty);
    expect(markup).toContain('Agrega un platillo antes de dividir la cuenta.');
    expect(markup).toMatch(
      /<button[^>]*aria-label="Entre 2 \(mitad\)"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="Entre 2 \(mitad\)"/,
    );
    expect(markup).not.toContain('>Dividir<');
  });
});

describe('"Por asiento" (#1201)', () => {
  const two = addLine(
    addLine(empty, { item: item(211, 'Sopa', 9000), seat: 1 }, actor(2)),
    { item: item(212, 'Taco', 2500), seat: 2 },
    actor(3),
  );

  it('shows first, with the seats counted, when seats are on and two are in use', () => {
    const markup = html(two, true);
    expect(markup).toContain('Por asiento');
    expect(markup).toContain('2 asientos');
    expect(markup.indexOf('Por asiento')).toBeLessThan(markup.indexOf('En partes iguales'));
  });

  it('says the dishes with no seat are shared (#1289), and marks the saved split pressed', () => {
    const shared = addLine(two, { item: item(214, 'Agua', 3000) }, actor(4));
    expect(html(shared, true)).toContain('2 asientos · lo sin asiento se reparte');
    expect(html(two, true)).not.toContain('lo sin asiento se reparte');
    const saved = splitBySeat(shared, actor(5));
    expect(html(saved, true)).toMatch(/pos-split-seat[^>]*aria-pressed="true"/);
    expect(html(shared, true)).not.toMatch(/pos-split-seat[^>]*aria-pressed="true"/);
  });

  it('opens a saved split by seat on "Por platillo" with all its checks (#1289)', () => {
    const three = addLine(two, { item: item(215, 'Flan', 4000), seat: 3 }, actor(4));
    const markup = html(splitBySeat(three, actor(5)), true);
    expect(markup).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>Por platillo/);
    expect(markup).toContain('Cuenta 3');
  });

  it('names the seat under each dish row of "Por platillo", none for a dish with no seat (#2019)', () => {
    const shared = addLine(two, { item: item(217, 'Agua', 3000) }, actor(4));
    const markup = html(splitBySeat(shared, actor(5)), true);
    expect(markup).toMatch(/Sopa<\/span><small[^>]*data-testid="split-dish-seat"[^>]*>Asiento 1</);
    expect(markup).toMatch(/Taco<\/span><small[^>]*data-testid="split-dish-seat"[^>]*>Asiento 2</);
    expect(markup.match(/data-testid="split-dish-seat"/g)).toHaveLength(2);
  });

  it('previews a saved split by seat with its saved check totals, shared dishes divided', () => {
    const shared = addLine(two, { item: item(216, 'Agua', 3000) }, actor(4));
    const markup = html(splitBySeat(shared, actor(5)), true);
    // seat 1 Sopa $90.00 + $15.00, seat 2 Taco $25.00 + $15.00; never $120.00 and $25.00
    expect(markup).toContain('$105.00');
    expect(markup).toContain('$40.00');
    expect(markup).not.toContain('$120.00');
  });

  it('a dish whose seat changed after the split is not hidden behind the saved totals', () => {
    // Seat 2's only dish edited to seat 3 stays on check 1 (no check holds seat 3): the rows
    // show it there, so the preview must be the by-dish one (check 2 is empty), not the saved one.
    const split = splitBySeat(two, actor(5));
    const taco = split.lines?.find((l) => l.name === 'Taco');
    const moved = replaceLine(
      split,
      taco?.id ?? '',
      { item: item(212, 'Taco', 2500), seat: 3 },
      actor(6),
    );
    expect(html(moved, true)).toContain('La cuenta 2 no tiene ningún platillo.');
  });

  it('does not show with seats off, with one seat, or with none', () => {
    expect(html(two, false)).not.toContain('Por asiento');
    expect(html(dinner, true)).not.toContain('Por asiento');
    const one = addLine(empty, { item: item(213, 'Sopa', 9000), seat: 1 }, actor(2));
    expect(html(one, true)).not.toContain('Por asiento');
  });
});
