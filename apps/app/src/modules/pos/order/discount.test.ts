import { describe, expect, it } from 'vitest';
import type { Order } from '@tamal/api-client';
import { orderBase, previewOff, readDraft, readPercent } from './discount';

const draft = (over: Partial<Parameters<typeof readDraft>[0]>) => ({
  kind: 'percent' as const,
  percent: '',
  pesos: '',
  ...over,
});

describe('an order past the money cap opens the discount sheet (#981)', () => {
  const big = Number.MAX_SAFE_INTEGER - 10;
  const row = (id: string, gross: number) => ({ id, amounts: { gross } });
  const order = (...grosses: number[]) =>
    ({ lines: grosses.map((g, i) => row(`l${i}`, g)) }) as unknown as Order;

  it('stops the base at the cap, like the server, instead of losing digits or throwing', () => {
    expect(orderBase(order(big, big))).toBe(Number.MAX_SAFE_INTEGER);
    expect(orderBase(order(1000, 500))).toBe(1500);
  });

  it('previews a percent and a courtesy on that base without throwing', () => {
    const base = orderBase(order(big, big));
    expect(previewOff(base, { kind: 'courtesy' })).toBe(Number.MAX_SAFE_INTEGER);
    expect(previewOff(base, { kind: 'percent', percent: '50' })).toBeGreaterThan(big / 2);
  });
});

describe('reading the discount sheet (#169)', () => {
  it('accepts percent points the contract carries and nothing else', () => {
    expect(readPercent('10')).toBe('10');
    expect(readPercent(' 12.5 ')).toBe('12.5');
    expect(readPercent('100')).toBe('100');
    for (const bad of ['0', '100.1', '101', '1e1', '-5', '10.12345', '', 'diez', '10 %']) {
      expect(readPercent(bad)).toBeNull();
    }
  });

  it('reads an amount in pesos as centavos and refuses more than it comes off', () => {
    expect(readDraft(draft({ kind: 'amount', pesos: '50.5' }), 6500)).toEqual({
      ok: true,
      value: { kind: 'amount', amount: 5050 },
    });
    expect(readDraft(draft({ kind: 'amount', pesos: '70' }), 6500)).toEqual({
      ok: false,
      why: 'too_big',
    });
    expect(readDraft(draft({ kind: 'amount', pesos: '0' }), 6500)).toEqual({
      ok: false,
      why: 'invalid',
    });
    expect(readDraft(draft({ kind: 'amount' }), 6500)).toEqual({ ok: false, why: 'empty' });
  });

  it('a courtesy needs nothing typed', () => {
    expect(readDraft(draft({ kind: 'courtesy' }), 100)).toEqual({
      ok: true,
      value: { kind: 'courtesy' },
    });
  });

  it('previews what the totals engine will take off, rounded once', () => {
    expect(previewOff(12000, { kind: 'percent', percent: '33.3333' })).toBe(4000);
    expect(previewOff(6500, { kind: 'percent', percent: '10' })).toBe(650);
    expect(previewOff(6500, { kind: 'amount', amount: 9999 })).toBe(6500);
    expect(previewOff(3000, { kind: 'courtesy' })).toBe(3000);
  });
});
