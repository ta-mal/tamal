import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Centavos, Shift } from '@tamal/api-client';
import { shiftDayOf } from '../../../local/shiftDay';
import { OpenedLine, StaleShiftNotice } from './ShiftHead';

/**
 * #1770 (proposed, recommended default "caja-de-ayer", waiter loop r38): a drawer left open from
 * an earlier business day says so on Caja, with its day, and "Cerrar caja" goes into the close.
 * Fixed clocks around the demo location's 04:00 cutoff (Mexico City, UTC-6).
 */

const MANAGER = ['pos.reopen', 'pos.shift', 'pos.cash_movement', 'pos.pay', 'pos.sell'];
const CASHIER = ['pos.shift', 'pos.cash_movement', 'pos.pay', 'pos.sell'];
const BETO = '0195f000-0000-7000-8000-000000000002';
const LOCATION = { timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const SUNDAY_MORNING = Date.parse('2026-12-27T14:05:00Z'); // 08:05 a. m.

function shift(over: Partial<Shift> = {}): Shift {
  return {
    id: '0195f000-0000-7000-8000-0000000000aa',
    location_id: '0195f000-0000-7000-8000-0000000000bb',
    device_id: '0195f000-0000-7000-8000-0000000000cc',
    business_date: '2026-12-26',
    opened_at: '2026-12-26T17:21:00Z', // Saturday 11:21 a. m.
    opened_by: BETO,
    opening_float: 50000 as Centavos,
    status: 'open',
    updated_at: '2026-12-26T17:21:00Z',
    flags: [],
    received: [],
    ...over,
  };
}
const TODAY = { business_date: '2026-12-27', opened_at: '2026-12-27T12:05:00Z' };

const names = new Map([[BETO, 'Beto']]);
const dayOf = (s: Shift, now = SUNDAY_MORNING) => shiftDayOf(s, LOCATION, now);
const line = (s: Shift, permissions: readonly string[], now = SUNDAY_MORNING) =>
  renderToStaticMarkup(
    <OpenedLine shift={s} staffNames={names} permissions={permissions} day={dayOf(s, now)} />,
  );
const notice = (s: Shift, now = SUNDAY_MORNING, onClose = () => undefined) =>
  renderToStaticMarkup(<StaleShiftNotice day={dayOf(s, now)} onClose={onClose} disabled={false} />);
const AM = String.raw`11:21\s?a\.\s?m\.`;

describe("yesterday's drawer on Caja (#1770)", () => {
  it('a manager reads the day it was opened and a warning to close it first', () => {
    expect(line(shift(), MANAGER)).toMatch(
      new RegExp(`Fondo inicial \\$500\\.00 · abrió Beto el sáb 26 dic, ${AM}`),
    );
    const html = notice(shift());
    expect(html).toMatch(
      new RegExp(
        `Esta caja se abrió ayer \\(sáb 26 dic, ${AM}\\)\\. Ciérrala antes de empezar el día\\.`,
      ),
    );
    expect(html).toContain('data-testid="cash-stale"');
    expect(html).toContain('Cerrar caja');
  });

  it("today's drawer has no warning and no date", () => {
    const today = shift(TODAY);
    expect(notice(today)).toBe('');
    const html = line(today, MANAGER);
    expect(html).toContain('Fondo inicial $500.00 · abrió Beto ');
    expect(html).not.toContain(' el ');
    expect(html).not.toContain('dic');
  });

  it("today's line reads the opening on the server's clock, as a dated line does (skeptic r2)", () => {
    // stamped 12:05 UTC on a tablet 10 minutes slow: 06:15 a. m. in Mexico City
    const today = shift(TODAY);
    const day = shiftDayOf(today, LOCATION, SUNDAY_MORNING, (ms) => ms + 600_000);
    const html = renderToStaticMarkup(
      <OpenedLine shift={today} staffNames={names} permissions={MANAGER} day={day} />,
    );
    expect(html).toMatch(/abrió Beto 06:15\s?a\.\s?m\./);
  });

  it('a drawer older than yesterday says how many days', () => {
    const old = shift({ business_date: '2026-12-24', opened_at: '2026-12-24T17:21:00Z' });
    expect(notice(old)).toMatch(
      new RegExp(`Esta caja se abrió hace 3 días \\(jue 24 dic, ${AM}\\)\\.`),
    );
  });

  it("before the cutoff the night's drawer is today's: a date on the line, no warning", () => {
    const night = Date.parse('2026-12-27T09:00:00Z'); // Sunday 03:00 a. m.
    expect(notice(shift(), night)).toBe('');
    expect(line(shift(), MANAGER, night)).toContain('el sáb 26 dic');
  });

  it('opened after midnight but before the cutoff, it is the day before, not "ayer"', () => {
    const late = shift({ business_date: '2026-12-26', opened_at: '2026-12-27T09:00:00Z' });
    const html = notice(late);
    expect(html).toMatch(
      /Esta caja es del día anterior \(se abrió el dom 27 dic a las 03:00\s?a\.\s?m\.\)\. Ciérrala/,
    );
    expect(html).not.toContain('ayer');
  });

  it('opened Saturday 03:00 and read Sunday: "ayer" by its date, not "hace 2 días"', () => {
    const early = shift({ business_date: '2026-12-25', opened_at: '2026-12-26T09:00:00Z' });
    const html = notice(early);
    expect(html).toContain('Esta caja se abrió ayer (sáb 26 dic, 03:00');
    expect(html).not.toContain('hace');
  });

  it('a cashier reads the warning and the date, never an amount', () => {
    const html = line(shift({ opening_float: 100000 as Centavos }), CASHIER) + notice(shift());
    expect(html).toMatch(new RegExp(`Abrió Beto el sáb 26 dic a las ${AM}`));
    expect(html).toContain('Esta caja se abrió ayer');
    expect(html).not.toContain('$');
    expect(html).not.toContain('Fondo');
  });

  it('"Cerrar caja" goes into the close', () => {
    const onClose = vi.fn();
    const tree = StaleShiftNotice({ day: dayOf(shift()), onClose, disabled: false });
    const button = findButton(tree);
    expect(button?.props.children).toBe('Cerrar caja');
    button?.props.onClick?.();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

interface ButtonProps {
  children?: ReactNode;
  onClick?: () => void;
}

function findButton(node: ReactNode): ReactElement<ButtonProps> | null {
  if (!isValidElement<ButtonProps>(node)) return null;
  if (node.type === 'button') return node;
  const kids = node.props.children;
  for (const kid of Array.isArray(kids) ? kids : [kids]) {
    const found = findButton(kid as ReactNode);
    if (found !== null) return found;
  }
  return null;
}
