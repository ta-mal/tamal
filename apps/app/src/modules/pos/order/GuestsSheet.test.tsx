import type { Order } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { moreGuests } from './GuestChips';
import { GuestsSheet, closesOnChoice, countShown } from './GuestsSheet';
import { OrderHeader } from './OrderHeader';

/** TM-2172 (proposed, recommended default, waiter loop r135): the count after the first Enviar. */
const order = (guests: number | null, table: string | null = 'T1'): Order =>
  ({
    id: 'A',
    status: 'open',
    channel: table === null ? 'takeout' : 'dine_in',
    table_id: table,
    table_label: table === null ? null : '2',
    folio: 'A-0001',
    guests,
    lines: [],
    checks: [],
    events: [],
  }) as unknown as Order;

const header = (o: Order, extra: { onGuests?: () => void } = {}) =>
  renderToStaticMarkup(
    <OrderHeader
      order={o}
      fallbackTitle="Mesa 2"
      onBack={() => undefined}
      foldGuests
      headingLevel={1}
      {...extra}
    />,
  );

describe('the folded title (TM-2172)', () => {
  it('is a button that says the count once the waiter can change it', () => {
    const markup = header(order(4), { onGuests: () => undefined });
    expect(markup).toMatch(
      /<h1[^>]*>[^]*<button[^>]*class="pos-title-people"[^>]*>[^<]*4 pers\.</u,
    );
    expect(markup).not.toContain('+ Personas');
  });

  it('shows a dashed "+ Personas" chip when no count was set', () => {
    const markup = header(order(null), { onGuests: () => undefined });
    expect(markup).toMatch(/<button[^>]*class="pos-guests-chip"[^>]*>[^]*\+ Personas/u);
  });

  it('stays plain text when it cannot be changed, and a take-out has no chip', () => {
    expect(header(order(4))).not.toContain('pos-title-people');
    expect(header(order(4))).toContain('4 pers.');
    expect(header(order(null))).not.toContain('Personas');
    expect(header(order(null, null), { onGuests: () => undefined })).not.toContain('Personas');
  });
});

describe('the guests sheet (TM-2172)', () => {
  const html = (guests: number | null) =>
    renderToStaticMarkup(
      <GuestsSheet guests={guests} onChoose={() => undefined} onClose={() => undefined} />,
    );

  it('offers 1 to 6 and "+", with the count now pressed', () => {
    const markup = html(4);
    for (const n of [1, 2, 3, 4, 5, 6]) expect(markup).toContain(`aria-label="${n} `);
    expect(markup).toContain('aria-label="Más personas"');
    expect(markup).toMatch(/aria-pressed="true"[^>]*aria-label="4 personas"/u);
  });

  it('counts "+" from the last tap, not from a count the store has not read back yet', () => {
    // The order still reads 6 while the first "+" (7) is being saved: the second "+" is 8.
    expect(moreGuests(countShown(7, 6))).toBe(8);
    expect(countShown(undefined, 6)).toBe(6);
    expect(countShown(null, 6)).toBeNull();
  });

  it('closes after a number or a clear, and stays open for the "7+" steps', () => {
    expect(closesOnChoice(6)).toBe(true);
    expect(closesOnChoice(null)).toBe(true);
    expect(closesOnChoice(7)).toBe(false);
  });
});
