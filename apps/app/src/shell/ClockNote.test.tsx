import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { destinationsFor, posOnly, withoutTokenPlaces } from '../modules/access';
import { CLOCK_ES, clockNoteTitle } from '../pin/clockNote';
import { ClockNote } from './ClockNote';

const HOUR = 3_600_000;
const text = (html: string) => html.replace(/<[^>]*>/g, '').replaceAll('&gt;', '>');

describe('the note of a tablet whose clock is off (#1798)', () => {
  it('says how far ahead or behind, in hours, and where to fix it', () => {
    expect(clockNoteTitle(-30 * HOUR)).toBe('La hora de esta tablet está mal (adelantada 30 h).');
    expect(clockNoteTitle(30 * HOUR)).toBe('La hora de esta tablet está mal (atrasada 30 h).');
    expect(clockNoteTitle(-12 * 60_000)).toBe(
      'La hora de esta tablet está mal (adelantada 12 min).',
    );
    const html = renderToStaticMarkup(<ClockNote offsetMs={-30 * HOUR} />);
    expect(text(html)).toBe(
      'La hora de esta tablet está mal (adelantada 30 h). Corrígela en Ajustes > Fecha y hora. ' +
        'Mientras tanto puedes vender, pero algunas pantallas no abren.',
    );
    expect(html).toContain('role="status"');
    expect(CLOCK_ES.fixed).toBe(
      'La hora ya está bien. Escribe tu PIN de nuevo para abrir todas las pantallas.',
    );
  });

  it('shows nothing while the clock is right', () => {
    expect(renderToStaticMarkup(<ClockNote offsetMs={null} />)).toBe('');
  });
});

describe('the places of a manager whose token waits on the clock (#1798)', () => {
  const manager = posOnly([
    'pos.sell',
    'pos.pay',
    'pos.void',
    'pos.reopen',
    'reports.read',
    'inventory.read',
  ]);

  it('keep the POS and leave out Ventas de hoy', () => {
    const all = destinationsFor(manager).map((d) => d.key);
    expect(all).toContain('today.screen');
    const kept = withoutTokenPlaces(destinationsFor(manager)).map((d) => d.key);
    expect(kept).not.toContain('today.screen');
    expect(kept).toContain('pos.floor');
    expect(kept.every((key) => all.includes(key))).toBe(true);
  });

  it('never let in a place outside the POS, even one the server gave', () => {
    const kept = withoutTokenPlaces(destinationsFor(['pos.sell', 'inventory.read']));
    expect(kept.every((d) => d.group === 'pos')).toBe(true);
  });
});
