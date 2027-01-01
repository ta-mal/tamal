import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PosStaff } from '@tamal/api-client';
import type { Authority } from '../../../pin/authority';
import { DOLLARS } from '../../../stringsDollars';
import { DollarRateLine, DollarRateSheet, rateTyped, rateUnusual } from './DollarRateRow';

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

describe('a rate outside 5 to 50 pesos per dollar (skeptic round 2)', () => {
  it('is unusual: "172.5" typed for "17.25" is caught, 5 and 50 themselves are not', () => {
    expect(rateUnusual('172.5')).toBe(true);
    expect(rateUnusual('1.725')).toBe(true);
    expect(rateUnusual('4.9999')).toBe(true);
    expect(rateUnusual('50.0001')).toBe(true);
    expect(rateUnusual('5')).toBe(false);
    expect(rateUnusual('17.25')).toBe(false);
    expect(rateUnusual('50')).toBe(false);
  });

  const pad = (current: string, manager: boolean) =>
    renderToStaticMarkup(
      <DollarRateSheet
        current={current}
        clearing={false}
        manager={manager}
        authority={authority}
        onSave={() => Promise.resolve(null)}
        onClose={() => undefined}
      />,
    );

  it('asks "¿Seguro? $172.50 por dólar" with Sí, guardar and Corregir, in place of Guardar', () => {
    const html = pad('172.5', true);
    expect(html).toContain(DOLLARS.rateSure('172.5'));
    expect(html).toContain('¿Seguro? $172.50 por dólar');
    expect(html).toContain(`>${DOLLARS.rateSureYes}<`);
    expect(html).toContain(`>${DOLLARS.rateSureFix}<`);
    expect(html).not.toContain(`>${DOLLARS.save}<`);
  });

  it('a usual rate asks nothing more', () => {
    const html = pad('17.25', true);
    expect(html).not.toContain('¿Seguro?');
    expect(html).toContain(`>${DOLLARS.save}<`);
  });

  it('anyone else’s pad asks it too, before the PIN', () => {
    expect(pad('172.5', false)).toContain('¿Seguro? $172.50 por dólar');
  });
});
