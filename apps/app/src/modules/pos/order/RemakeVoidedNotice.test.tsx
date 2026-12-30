import type { Order } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { PosContext, type PosContextValue } from '../PosContext';
import { RemakeVoidedNotice } from './RemakeVoidedNotice';

/**
 * TM-2195: the notice on the table of the tablet whose Rehacer another tablet's void cancelled.
 * The taps ("Volver a pedir", "Entendido") are covered by `e2e/rehacer-anulado.spec.ts`.
 */
const TABLET_A = id(901);
const TABLET_B = id(902);
const LINE = id(950);
const order = {
  id: id(1),
  status: 'open',
  lines: [
    {
      id: LINE,
      name: 'Gringa de pastor',
      qty: '1',
      sent_at: '2026-12-29T20:00:10.000Z',
      void: { at: '2026-12-29T20:01:00.000Z', by: id(2), reason_code: 'x', was_prepared: false },
    },
  ],
  events: [
    {
      id: id(960),
      kind: 'line_remade',
      at: '2026-12-29T20:02:00.000Z',
      by: id(3),
      device_id: TABLET_A,
      data: { line_id: LINE },
    },
  ],
} as unknown as Order;

const on = (deviceId: string, orderAgain: boolean) =>
  renderToStaticMarkup(
    <PosContext.Provider value={{ deviceId, permissions: [] } as unknown as PosContextValue}>
      <RemakeVoidedNotice order={order} onOrderAgain={orderAgain ? () => undefined : undefined} />
    </PosContext.Provider>,
  );

describe('RemakeVoidedNotice (TM-2195)', () => {
  it('tells the waiter of the tablet that made the Rehacer, with both answers', () => {
    const html = on(TABLET_A, true);
    expect(html).toContain('Tu Rehacer de Gringa de pastor no se hizo: lo anularon.');
    expect(html).toContain('>Volver a pedir<');
    expect(html).toContain('>Entendido<');
  });

  it('says nothing on another tablet', () => {
    expect(on(TABLET_B, true)).toBe('');
  });

  it('offers only "Entendido" where the dish cannot be ordered again', () => {
    const html = on(TABLET_A, false);
    expect(html).not.toContain('Volver a pedir');
    expect(html).toContain('>Entendido<');
  });
});
