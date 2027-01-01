import type { KitchenStatus, OrderEvent, OrderLine, StationKind } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { kitchenBar } from '../modules/pos/kitchen/closeStrings';
import { kitchenAllowedAuthorizationMessage } from '../pin/pinCrypto';
import { id, LOCATION_ID } from './fixtures.testing';
import { allowanceIds, allowedLines, recordKitchenClosedAllowed } from './kitchenAllowed';
import { openOrder } from './orderDocs';
import {
  kitchenNow,
  lineStationKinds,
  nextKitchenChange,
  settleDoc,
  splitClosedSend,
} from './kitchenClose';

/**
 * #1837 (proposed, "ultima-llamada"): what Mesas and Cocina show of the kitchen, read on this
 * tablet's estimate of the server's clock, and what Enviar does while the kitchen reads closed.
 */

const ZONE = 'America/Mexico_City'; // 22:45 there is 04:45 UTC the next day
const at = (iso: string) => Date.parse(iso);

const lastCall: KitchenStatus = {
  state: 'last_call',
  changed_at: '2026-12-27T04:30:00Z',
  minutes: 15,
  closes_at: '2026-12-27T04:45:00Z',
  ends_at: '2026-12-27T11:00:00Z',
  by: id(1),
};

describe('the bar on Mesas and Cocina at a fixed server clock', () => {
  it('reads amber "Última llamada · cocina cierra 22:45" before the close', () => {
    expect(kitchenBar(lastCall, at('2026-12-27T04:44:59Z'), ZONE)).toEqual({
      tone: 'last_call',
      text: 'Última llamada · cocina cierra 22:45',
    });
  });

  it('turns red "Cocina cerrada" by itself at closes_at, with no new pull', () => {
    expect(kitchenBar(lastCall, at('2026-12-27T04:45:00Z'), ZONE)).toEqual({
      tone: 'closed',
      text: 'Cocina cerrada',
    });
    // The screen asks to be read again at that very instant (the timer), and at the day's end.
    expect(nextKitchenChange(lastCall, at('2026-12-27T04:30:00Z'))).toBe(
      at('2026-12-27T04:45:00Z'),
    );
    expect(nextKitchenChange(lastCall, at('2026-12-27T04:45:00Z'))).toBe(
      at('2026-12-27T11:00:00Z'),
    );
  });

  it('shows nothing when open, from an older server (no kitchen), or at the next business day', () => {
    expect(kitchenBar({ state: 'open' }, at('2026-12-27T04:40:00Z'), ZONE)).toBeNull();
    expect(kitchenBar(null, at('2026-12-27T04:40:00Z'), ZONE)).toBeNull();
    expect(kitchenBar(lastCall, at('2026-12-27T11:00:00Z'), ZONE)).toBeNull();
    expect(nextKitchenChange(lastCall, at('2026-12-27T11:00:00Z'))).toBeNull();
  });

  it('a close by hand reads closed at once', () => {
    const closed: KitchenStatus = { ...lastCall, state: 'closed', minutes: null };
    expect(kitchenNow(closed, at('2026-12-27T04:31:00Z')).state).toBe('closed');
  });
});

describe('what the tablet keeps of the kitchen (snapshot, pulls, answers)', () => {
  const closed: KitchenStatus = {
    state: 'closed',
    changed_at: '2026-12-27T04:40:00Z',
    closes_at: '2026-12-27T04:40:00Z',
    ends_at: '2026-12-27T11:00:00Z',
    by: id(1),
  };

  it('a pull older than what the tablet holds never takes it back', () => {
    expect(settleDoc(closed, lastCall)).toBe(closed);
    expect(settleDoc(lastCall, closed)).toBe(closed);
  });

  it('a pull with no kitchen (an older server) reads open; a never-marked kitchen stands', () => {
    expect(settleDoc(closed, null)).toBeNull();
    expect(settleDoc(closed, { state: 'open' })).toEqual({ state: 'open' });
  });
});

const KINDS = new Map<string, StationKind>([
  [id(50), 'kitchen'],
  [id(51), 'bar'],
]);
const row = (key: string, station: string | null, parts: (string | null)[] = []) => ({
  key,
  line: {
    station_id: station,
    modifiers: parts.map((s) => ({ station_id: s })),
  } as unknown as OrderLine,
});

describe('Enviar while the kitchen reads closed', () => {
  const taco = row('taco', id(50));
  const agua = row('agua', id(51));

  it('a kitchen dish needs a manager’s PIN; a bar drink goes', () => {
    expect(splitClosedSend([taco, agua], 'closed', KINDS)).toEqual({ pin: [taco], free: [agua] });
  });

  it('during the last call (or open) every dish goes as before', () => {
    expect(splitClosedSend([taco, agua], 'last_call', KINDS)).toEqual({
      pin: [],
      free: [taco, agua],
    });
    expect(splitClosedSend([taco], 'open', KINDS).pin).toEqual([]);
  });

  it('a dish with no station, an unknown one, or a kitchen part counts as kitchen', () => {
    const none = row('none', null);
    const lost = row('lost', id(99));
    const combo = row('combo', id(51), [id(50)]);
    expect(splitClosedSend([none, lost, combo], 'closed', KINDS).pin).toEqual([none, lost, combo]);
    expect(lineStationKinds(combo.line, KINDS)).toEqual(['bar', 'kitchen']);
  });
});

describe('the allowance a manager’s PIN adds (kitchen_closed_allowed)', () => {
  it('names the person sending, the manager, the kitchen lines and the order’s cycle', () => {
    const actor = { by: id(3), deviceId: id(20), now: at('2026-12-27T04:50:00.123Z') };
    const location = { id: LOCATION_ID, timezone: ZONE, business_day_cutoff: '05:00' };
    const fresh = openOrder({ location, folio: 'A-0007', table: null }, { ...actor, now: 0 });
    const open = { ...fresh, reopen_count: 2 };
    const after = recordKitchenClosedAllowed(
      open,
      { eventId: id(900), lineIds: [id(70), id(71)], authorizedBy: id(4), proof: 'cHJvb2Y=' },
      actor,
    );
    const event = (after.events ?? []).find((e) => e.id === id(900));
    expect(event).toMatchObject({
      kind: 'kitchen_closed_allowed',
      by: id(3),
      authorized_by: id(4),
      authorization_proof: 'cHJvb2Y=',
      device_id: id(20),
      data: { line_ids: [id(70), id(71)], cycle: 2 },
    });
    expect(Date.parse(event?.at ?? '')).toBe(actor.now);
  });

  it('only a counted allowance lets its lines through (Cocina’s “Llegó con la cocina cerrada”)', () => {
    const ev = (n: number, ids: unknown, unproven?: boolean) =>
      ({
        id: id(n),
        kind: 'kitchen_closed_allowed',
        data: { line_ids: ids, cycle: 0 },
        ...(unproven === undefined ? {} : { unproven }),
      }) as unknown as OrderEvent;
    const doc = {
      events: [
        ev(1, [id(70)]),
        ev(2, [id(71)], true),
        ev(3, 'nope'),
        ev(4, ['ABCDEF00-0000-4000-8000-000000000072']),
        ev(5, [id(73), 7]),
        ev(6, [id(74), 'not-an-id']),
        ev(7, []),
      ],
    };
    // As the server: an event counts only when its list is non-empty and every entry is text in
    // canonical form; one bad entry, or a capital letter, lets nothing of that event through.
    expect([...allowedLines(doc)].sort()).toEqual([id(70)]);
  });

  it('the proof signs the v4 message with the cycle and the dishes in the event’s order', () => {
    const message = kitchenAllowedAuthorizationMessage(
      id(4),
      id(20),
      id(900),
      at('2026-12-27T04:50:00.123Z'),
      id(7),
      2,
      allowanceIds([id(71), id(70)]),
    );
    expect(message.split('\n')).toEqual([
      'tamal/pin-authorization/v4',
      id(4),
      id(20),
      'kitchen_allowed',
      id(900),
      String(at('2026-12-27T04:50:00.123Z')),
      id(7),
      '2',
      `${id(71)},${id(70)}`,
    ]);
  });
});
