import { centavos, type ModifierGroup, type OrderLine } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { id, item } from '../../../local/fixtures.testing';
import { ItemSheet } from './ItemSheet';
import type { GroupRule } from './modifiers';

/**
 * #1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55): Cambiar on the
 * birthday flan made a courtesy. The sheet says what it can still change before anything is
 * typed; the note, the seat and the free options stay open, the quantity and the options that
 * cost something are locked, so Guardar never meets "Quítalo antes de cambiar el platillo".
 */

const EXTRAS: ModifierGroup = {
  id: id(620),
  name: 'Extras',
  min_select: 0,
  max_select: 2,
  version: 1,
  options: [
    { id: id(621), name: 'Con canela', price_delta: centavos(0) },
    { id: id(622), name: 'Bola de helado', price_delta: centavos(1500) },
  ],
};
const RULES: GroupRule[] = [{ group: EXTRAS, min: 0, max: 2, options: EXTRAS.options }];
const FLAN = { ...item(210, 'Flan napolitano', 4500), modifier_group_ids: [EXTRAS.id] };
const LINE = {
  id: id(5000),
  menu_item_id: FLAN.id,
  name: FLAN.name,
  qty: '1',
  price: 4500,
  modifiers: [],
  note: null,
  seat: null,
  discount: {
    kind: 'courtesy',
    reason_code: 'cumpleanos',
    at: '2026-12-27T20:00:00Z',
    by: id(300),
  },
} as unknown as OrderLine;

const sheet = (line: OrderLine) =>
  renderToStaticMarkup(
    <ItemSheet
      target={{ item: FLAN, rules: RULES, editing: { rowKey: 'r1', line } }}
      quickNotes={['Sin cebolla']}
      onSubmit={() => undefined}
      onRemove={() => undefined}
      onClose={() => undefined}
    />,
  );

/** The markup of the option whose name is `name`. */
const option = (markup: string, name: string): string =>
  markup.split('<label class="pos-opt">').find((part) => part.includes(name)) ?? '';
const button = (markup: string, label: string): string =>
  markup.split('<button').find((part) => part.includes(`aria-label="${label}"`)) ?? '';

describe('Cambiar on a line with a courtesy (#1838)', () => {
  it('says first what it can still change', () => {
    expect(sheet(LINE)).toContain(
      'Esta línea tiene un descuento. Para cambiar la cantidad o un extra con precio, quítalo primero. La nota sí puedes cambiarla.',
    );
  });

  it('locks the quantity and the priced option, and leaves the free option and the note open', () => {
    const markup = sheet(LINE);
    expect(button(markup, 'Más')).toContain('disabled=""');
    expect(option(markup, 'Bola de helado')).toContain('disabled=""');
    expect(option(markup, 'Con canela')).not.toContain('disabled=""');
    expect(markup).toContain('placeholder="Otra indicación"');
    const chip = markup.split('<button').find((part) => part.includes('>Sin cebolla<'));
    expect(chip).toBeDefined();
    expect(chip).not.toContain('disabled=""');
  });

  it('a line with no discount locks nothing and says nothing new', () => {
    const markup = sheet({ ...LINE, discount: null });
    expect(markup).not.toContain('Esta línea tiene un descuento');
    expect(button(markup, 'Más')).not.toContain('disabled=""');
    expect(option(markup, 'Bola de helado')).not.toContain('disabled=""');
  });
});
