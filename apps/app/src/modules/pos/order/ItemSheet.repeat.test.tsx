import type { MenuItem, ModifierGroup, OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ItemSheet } from './ItemSheet';
import { rulesOf } from './modifiers';

/**
 * #1905 (waiter loop r70): a combo line that took Pastor twice opens with Pastor counted twice:
 * the option reads "2", has a "−" beside it, and the button's amount charges the $5.00 extra
 * twice ($99.00 + 2 x $5.00 = $109.00), as the order and the server do.
 */

const tacos = {
  id: 'tacos',
  name: 'Tacos del paquete',
  min_select: 2,
  max_select: 2,
  options: [
    { id: 'pastor', name: 'Pastor', price_delta: 500, sort_order: 0 },
    { id: 'bistec', name: 'Bistec', price_delta: 0, sort_order: 1 },
  ],
} as unknown as ModifierGroup;
const combo = {
  id: 'paquete',
  name: 'Paquete 2 tacos',
  category_id: 'c',
  price: 9900,
  modifier_group_ids: ['tacos'],
} as unknown as MenuItem;
const line = {
  id: 'l1',
  menu_item_id: 'paquete',
  name: 'Paquete 2 tacos',
  qty: '1',
  price: 9900,
  modifiers: [{ group_id: 'tacos', option_id: 'pastor', name: 'Pastor', price_delta: 500, qty: 2 }],
} as unknown as OrderLine;

const html = () =>
  renderToStaticMarkup(
    <ItemSheet
      target={{
        item: combo,
        rules: rulesOf(combo, { tacos }),
        editing: { rowKey: 'r1', line },
      }}
      quickNotes={[]}
      onSubmit={() => undefined}
      onRemove={() => undefined}
      onClose={() => undefined}
    />,
  );

describe('the dish sheet of a line that took an option twice (#1905)', () => {
  it('charges the extra twice: $109.00', () => {
    expect(html()).toContain('$109.00');
  });

  it('shows Pastor counted twice with a "−" to take one off', () => {
    const markup = html();
    expect(markup).toContain('pos-opt-count');
    expect(markup).toMatch(/class="pos-opt-count"[^>]*>2</);
    expect(markup).toContain('aria-label="Uno menos de Pastor"');
    expect(markup).not.toContain('aria-label="Uno menos de Bistec"');
  });
});
