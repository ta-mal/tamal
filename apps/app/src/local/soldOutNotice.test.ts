import { describe, expect, it } from 'vitest';
import { noticeText } from '../modules/pos/kitchen/soldOutStrings';
import type { MenuEntry, MenuSection } from './queries';
import {
  businessDayOf,
  dismissed,
  nextDay,
  nextNotice,
  noticeToShow,
  type NoticeState,
} from './soldOutNotice';

/** The demo location: Mexico City (UTC-6 in December), the corte at 5:00. */
const PLACE = { timeZone: 'America/Mexico_City', cutoff: '05:00' };
const iso = (s: string): number => Date.parse(s);

function dish(id: string, name: string, extra: Partial<MenuEntry> = {}): MenuEntry {
  return { id, name, price: 1000, available: true, ...extra };
}
const out = (id: string, name: string, endsAt: string | null, since: string): MenuEntry =>
  dish(id, name, { available: false, soldOut: { since, ends_at: endsAt, by: null } });
const menu = (...items: MenuEntry[]): MenuSection[] => [{ id: 'c', name: 'Platos', items }];

const NIGHT = '2026-12-26T03:04:00.000Z'; // 21:04 on the 26th, Mexico City
const CORTE = '2026-12-27T11:00:00.000Z'; // 5:00 on the 27th

describe('the business day is the corte boundary on the server clock (#1740)', () => {
  it('one minute before the cutoff is still yesterday, the cutoff starts the day', () => {
    expect(businessDayOf(iso('2026-12-27T10:59:00Z'), PLACE)).toBe('2026-12-26');
    expect(businessDayOf(iso('2026-12-27T11:00:00Z'), PLACE)).toBe('2026-12-27');
  });
  it('nextDay steps over a month end', () => {
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
  });
});

describe('nextNotice', () => {
  const night = menu(
    out('a', 'Flan', CORTE, NIGHT),
    out('b', 'Pozole', null, NIGHT),
    dish('c', 'Taco'),
  );
  const morning = menu(dish('a', 'Flan'), out('b', 'Pozole', null, NIGHT), dish('c', 'Taco'));

  it('the first reading remembers and says nothing', () => {
    const state = nextNotice(null, night, '2026-12-26', PLACE);
    expect(state.notice).toBeNull();
    expect(state.seen.map((s) => [s.name, s.kept])).toEqual([
      ['Flan', false],
      ['Pozole', true],
    ]);
  });

  it('the same business day says nothing, whatever the tablet reads', () => {
    const before = nextNotice(
      null,
      night,
      businessDayOf(iso('2026-12-27T10:59:00Z'), PLACE),
      PLACE,
    );
    const again = nextNotice(
      before,
      menu(dish('a', 'Flan'), dish('b', 'Pozole')),
      businessDayOf(iso('2026-12-27T10:59:30Z'), PLACE),
      PLACE,
    );
    expect(again.notice).toBeNull();
    expect(again.seen).toEqual([]);
  });

  it('the first reading after the cutoff names what came back and what stays', () => {
    const before = nextNotice(
      null,
      night,
      businessDayOf(iso('2026-12-27T10:59:00Z'), PLACE),
      PLACE,
    );
    const after = nextNotice(before, morning, businessDayOf(iso(CORTE), PLACE), PLACE);
    expect(after.notice).toEqual({
      day: '2026-12-27',
      from: '2026-12-26',
      back: ['Flan'],
      still: ['Pozole'],
      dismissed: false,
    });
    expect(noticeToShow(after, '2026-12-27')).toBe(after.notice);
    // the next business day it is old news
    expect(noticeToShow(after, '2026-12-28')).toBeNull();
  });

  it('a mark ended on the server clock counts as back before the tablet clears it', () => {
    const before = nextNotice(null, night, '2026-12-26', PLACE);
    // the day rolled over, the sync cycle has not cleared the flan's mark yet
    const after = nextNotice(before, night, '2026-12-27', PLACE, iso(CORTE) + 1000);
    expect(after.notice?.back).toEqual(['Flan']);
    expect(after.seen.map((s) => s.name)).toEqual(['Pozole']);
    // the same reading one second before the corte is still agotado
    const early = nextNotice(before, night, '2026-12-27', PLACE, iso(CORTE) - 1000);
    expect(early.notice).toBeNull();
  });

  it('what was remembered at another location is not this one\u2019s', () => {
    const here = { ...PLACE, locationId: 'loc-1' };
    const before = nextNotice(null, night, '2026-12-26', here);
    expect(before.location).toBe('loc-1');
    const paired = nextNotice(before, morning, '2026-12-27', { ...PLACE, locationId: 'loc-2' });
    expect(paired.notice).toBeNull();
    expect(paired.location).toBe('loc-2');
    expect(nextNotice(before, morning, '2026-12-27', here).notice?.back).toEqual(['Flan']);
  });

  it('a dish put back by hand in the evening never counts as one that came back', () => {
    const evening = nextNotice(null, night, '2026-12-26', PLACE);
    const handed = nextNotice(
      evening,
      menu(dish('a', 'Flan'), dish('b', 'Pozole')),
      '2026-12-26',
      PLACE,
    );
    const after = nextNotice(handed, morning, '2026-12-27', PLACE);
    expect(after.notice).toBeNull();
  });

  it('nothing came back: no notice, even if dishes stay agotado', () => {
    const before = nextNotice(null, menu(out('b', 'Pozole', null, NIGHT)), '2026-12-26', PLACE);
    expect(nextNotice(before, morning, '2026-12-27', PLACE).notice).toBeNull();
  });

  it('a dish marked again this morning is neither back nor "still"', () => {
    const before = nextNotice(null, night, '2026-12-26', PLACE);
    const now = menu(
      out('a', 'Flan', '2026-12-28T11:00:00.000Z', '2026-12-27T12:00:00.000Z'),
      out('b', 'Pozole', null, NIGHT),
      out('c', 'Taco', null, '2026-12-27T12:30:00.000Z'),
    );
    expect(nextNotice(before, now, '2026-12-27', PLACE).notice).toBeNull();
  });

  it('a dish kept since an earlier day, or by the back office (no clock), is still agotado', () => {
    const before = nextNotice(null, night, '2026-12-26', PLACE);
    const now = menu(
      dish('a', 'Flan'),
      dish('b', 'Pozole', { available: false }),
      out('d', 'Mole', null, '2026-12-27T12:30:00.000Z'),
    );
    expect(nextNotice(before, now, '2026-12-27', PLACE).notice?.still).toEqual(['Pozole']);
  });

  it('a dish archived overnight is not "back"; a clock that went back changes nothing', () => {
    const before = nextNotice(null, night, '2026-12-26', PLACE);
    expect(nextNotice(before, menu(dish('c', 'Taco')), '2026-12-27', PLACE).notice).toBeNull();
    expect(nextNotice(before, morning, '2026-12-25', PLACE)).toBe(before);
  });

  it('dismissing keeps it from showing again', () => {
    const before = nextNotice(null, night, '2026-12-26', PLACE);
    const after = nextNotice(before, morning, '2026-12-27', PLACE);
    const seen: NoticeState = dismissed(after);
    expect(noticeToShow(seen, '2026-12-27')).toBeNull();
    expect(noticeToShow(nextNotice(seen, morning, '2026-12-27', PLACE), '2026-12-27')).toBeNull();
  });
});

describe('noticeText', () => {
  it('says it as the ticket asks, in singular and plural', () => {
    expect(noticeText(['A', 'B', 'C'], ['Pozole'], true)).toBe(
      'Ayer se agotaron 3 platillos; hoy ya están a la venta. 1 sigue agotado: Pozole.',
    );
    expect(noticeText(['A'], [], true)).toBe('Ayer se agotó 1 platillo; hoy ya está a la venta.');
    expect(noticeText(['A'], ['x', 'y'], false)).toBe(
      'Antes de hoy se agotó 1 platillo; hoy ya está a la venta. 2 siguen agotados: x, y.',
    );
    expect(noticeText(['A'], ['a', 'b', 'c', 'd', 'e'], true)).toContain('a, b, c y 2 más.');
  });
});
