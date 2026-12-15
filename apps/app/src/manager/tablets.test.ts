import { describe, expect, it } from 'vitest';
import type { Device } from '@tamal/api-client';
import {
  ACTIVE_TABLETS,
  activeTablets,
  deviceKind,
  nameTaken,
  newlyPaired,
  notedTablet,
  pairedFor,
  pairedOn,
  seenText,
  withoutTablet,
} from './tablets';

const NOW = Date.parse('2026-12-12T18:00:00Z');

function device(over: Partial<Device>): Device {
  return {
    id: 'd',
    name: 'Caja',
    location_id: 'l1',
    platform: 'web',
    app_version: '0.1.0',
    folio_prefix: 'A',
    paired_at: '2026-12-01T12:00:00Z',
    paired_by: 'u',
    last_seen_at: null,
    revoked_at: null,
    ...over,
  };
}

describe('the list of paired tablets', () => {
  it('shows only tablets still paired, by name', () => {
    const list = activeTablets([
      device({ id: '1', name: 'Caja 2' }),
      device({ id: '2', name: 'Barra', revoked_at: '2026-12-10T00:00:00Z' }),
      device({ id: '3', name: 'caja 10' }),
      device({ id: '4', name: 'Caja 1' }),
    ]);
    expect(list.map((d) => d.name)).toEqual(['Caja 1', 'Caja 2', 'caja 10']);
  });

  it('says when each tablet was last heard from, in words', () => {
    // Not known is not "never": the real API does not record it yet, so nothing is claimed.
    expect(seenText(null, NOW)).toBeNull();
    expect(seenText('2026-12-12T17:59:30Z', NOW)).toBe('Se conectó hace un momento');
    expect(seenText('2026-12-12T17:57:00Z', NOW)).toBe('Se conectó hace 3 minutos');
    expect(seenText('2026-12-12T15:00:00Z', NOW)).toBe('Se conectó hace 3 horas');
    expect(seenText('2026-12-09T18:00:00Z', NOW)).toBe('Se conectó hace 3 días');
    // A clock ahead of the tablet's says "a moment", never "in 2 minutes".
    expect(seenText('2026-12-12T18:02:00Z', NOW)).toBe('Se conectó hace un momento');
  });

  it('dates the pairing in Mexican Spanish, with the hour, so a pairing nobody made stands out', () => {
    expect(pairedOn('2026-12-01T12:00:00Z', 'UTC')).toBe('Vinculada el 1 dic 2026, 12:00');
    expect(pairedOn('2026-12-01T21:05:00Z', 'America/Mexico_City')).toBe(
      'Vinculada el 1 dic 2026, 15:05',
    );
  });

  it('says what kind of device paired, as the device reported it', () => {
    // The device says it itself (nothing proves it), so the line says "Dice ser".
    expect(deviceKind(device({ platform: 'android', app_version: '1.4.0' }))).toBe(
      'Dice ser Android · app 1.4.0',
    );
    expect(deviceKind(device({ platform: 'ios', app_version: '1.4.0' }))).toBe(
      'Dice ser iPad o iPhone · app 1.4.0',
    );
    expect(deviceKind(device({ platform: 'macos', app_version: '2' }))).toBe(
      'Dice ser Mac · app 2',
    );
    expect(deviceKind(device({ platform: 'windows', app_version: '2' }))).toBe(
      'Dice ser Windows · app 2',
    );
    expect(deviceKind(device({ platform: 'web', app_version: '0.1.0' }))).toBe(
      'Dice ser Navegador · app 0.1.0',
    );
  });

  it('cuts a very long version the device sent, so it cannot push the row apart', () => {
    const line = deviceKind(device({ platform: 'web', app_version: 'x'.repeat(64) }));
    expect(line.length).toBeLessThanOrEqual('Dice ser Navegador · app '.length + 24);
    expect(line.endsWith('…')).toBe(true);
  });

  it('shows only the characters of a version number: nothing invisible, reversed or stacked', () => {
    const shown = (v: string) => deviceKind(device({ platform: 'web', app_version: v }));
    expect(shown('1.4.0+build_7-rc')).toBe('Dice ser Navegador · app 1.4.0+build_7-rc');
    // Right-to-left override, zero-width space and stacked accents are dropped.
    expect(shown('‮1.4​.0')).toBe('Dice ser Navegador · app 1.4.0');
    expect(shown('1́̂̃̄.0')).toBe('Dice ser Navegador · app 1.0');
    // Nothing left to show: a question mark, never an empty or invisible version.
    expect(shown('‮​')).toBe('Dice ser Navegador · app ?');
    expect(shown('ñ😀')).toBe('Dice ser Navegador · app ?');
  });

  it('a name is taken only within its own location, whatever the case or spaces', () => {
    const list = [
      device({ id: '1', name: 'Caja 1', location_id: 'centro' }),
      device({ id: '2', name: 'Barra', location_id: 'norte' }),
    ];
    expect(nameTaken(list, '  caja 1 ', 'centro')?.name).toBe('Caja 1');
    expect(nameTaken(list, 'Caja 1', 'norte')).toBeUndefined();
    expect(nameTaken(list, 'Caja 2', 'centro')).toBeUndefined();
  });

  it('a tablet that appears is the QR’s own only when it was paired with that QR (#653)', () => {
    const added = [device({ id: '9', name: 'Caja 3', pairing_code_id: 'qr-1' })];
    expect(pairedFor(added, { codeId: 'qr-1' })).toBe(true);
    expect(pairedFor(added, { codeId: 'qr-2' })).toBe(false);
    expect(pairedFor(added, null)).toBe(false);
  });

  it('the same name and place from another QR is not the QR on screen (#653)', () => {
    // Another manager's QR for "Caja 3" in the same place: it must not close this QR.
    const added = [device({ id: '9', name: 'Caja 3', location_id: 'norte', pairing_code_id: 'x' })];
    expect(pairedFor(added, { codeId: 'mine' })).toBe(false);
    // A tablet paired before the server said which QR (no id) is nobody's own.
    expect(pairedFor([device({ id: '8', name: 'Caja 3' })], { codeId: 'mine' })).toBe(false);
  });

  it('a server that sends no ids closes nothing (undefined is never a match)', () => {
    const none = { codeId: undefined } as unknown as { codeId: string };
    expect(pairedFor([device({ id: '8' })], none)).toBe(false);
  });

  it('the note names the QR’s own tablet when several appeared in one look', () => {
    const added = [
      device({ id: '1', name: 'Barra 1', pairing_code_id: 'a' }),
      device({ id: '2', name: 'Barra 2', pairing_code_id: 'b' }),
      device({ id: '3', name: 'Caja 9', pairing_code_id: 'mine' }),
    ];
    expect(notedTablet(added, { codeId: 'mine' })?.id).toBe('3');
    // No QR on screen, or none of them its own: the first, as before.
    expect(notedTablet(added, null)?.id).toBe('1');
    expect(notedTablet(added, { codeId: 'other' })?.id).toBe('1');
    expect(notedTablet([], null)).toBeUndefined();
  });

  it('asks the server for active tablets only (#653)', () => {
    expect(ACTIVE_TABLETS).toEqual({ query: { active: true } });
  });

  it('a look-alike spelling of a name counts as the same name', () => {
    // Pinned, not new: the collator already folds these (#639 item 6), whatever the engine.
    const list = [device({ id: '1', name: 'Café 1', location_id: 'centro' })];
    expect(nameTaken(list, 'Café 1', 'centro')?.id).toBe('1');
    expect(nameTaken(list, 'Café 1', 'centro')?.id).toBe('1');
    expect(nameTaken(list, 'Café １', 'centro')?.id).toBe('1');
  });

  it('drops one tablet from the list by id', () => {
    const list = [device({ id: '1' }), device({ id: '2', name: 'Barra' })];
    expect(withoutTablet(list, '1').map((d) => d.id)).toEqual(['2']);
    expect(withoutTablet(list, 'x')).toHaveLength(2);
  });

  it('notices the tablets that appeared since the last look', () => {
    const before = [device({ id: '1' })];
    const after = [device({ id: '1' }), device({ id: '2', name: 'Caja 2' })];
    expect(newlyPaired(before, after).map((d) => d.name)).toEqual(['Caja 2']);
    expect(newlyPaired(null, after)).toEqual([]);
  });
});
