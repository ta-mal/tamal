import type { OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { KitchenLineView, KitchenTicketView } from '../../../local/kitchenDocs';
import {
  type Held,
  failedToggle,
  hiddenKeys,
  keptToggles,
  overHeld,
  readHeld,
  readToggles,
  savedToggle,
  type Toggle,
  writtenReadyId,
} from './cocinaTaps';

/**
 * #1712: Cocina's own taps against what other screens do meanwhile. A "Listo" this screen wrote
 * must not keep its ticket hidden once the list read it (another screen may have sent a dish
 * back, or the server could not prove it, #1762); a dish tap whose save is done must give way to
 * the list at the next read, even when another screen's fact keeps the list from ever showing
 * what was tapped.
 */

const line = (id: string, done: boolean) => ({ id, done }) as unknown as KitchenLineView;
const ticket = (lineIds: string[], lines: KitchenLineView[]) =>
  ({ key: 'mesa-1', lineIds, lines }) as unknown as KitchenTicketView;
const mine = (over: boolean, read: boolean): Held => ({
  ticket: ticket(['P'], []),
  title: 'Mesa 1',
  over,
  read,
  eventId: null,
});

describe('Cocina taps on two screens (#1712, #1762)', () => {
  it('a written "Listo" hides its ticket only until the orders are read again', () => {
    const held = [mine(false, false)];
    expect([...hiddenKeys(held)]).toEqual(['mesa-1']);
    // Read again: the list is the truth (a dish sent back, a "Listo" not proven: it shows).
    const read = readHeld(held);
    expect(read).toEqual([mine(false, true)]);
    expect([...hiddenKeys(read)]).toEqual([]);
    // Nothing more to change: the same list, so the screen does not draw again.
    expect(readHeld(read)).toBe(read);
  });

  it('its "Deshacer" ends: it goes once read, else at the next read', () => {
    expect(overHeld([mine(false, true)], 'mesa-1')).toEqual([]);
    const waiting = overHeld([mine(false, false)], 'mesa-1');
    expect(waiting).toEqual([mine(true, false)]);
    expect([...hiddenKeys(waiting)]).toEqual(['mesa-1']);
    expect(readHeld(waiting)).toEqual([]);
    // Another ticket's tap is left as it was.
    expect(overHeld([mine(false, false)], 'mesa-2')).toEqual([mine(false, false)]);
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

describe('the "Listo" a tap wrote (#1762)', () => {
  const ready = (id: string, station: string) =>
    ({ id, kind: 'kitchen_ready', data: { station_id: station } }) as unknown as OrderEvent;
  it('is the order\'s last event when it is a "Listo" of the station', () => {
    expect(writtenReadyId({ events: [ready('a', 's1'), ready('b', 's1')] }, 's1')).toBe('b');
  });
  it('is none when the last event is of another station or another kind', () => {
    expect(writtenReadyId({ events: [ready('a', 's1'), ready('b', 's2')] }, 's1')).toBeNull();
    const sent = { id: 'c', kind: 'sent', data: {} } as unknown as OrderEvent;
    expect(writtenReadyId({ events: [ready('a', 's1'), sent] }, 's1')).toBeNull();
    expect(writtenReadyId({ events: [] }, 's1')).toBeNull();
  });
});
