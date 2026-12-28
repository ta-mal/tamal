import { describe, expect, it } from 'vitest';
import type { KitchenLineView, KitchenTicketView } from '../../../local/kitchenDocs';
import {
  type Held,
  keptHeld,
  failedToggle,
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
    const taps = new Map<string, Toggle>([
      ['mesa-1:G', { done: false, saved: false, tap: 1, after: 0 }],
    ]);
    expect([...keptToggles(taps, [ticket([], [line('G', true)])])]).toHaveLength(1);
    expect([...keptToggles(taps, [ticket(['G'], [line('G', false)])])]).toEqual([]);
    expect([...readToggles(taps, 9)]).toHaveLength(1);
  });

  it('a dish tap whose save is done gives way to the list at the next read after the write', () => {
    // Screen A took G back; screen B's own "Listo" for G arrived after: the list keeps G done.
    const taps = new Map<string, Toggle>([
      ['mesa-1:G', { done: false, saved: false, tap: 1, after: 0 }],
    ]);
    // The write made the count 5; the orders on screen were asked for at 4 (a read already under
    // way when it saved, which shows G as it was): the tap stays until a read at 5 or later.
    const saved = savedToggle(taps, 'mesa-1:G', 1, 5, 4);
    expect(saved.get('mesa-1:G')).toEqual({ done: false, saved: true, tap: 1, after: 5 });
    expect([...readToggles(saved, 4)]).toHaveLength(1);
    expect([...readToggles(saved, 5)]).toEqual([]);
    // The orders on screen were asked for after the write: they already show the truth.
    expect([...savedToggle(taps, 'mesa-1:G', 1, 5, 5)]).toEqual([]);
    // A tap the screen dropped meanwhile (its save failed) stays dropped.
    expect([...savedToggle(new Map(), 'mesa-1:G', 1, 5, 4)]).toEqual([]);
  });

  it('an older tap on a dish never touches the newer tap on it', () => {
    // "Hecho" saved late; meanwhile the list showed it and "Deshacer" was tapped (tap 2).
    const newer = new Map<string, Toggle>([
      ['mesa-1:G', { done: false, saved: false, tap: 2, after: 0 }],
    ]);
    expect(savedToggle(newer, 'mesa-1:G', 1, 5, 9)).toBe(newer);
    expect(failedToggle(newer, 'mesa-1:G', 1)).toBe(newer);
    expect([...failedToggle(newer, 'mesa-1:G', 2)]).toEqual([]);
  });
});
