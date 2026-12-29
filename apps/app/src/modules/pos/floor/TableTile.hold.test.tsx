import type { Order, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OrderFacts } from './TableTile';

/**
 * #1714 (proposed, recommended default "en-espera"): a tile (and a take-out card, which shows the
 * same facts) says "2 en espera" for dishes held on purpose, apart from "sin enviar".
 */
const line = (id: string, held: boolean, sentAt: string | null): OrderLine =>
  ({
    id,
    qty: '1',
    held,
    sent_at: sentAt,
    void: null,
    superseded_by: null,
  }) as unknown as OrderLine;

const facts = (lines: OrderLine[]) =>
  renderToStaticMarkup(
    <>{OrderFacts({ order: { lines, table_id: 't1' } as unknown as Order, who: 'Ana' })}</>,
  );

describe('the floor tile reads dishes "En espera" (#1714)', () => {
  it('says "2 en espera", never "sin enviar", when the held mains are all that is left', () => {
    const markup = facts([
      line('a', false, '2026-12-26T12:01:00Z'),
      line('b', true, null),
      line('c', true, null),
    ]);
    expect(markup).toContain('2 en espera');
    expect(markup).not.toContain('sin enviar');
  });

  it('adds the age of the hold, amber once the sent dishes are done (TM-2169)', () => {
    const order = { lines: [line('b', true, null)], table_id: 't1' } as unknown as Order;
    const calm = renderToStaticMarkup(
      <>{OrderFacts({ order, who: 'Ana', heldAge: { minutes: 12, late: false } })}</>,
    );
    expect(calm).toContain('1 en espera · 12 min');
    expect(calm).not.toContain('is-late');
    const late = renderToStaticMarkup(
      <>{OrderFacts({ order, who: 'Ana', heldAge: { minutes: 75, late: true } })}</>,
    );
    expect(late).toContain('1 en espera · 1 h 15');
    expect(late).toContain('is-late');
    // The screen reader hears the time in words and the amber (colour alone) as words too.
    expect(late).toContain('1 en espera desde hace 1 hora 15 minutos, ya puede salir');
    expect(calm).toContain('1 en espera desde hace 12 minutos<');
  });

  it('says the age in words for 0, 1, 60 and 120 minutes', () => {
    const order = { lines: [line('b', true, null)], table_id: 't1' } as unknown as Order;
    const said = (minutes: number) =>
      renderToStaticMarkup(
        <>{OrderFacts({ order, who: 'Ana', heldAge: { minutes, late: false } })}</>,
      );
    expect(said(0)).toContain('desde hace menos de un minuto<');
    expect(said(1)).toContain('desde hace 1 minuto<');
    expect(said(60)).toContain('desde hace 1 hora<');
    expect(said(120)).toContain('desde hace 2 horas<');
  });

  it('says both when a dish nobody held is also unsent', () => {
    const markup = facts([line('a', false, null), line('b', true, null), line('c', true, null)]);
    expect(markup).toContain('1 sin enviar');
    expect(markup).toContain('2 en espera');
  });
});
