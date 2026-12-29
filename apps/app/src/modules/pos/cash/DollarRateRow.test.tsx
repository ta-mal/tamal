import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PosStaff } from '@tamal/api-client';
import type { Authority } from '../../../pin/authority';
import { DOLLARS } from '../../../stringsDollars';
import { DollarRateLine, DollarRateSheet, rateTyped } from './DollarRateRow';

/** TM-2105 (proposed, design 08 section 6.2): Caja's "Tipo de cambio del dólar". */
const ANA = { id: 'a', display_name: 'Ana', pin: { digits: 4 } } as PosStaff;
const authority = {
  reopeners: [ANA],
  waitOf: () => Promise.resolve(0),
  waitOfAny: () => Promise.resolve(0),
} as unknown as Authority;

describe('the row', () => {
  it('reads "Sin fijar · Fijar" until a rate is set today', () => {
    const html = renderToStaticMarkup(<DollarRateLine rate={null} onOpen={() => undefined} />);
    expect(html).toContain(DOLLARS.rateTitle);
    expect(html).toContain(DOLLARS.rateNone);
    expect(html).toContain(`>${DOLLARS.set}<`);
    expect(html).not.toContain(DOLLARS.clear);
  });

  it('then "Dólar hoy $17.25 · Cambiar", and Quitar', () => {
    const html = renderToStaticMarkup(<DollarRateLine rate="17.2500" onOpen={() => undefined} />);
    expect(html).toContain(DOLLARS.rateToday('$17.25'));
    expect(html).toContain(`>${DOLLARS.change}<`);
    expect(html).toContain(`>${DOLLARS.clear}<`);
  });
});

describe('the pad', () => {
  const sheet = (manager: boolean, clearing = false) =>
    renderToStaticMarkup(
      <DollarRateSheet
        current="17.25"
        clearing={clearing}
        manager={manager}
        authority={authority}
        onSave={() => Promise.resolve(null)}
        onClose={() => undefined}
      />,
    );

  it('asks "¿Cuántos pesos por dólar?"; a manager’s own Caja saves with Guardar', () => {
    const html = sheet(true);
    expect(html).toContain(DOLLARS.padAsk);
    expect(html).toContain(`>${DOLLARS.save}<`);
    expect(html).not.toContain(DOLLARS.managerPin);
  });

  it('anyone else’s asks a manager’s PIN, and the last digit saves (no Guardar)', () => {
    const html = sheet(false);
    expect(html).toContain(DOLLARS.padAsk);
    expect(html).not.toContain(`>${DOLLARS.save}<`);
    expect(html).toContain('Ana');
  });

  it('Quitar asks no rate: a manager confirms, anyone else asks the PIN', () => {
    expect(sheet(true, true)).not.toContain(DOLLARS.padAsk);
    expect(sheet(true, true)).toContain(`>${DOLLARS.clear}<`);
    expect(sheet(false, true)).not.toContain(DOLLARS.padAsk);
  });
});

describe('a rate typed', () => {
  it('is a decimal string the contract carries, else null', () => {
    expect(rateTyped('17.25')).toBe('17.25');
    expect(rateTyped(' 17.3456 ')).toBe('17.3456');
    expect(rateTyped('17,25')).toBe('17.25');
    expect(rateTyped('18')).toBe('18');
    expect(rateTyped('0')).toBeNull();
    expect(rateTyped('17.25001')).toBeNull();
    expect(rateTyped('10000')).toBeNull();
    expect(rateTyped('abc')).toBeNull();
    expect(rateTyped('')).toBeNull();
  });
});
