import { centavos } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DeskHandIn, DeskTipsOwed } from '../../../local/shiftStore';
import { HandIns } from './HandIns';

/**
 * TM-2298 (proposed, recommended default (blind loop r160)): "Recibir" and "Pagar" say on the
 * button what the one tap moves, with no confirm step (design section 12): "Recibir $170.00" is
 * the cash she hands in (the tips it pays are said on the lines above), "Pagar $25.50" every tip
 * a tips-only row pays. The accessible names stay as they were.
 */
const hand = (staffId: string, pending: number): DeskHandIn =>
  ({
    staffId,
    name: staffId === 'a' ? 'Ana' : 'Luz',
    collected: centavos(pending),
    received: centavos(0),
    pending: centavos(pending),
    uncovered: [],
  }) as unknown as DeskHandIn;
const tips = (staffId: string, card: number, cash = 0, transfer = 0, other = 0): DeskTipsOwed => ({
  staffId,
  name: staffId === 'a' ? 'Ana' : 'Luz',
  amount: centavos(card + cash + transfer + other),
  card: centavos(card),
  cash: centavos(cash),
  transfer: centavos(transfer),
  other: centavos(other),
  owed: [],
});
const render = (handIns: DeskHandIn[], owed: DeskTipsOwed[]) =>
  renderToStaticMarkup(
    <HandIns handIns={handIns} tips={owed} onReceive={() => Promise.resolve()} />,
  );

describe('the amount on Recibir and Pagar (TM-2298)', () => {
  it('Recibir says the cash she hands in; the tips it pays stay on their line', () => {
    const html = render([hand('a', 17000)], [tips('a', 2550)]);
    expect(html).toMatch(
      /aria-label="Recibir el efectivo de Ana"[^>]*>Recibir \$170\.00<\/button>/,
    );
    expect(html).toContain('Al recibir, págale $25.50 de propinas con tarjeta del cajón.');
  });

  it('Pagar says every tip the row pays, of any kind, with odd centavos', () => {
    const html = render([], [tips('l', 1517, 1001, 333, 1)]);
    expect(html).toMatch(/aria-label="Pagar las propinas de Luz"[^>]*>Pagar \$28\.52<\/button>/);
  });

  it('adds no confirm step: one button per row', () => {
    const html = render([hand('a', 17000)], [tips('l', 2550)]);
    expect(html.match(/<button/g)).toHaveLength(2);
  });
});
