import { describe, expect, it } from 'vitest';
import type { KitchenLineView, KitchenTicketView } from '../../../local/kitchenDocs';
import {
  type Held,
  keptHeld,
  keptToggles,
  readToggles,
  savedHeld,
  savedToggle,
  type Toggle,
} from './cocinaTaps';

/**
 * #1712: Cocina's own taps against what other screens do meanwhile. A "Listo" this screen saved
 * must not keep its ticket hidden once the list shows a dish another screen sent back; a dish tap
 * whose save is done must give way to the list at the next read, even when another screen's fact
 * keeps the list from ever showing what was tapped.
 */

const line = (id: string, done: boolean) => ({ id, done }) as unknown as KitchenLineView;
const ticket = (lineIds: string[], lines: KitchenLineView[]) =>
  ({ key: 'mesa-1', lineIds, lines }) as unknown as KitchenTicketView;

describe('Cocina taps on two screens (#1712)', () => {
  it('a saved "Listo" stops hiding its ticket once another screen sent a dish back', () => {
    // Screen A tapped the last dish (P): its "Listo" names only P. Screen B sent G back meanwhile.
    const held: Held[] = [{ ticket: ticket(['P'], []), title: 'Mesa 1', saved: true }];
    const listed = ticket(['G'], [line('G', false), line('P', true)]);
    expect(keptHeld(held, [listed])).toEqual([]);
  });

  it('a "Listo" saving after another screen sent a dish back shows its ticket at once', () => {
    // B's dish recall reached the list before A's save was done: no later change will come.
    const held: Held[] = [{ ticket: ticket(['P'], []), title: 'Mesa 1', saved: false }];
    const listed = ticket(['G', 'P'], [line('G', false), line('P', false)]);
    expect(savedHeld(held, ticket(['P'], []), [listed])).toEqual([]);
    // The list has not read anything yet: hidden, saved.
    const stale = ticket(['P'], [line('G', true), line('P', false)]);
    expect(savedHeld(held, ticket(['P'], []), [stale])).toEqual([{ ...held[0], saved: true }]);
  });

  it('a saved "Listo" stays hidden while the list has not read it yet', () => {
    const held: Held[] = [{ ticket: ticket(['P'], []), title: 'Mesa 1', saved: true }];
    const stale = ticket(['P'], [line('G', true), line('P', false)]);
    expect(keptHeld(held, [stale])).toEqual(held);
    expect(keptHeld(held, [])).toEqual([]);
  });

  it('a dish tap still saving shows its state until the list reads it', () => {
    const taps = new Map<string, Toggle>([['mesa-1:G', { done: false, saved: false }]]);
    expect([...keptToggles(taps, [ticket([], [line('G', true)])])]).toHaveLength(1);
    expect([...keptToggles(taps, [ticket(['G'], [line('G', false)])])]).toEqual([]);
    expect([...readToggles(taps)]).toHaveLength(1);
  });

  it('a dish tap whose save is done gives way to the list at the next read of the orders', () => {
    // Screen A took G back; screen B's own "Listo" for G arrived after: the list keeps G done.
    const taps = new Map<string, Toggle>([['mesa-1:G', { done: false, saved: false }]]);
    const saved = savedToggle(taps, 'mesa-1:G', false);
    expect(saved.get('mesa-1:G')).toEqual({ done: false, saved: true });
    expect([...readToggles(saved)]).toEqual([]);
    // Read again before the save was done: the list already shows the truth.
    expect([...savedToggle(taps, 'mesa-1:G', true)]).toEqual([]);
    // A tap the screen dropped meanwhile (its save failed) stays dropped.
    expect([...savedToggle(new Map(), 'mesa-1:G', false)]).toEqual([]);
  });
});
