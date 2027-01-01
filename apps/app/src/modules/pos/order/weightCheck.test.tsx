import type { MenuItem } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ItemSheet } from './ItemSheet';
import { asksToConfirm, showsWeightQuestion, WEIGHT_CHIPS } from './weightCheck';

/**
 * TM-2102 (proposed, recommended default, waiter loop r115): "35" typed for "0.35" kg of
 * arrachera was added at $16,800.00 with no question. The sheet now offers the usual weights as
 * chips and asks once before a weight over 5 kg or a line over $2,000.00.
 */

describe('when the weight sheet asks "¿Seguro?" (TM-2102)', () => {
  it.each([
    ['35.000', 1_680_000, true], // the slip: 35 kg at $480 a kilo
    ['5.001', 50_000, true], // over 5 kg, however cheap
    ['5.000', 50_000, false], // 5 kg itself is not over
    ['4.000', 200_001, true], // over $2,000.00, however light
    ['4.000', 200_000, false], // $2,000.00 itself is not over
    ['0.350', 16_800, false], // the normal third of a kilo
    ['1.000', 48_000, false],
    ['1000.000', 100, true],
  ] as const)('%s kg charging %i centavos asks: %s', (kilos, centavos, asks) => {
    expect(asksToConfirm(kilos, centavos)).toBe(asks);
  });

  it('reads the weight as text, never as a float ("5.0001" is over 5 kg)', () => {
    expect(asksToConfirm('5.0001', 0)).toBe(true);
    expect(asksToConfirm('05', 0)).toBe(false);
  });

  it('a note typed past 80 while it asks brings back the normal footer (TM-2271: nothing lost)', () => {
    expect(showsWeightQuestion(true, true, false)).toBe(true);
    expect(showsWeightQuestion(true, true, true)).toBe(false);
    expect(showsWeightQuestion(false, true, false)).toBe(false);
    expect(showsWeightQuestion(true, false, false)).toBe(false);
  });
});

const arrachera = {
  id: 'arrachera',
  name: 'Arrachera al kilo',
  category_id: 'c',
  price: 48000,
  sold_by_weight: true,
  modifier_group_ids: [],
} as unknown as MenuItem;

const sheet = (item: MenuItem) =>
  renderToStaticMarkup(
    <ItemSheet
      target={{ item, rules: [] }}
      quickNotes={[]}
      onSubmit={() => undefined}
      onRemove={() => undefined}
      onClose={() => undefined}
    />,
  );

describe('the quick weights of a dish sold by weight (TM-2102)', () => {
  it('are 0.25, 0.5, 0.75 and 1 kg', () => {
    expect(WEIGHT_CHIPS).toEqual(['0.25', '0.5', '0.75', '1']);
  });

  it('show as chips above the typed field, which stays', () => {
    const markup = sheet(arrachera);
    const chips = ['0.25 kg', '0.5 kg', '0.75 kg', '1 kg'].map((label) =>
      markup.indexOf(`>${label}</button>`),
    );
    expect(chips.every((at) => at >= 0)).toBe(true);
    expect(chips).toEqual([...chips].sort((a, b) => a - b));
    const field = markup.indexOf('inputMode="decimal"');
    expect(field).toBeGreaterThan(Math.max(...chips));
  });

  it('a dish sold by count has none', () => {
    expect(sheet({ ...arrachera, sold_by_weight: false })).not.toContain('0.25 kg');
  });
});
