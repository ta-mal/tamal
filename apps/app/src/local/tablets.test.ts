import type { TabletStatus } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { maySeeTablets, tabletRow, tabletsSummary } from './tablets';

// #1927 (proposed, "tablets-al-dia"; waiter loop r77): at closing a manager asks "¿todo al día?"
// of every tablet of the location; the server answers, the tablet only words it.

const NOW = '2026-12-28T03:05:00Z'; // 21:05 in Mexico City
const ZONE = 'America/Mexico_City';

function tablet(over: Partial<TabletStatus> = {}): TabletStatus {
  return {
    name: 'Caja',
    this_device: false,
    connected: true,
    last_seen_at: '2026-12-28T03:04:30Z',
    unsent: 0,
    ...over,
  };
}

describe('who may ask', () => {
  it('is whoever may reopen, as the server decides', () => {
    expect(maySeeTablets(['pos.sell', 'pos.reopen'])).toBe(true);
    expect(maySeeTablets(['pos.sell', 'pos.pay', 'reports.read'])).toBe(false);
    expect(maySeeTablets([])).toBe(false);
  });
});

describe('the summary line', () => {
  it('says every tablet is up to date when all are connected with nothing waiting', () => {
    const all = [tablet(), tablet({ name: 'Terraza' })];
    expect(tabletsSummary(all)).toEqual({ text: 'Todas las tablets al día', ok: true });
  });

  it('never calls a connected tablet whose count the server does not know up to date', () => {
    // its push keeps failing after it began (the report was emptied), or an older app
    const items = [tablet(), tablet({ name: 'Terraza', unsent: null })];
    expect(tabletsSummary(items)).toEqual({ text: '1 tablet sin confirmar', ok: false });
  });

  it('counts a tablet that went offline with a sale it did not upload', () => {
    const items = [
      tablet(),
      tablet({
        name: 'Terraza',
        connected: false,
        unsent: 1,
        last_seen_at: '2026-12-28T00:40:00Z',
      }),
    ];
    expect(tabletsSummary(items)).toEqual({ text: '1 tablet sin subir ventas', ok: false });
  });

  it('counts an offline tablet with nothing known waiting apart, and more than one in plural', () => {
    const items = [
      tablet({ name: 'A', unsent: 3 }),
      tablet({ name: 'B', unsent: 1, connected: false }),
      tablet({ name: 'C', connected: false, unsent: 0 }),
    ];
    expect(tabletsSummary(items)).toEqual({
      text: '2 tablets sin subir ventas · 1 tablet sin conexión',
      ok: false,
    });
    expect(
      tabletsSummary([tablet({ connected: false, last_seen_at: null, unsent: null })]).text,
    ).toBe('1 tablet sin conexión');
  });

  it('says so when no tablet is paired', () => {
    expect(tabletsSummary([])).toEqual({ text: 'No hay tablets vinculadas', ok: true });
  });
});

describe('a row', () => {
  it('reads "Al día" for a connected tablet with nothing waiting, and marks this one', () => {
    expect(tabletRow(tablet({ this_device: true }), NOW, ZONE)).toEqual({
      name: 'Caja · esta tablet',
      state: 'Al día',
      unsent: null,
      ok: true,
    });
  });

  it('says since when the server has not heard from an offline tablet, and what it holds', () => {
    const row = tabletRow(
      tablet({
        name: 'Terraza',
        connected: false,
        last_seen_at: '2026-12-28T00:40:00Z',
        unsent: 2,
      }),
      NOW,
      ZONE,
    );
    expect(row).toEqual({
      name: 'Terraza',
      state: 'Sin conexión desde 18:40',
      unsent: '2 sin subir',
      ok: false,
    });
  });

  it('names the day of a last contact before today, and a tablet never heard from', () => {
    const old = tabletRow(
      tablet({ connected: false, last_seen_at: '2026-12-26T22:15:00Z', unsent: null }),
      NOW,
      ZONE,
    );
    expect(old.state).toBe('Sin conexión desde el 26 dic, 16:15');
    expect(old.ok).toBe(false);
    const never = tabletRow(
      tablet({ connected: false, last_seen_at: null, unsent: null }),
      NOW,
      ZONE,
    );
    expect(never.state).toBe('Sin conexión');
  });

  it('says a connected tablet of unknown count is connected and unconfirmed', () => {
    expect(tabletRow(tablet({ unsent: null }), NOW, ZONE)).toEqual({
      name: 'Caja',
      state: 'Conectada · sin confirmar',
      unsent: null,
      ok: false,
    });
  });

  it('says a connected tablet still holding sales is connected, not up to date', () => {
    expect(tabletRow(tablet({ unsent: 1 }), NOW, ZONE)).toEqual({
      name: 'Caja',
      state: 'Conectada',
      unsent: '1 sin subir',
      ok: false,
    });
  });
});
