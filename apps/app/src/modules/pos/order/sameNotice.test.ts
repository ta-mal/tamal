import { describe, expect, it } from 'vitest';
import type { Order } from '@tamal/api-client';
import type { RepeatResult } from '../../../local/orderRepeat';
import { askSame, sameNotice } from './sameNotice';

const bill = { id: 'old' } as Order;
const made = { id: 'new' } as Order;
const result = (over: Partial<RepeatResult>): RepeatResult => ({
  order: made,
  added: ['a'],
  pieces: 1,
  skipped: [],
  ...over,
});

describe('askSame (the sheet after the table is tapped)', () => {
  it('goes to the new order, with a notice only when a dish was left out', async () => {
    const clean = await askSame(() => Promise.resolve(result({})), 'old', 't1');
    expect(clean).toEqual({ orderId: 'new', notice: null });
    const partial = await askSame(
      () => Promise.resolve(result({ skipped: [{ name: 'Pozole', why: 'sold_out' }] })),
      'old',
      't1',
    );
    expect(partial).toEqual({
      orderId: 'new',
      notice: 'Se copió 1 platillo. No se copió: Pozole (agotado).',
    });
  });
  it('stays on the bill and says why when nothing could be copied', async () => {
    const none = await askSame(
      () =>
        Promise.resolve(
          result({
            order: bill,
            added: [],
            pieces: 0,
            skipped: [
              { name: 'Pozole', why: 'sold_out' },
              { name: 'Flan', why: 'gone' },
            ],
          }),
        ),
      'old',
      null,
    );
    expect(none).toEqual({
      stay: 'No se copió nada: Pozole (agotado), Flan (ya no está en el menú).',
    });
  });
});

describe('sameNotice (Pedir lo mismo)', () => {
  it('says how many came back and names each dish left out with why', () => {
    expect(
      sameNotice({
        pieces: 3,
        skipped: [
          { name: 'Pozole', why: 'sold_out' },
          { name: 'Flan', why: 'gone' },
        ],
      }),
    ).toBe('Se copiaron 3 platillos. No se copió: Pozole (agotado), Flan (ya no está en el menú).');
  });
  it('says nothing about skips when all came back', () => {
    expect(sameNotice({ pieces: 1, skipped: [] })).toBe('Se copió 1 platillo.');
  });
  it('says nothing came back', () => {
    expect(sameNotice({ pieces: 0, skipped: [{ name: 'Pozole', why: 'sold_out' }] })).toBe(
      'No se copió nada: Pozole (agotado).',
    );
  });
});
