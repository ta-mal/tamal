import type { MenuItem, ModifierGroup } from '@tamal/api-client';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, render } from './hookHarness.testing';
import type { Choice } from './ItemSheet';
import { rulesOf } from './modifiers';
import { QuickForm } from './QuickSheet';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('./hookHarness.testing')).hooks,
  useId: () => 'sheet',
}));

/**
 * TM-2317 (proposed, recommended default, blind loop r165): on a dish of more than one unit
 * ("orden de 3") a quick-note chip is for all of the units at once, it stays lit, and one tapped
 * before the required choice (tortilla) is kept. The "Solo 2 · Solo 1" narrowing lives in the
 * notice after the add (unitNote.test.ts, narrowNotice.test.ts).
 */

const tortilla = {
  id: 'tortilla',
  name: 'Tortilla',
  min_select: 1,
  max_select: 1,
  options: [
    { id: 'maiz', name: 'Maíz', price_delta: 0, sort_order: 0 },
    { id: 'harina', name: 'Harina', price_delta: 500, sort_order: 1 },
  ],
} as unknown as ModifierGroup;
const tacos = {
  id: 'tacos',
  name: 'Tacos al pastor (orden de 3)',
  category_id: 'c',
  price: 6500,
  modifier_group_ids: ['tortilla'],
} as unknown as MenuItem;

const sent: Choice[] = [];
const quickNotes = ['Sin cebolla', 'Sin cilantro'];
const sheet = () =>
  render(() =>
    QuickForm({
      target: { item: tacos, rules: rulesOf(tacos, { tortilla }), mode: 'note' },
      quickNotes,
      onSubmit: (choice) => {
        sent.push(choice);
      },
      onClose: () => undefined,
    }),
  );

type Props = Record<string, unknown>;
const propsOf = (node: unknown): Props | null =>
  typeof node === 'object' && node !== null && 'props' in node
    ? (node as ReactElement<Props>).props
    : null;

/** Every element in the tree of a render, whose own props say `match`. */
function find(node: ReactNode, match: (props: Props) => boolean, found: Props[] = []): Props[] {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) find(child, match, found);
    return found;
  }
  const props = propsOf(node);
  if (props === null) return found;
  if (match(props)) found.push(props);
  for (const value of Object.values(props)) {
    if (typeof value === 'object' && value !== null) find(value as ReactNode, match, found);
  }
  return found;
}

const chip = (name: string) => {
  const [found] = find(
    sheet(),
    (props) => props.className === 'pos-chip' && props.children === name,
  );
  if (found === undefined) throw new Error(`no chip ${name}`);
  return found;
};
const tapChip = (name: string) => {
  (chip(name).onClick as () => void)();
};
const tapTortilla = (name: string) => {
  const [option] = find(
    sheet(),
    (props) => (props.option as { name?: string } | undefined)?.name === name,
  );
  if (option === undefined) throw new Error(`no option ${name}`);
  (option.onToggle as () => void)();
  (option.onTap as (event: { detail: number }) => void)({ detail: 1 });
};
const footer = () => {
  const [button] = find(
    (sheet() as ReactElement<Props>).props.footer as ReactNode,
    (props) => props.type === 'submit',
  );
  return button;
};

beforeEach(() => {
  mount();
  sent.length = 0;
});

describe('a quick note on a dish of 3 units (TM-2317)', () => {
  it('is for all the units: the chip added after the tortilla sends the plain note, one tap', () => {
    sheet();
    tapTortilla('Maíz');
    expect(sent).toHaveLength(0);
    tapChip('Sin cebolla');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.note).toBe('Sin cebolla');
    expect(sent[0]?.options).toEqual([{ optionId: 'maiz' }]);
  });

  it('lights when tapped before the tortilla, and the footer no longer says "Escribe una nota"', () => {
    sheet();
    expect(chip('Sin cebolla')['aria-pressed']).toBe(false);
    tapChip('Sin cebolla');
    expect(chip('Sin cebolla')['aria-pressed']).toBe(true);
    expect(sent).toHaveLength(0);
    // The required choice is still missing, and says so; it is never "Escribe una nota".
    expect(JSON.stringify(footer()?.children)).not.toContain('Escribe una nota');
  });

  it('keeps a chip tapped before the tortilla: the tortilla tap adds the dish with it', () => {
    sheet();
    tapChip('Sin cebolla');
    tapTortilla('Maíz');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.note).toBe('Sin cebolla');
  });

  it('a second tap on a lit chip takes it off again', () => {
    sheet();
    tapChip('Sin cebolla');
    tapChip('Sin cebolla');
    expect(chip('Sin cebolla')['aria-pressed']).toBe(false);
  });

  it('asks no "¿A cuántos?" row: the chip tap never hides behind a count', () => {
    sheet();
    tapChip('Sin cebolla');
    expect(find(sheet(), (props) => props['aria-label'] === '¿A cuántos?')).toHaveLength(0);
  });
});
