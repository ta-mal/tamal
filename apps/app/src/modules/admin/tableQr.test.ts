import type { Area, Table, TablePayToken } from '@tamal/api-client';
import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { qrMatrix } from '../../manager/qrPath';
import { S } from '../../strings';
import { domainOf, payStateOf, qrLoadProblem, sheetPlan, stickers } from './tableQr';

const table = (id: string, label: string, sort_order = 0, area_id = 'a1'): Table => ({
  id,
  area_id,
  label,
  seats: null,
  sort_order,
  is_active: true,
  version: 1,
});
const area = (id: string, name: string, sort_order = 0): Area => ({
  id,
  location_id: 'loc',
  name,
  sort_order,
  is_active: true,
  version: 1,
});
const code = (table_id: string, token = 'q2sVb0mEYp9xK3TzA1cHfQ'): TablePayToken => ({
  table_id,
  token,
  url: `https://tamal.app/m#${token}`,
  created_at: '2026-12-14T10:00:00Z',
});

describe('the QR holds the url the server gave', () => {
  it('reads back as the same text', () => {
    const url = code('t1').url;
    const { size, dark } = qrMatrix(url);
    const scale = 6;
    const px = (size + 8) * scale;
    const rgba = new Uint8ClampedArray(px * px * 4).fill(255);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (!dark(x, y)) continue;
        for (let dy = 0; dy < scale; dy += 1) {
          for (let dx = 0; dx < scale; dx += 1) {
            const at = ((y + 4) * scale + dy) * px + (x + 4) * scale + dx;
            rgba.fill(0, at * 4, at * 4 + 3);
          }
        }
      }
    }
    expect(jsQR(rgba, px, px)?.data).toBe(url);
  });
});

describe('domainOf', () => {
  it('writes the address a guest could type, never the secret after the #', () => {
    expect(domainOf('https://tamal.app/m#q2sVb0mEYp9xK3TzA1cHfQ')).toBe('tamal.app');
  });
  it('gives nothing for an address that is not https', () => {
    expect(domainOf('http://tamal.app/m#x')).toBe('');
    expect(domainOf('javascript:alert(1)')).toBe('');
    expect(domainOf('not a url')).toBe('');
  });
});

describe('payStateOf', () => {
  it('is on or off as the server says', () => {
    expect(payStateOf(true)).toBe('on');
    expect(payStateOf(false)).toBe('off');
  });
});

describe('sheetPlan: what printing has to make', () => {
  const tables = [table('t1', '1'), table('t2', '2'), table('t3', '3')];
  it('makes nothing when every table has its code in hand', () => {
    const held = new Set(['t1', 't2', 't3']);
    expect(sheetPlan(tables, held, held)).toEqual({ make: [], replaces: 0 });
  });
  it('makes a code for a table without one and replaces nobody', () => {
    expect(sheetPlan(tables, new Set(['t1']), new Set(['t1']))).toEqual({
      make: ['t2', 't3'],
      replaces: 0,
    });
  });
  it('counts the stuck stickers it would kill: live on the server, not in hand', () => {
    expect(sheetPlan(tables, new Set(['t1']), new Set(['t1', 't2']))).toEqual({
      make: ['t2', 't3'],
      replaces: 1,
    });
  });
});

describe('stickers', () => {
  it('lists every table once, in the floor order, with its own code', () => {
    const areas = [area('a2', 'Terraza', 2), area('a1', 'Salón', 1)];
    const tables = [
      table('t3', 'T1', 1, 'a2'),
      table('t2', '2', 2, 'a1'),
      table('t1', '1', 1, 'a1'),
    ];
    const codes = new Map([
      ['t1', code('t1', 'aaaaaaaaaaaaaaaaaaaaaQ')],
      ['t2', code('t2', 'bbbbbbbbbbbbbbbbbbbbbQ')],
      ['t3', code('t3', 'cccccccccccccccccccccQ')],
    ]);
    const list = stickers(areas, tables, codes);
    expect(list.map((s) => s.table.label)).toEqual(['1', '2', 'T1']);
    expect(list.map((s) => s.code.table_id)).toEqual(['t1', 't2', 't3']);
  });
  it('leaves out a table whose code is not in hand', () => {
    const list = stickers(
      [area('a1', 'Salón')],
      [table('t1', '1'), table('t2', '2')],
      new Map([['t1', code('t1')]]),
    );
    expect(list.map((s) => s.table.label)).toEqual(['1']);
  });
});

describe('the QR line says a load problem in the room it has reserved', () => {
  const fallback = S.admin.floor.qr.loadError;
  it('says a short server message as it is', () => {
    expect(qrLoadProblem('No tienes permiso.', fallback)).toBe('No tienes permiso.');
  });
  it('says the usual text when the server message is longer than the room', () => {
    const long =
      'Algo falló al leer el estado de los códigos QR de esta sucursal; vuelve a intentarlo.';
    expect(qrLoadProblem(long, fallback)).toBe(fallback);
  });
  it('says the usual text when the server message is empty', () => {
    expect(qrLoadProblem('   ', fallback)).toBe(fallback);
  });
});

describe('the words', () => {
  const Q = S.admin.floor.qr;
  it('asks the question the issue asks', () => {
    expect(Q.rotateTitle).toBe('El código anterior dejará de funcionar. ¿Continuar?');
  });
});
