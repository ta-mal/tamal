import { centavos } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DeskHandIn } from '../../../local/shiftStore';
import { cashierHandIn, mineHandIn } from '../../../stringsDollars';
import { HandIns } from './HandIns';
import { LeftHandIns } from './LeftHandIns';

/**
 * TM-2105 (skeptic round 2): Ana took US$20.00 at 17.25 ($345.00) for a $260.00 bill and gave
 * $85.00 change from her pocket. Caja's "Recibir" row and Mi turno say what changes hands: she
 * hands US$20.00 and gets $85.00 back, never "$260.00".
 */
const USD = { amount: 2000, tendered: 34500 };

const ana = (pending: number, usd = USD): DeskHandIn => ({
  staffId: 'ana',
  name: 'Ana',
  collected: centavos(pending),
  received: centavos(0),
  pending: centavos(pending),
  uncovered: [],
  legacy: false,
  elsewhere: centavos(0),
  openPayments: [],
  short: centavos(0),
  spare: centavos(0),
  reverted: centavos(0),
  usd,
});

describe('what changes hands at a hand-in with dollars', () => {
  it('the cashier’s words: the dollars, and the pesos either way', () => {
    expect(cashierHandIn(26000, USD)).toBe('US$20.00 · le das $85.00');
    expect(cashierHandIn(36000, USD)).toBe('US$20.00 y $15.00');
    expect(cashierHandIn(34500, USD)).toBe('US$20.00');
    expect(cashierHandIn(26000, { amount: 0, tendered: 0 })).toBe('$260.00');
  });

  it('her words on Mi turno', () => {
    expect(mineHandIn(26000, USD)).toEqual({ big: 'US$20.00', rest: 'al cajero y recibe $85.00' });
    expect(mineHandIn(36000, USD)).toEqual({ big: 'US$20.00', rest: 'y $15.00 al cajero' });
    expect(mineHandIn(26000, { amount: 0, tendered: 0 })).toEqual({
      big: '$260.00',
      rest: 'al cajero',
    });
  });

  it('Caja’s "Recibir" row says it', () => {
    const html = renderToStaticMarkup(
      <HandIns handIns={[ana(26000)]} onReceive={() => Promise.resolve()} />,
    );
    expect(html).toContain('Por entregar: Ana US$20.00 · le das $85.00');
    expect(html).not.toContain('$260.00');
  });

  it('so does a closed corte’s row', () => {
    const html = renderToStaticMarkup(
      <LeftHandIns
        rows={[
          { staffId: 'ana', name: 'Ana', pending: centavos(26000), shiftIds: ['s'], usd: USD },
        ]}
        mayReopen
        authority={null}
        onReceive={() => Promise.resolve()}
        onWriteOff={() => Promise.resolve()}
      />,
    );
    expect(html).toContain('De un corte cerrado: Ana US$20.00 · le das $85.00');
  });
});
