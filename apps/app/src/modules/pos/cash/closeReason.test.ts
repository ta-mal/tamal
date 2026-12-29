import type { Centavos, DenominationCount } from '@tamal/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { S } from '../../../strings';
import {
  clearLockedCount,
  closeDifference,
  composeNote,
  lockCount,
  lockedCount,
  planClose,
  reasonProblem,
  REASON_CHIPS,
  REASON_REQUIRED_OVER,
} from './closeReason';

const T = S.pos.cash;
const count = (denomination: number, n: number): DenominationCount => ({
  denomination: denomination as Centavos,
  count: n,
});
// $1,050.00 counted: two $500 bills and one $50 bill
const COUNTED = [count(50000, 2), count(5000, 1)];

describe('the reason step of the close (#1998, "falta-motivo")', () => {
  afterEach(() => {
    clearLockedCount('s1');
  });

  it('works the difference as counted minus what the drawer should hold', () => {
    expect(closeDifference(COUNTED, 110000)).toBe(-5000);
    expect(closeDifference(COUNTED, 100000)).toBe(5000);
    expect(closeDifference(COUNTED, 105000)).toBe(0);
    expect(closeDifference(COUNTED, null)).toBeNull();
  });

  it('closes at once, with no note, when the count is exact or the sum is unknown', () => {
    expect(planClose(COUNTED, 105000)).toEqual({ kind: 'close' });
    expect(planClose(COUNTED, null)).toEqual({ kind: 'close' });
  });

  it('asks for the reason only when the difference is not 0', () => {
    expect(planClose(COUNTED, 110000)).toEqual({ kind: 'ask', difference: -5000 });
    expect(planClose(COUNTED, 100000)).toEqual({ kind: 'ask', difference: 5000 });
  });

  it('offers the three chips', () => {
    expect(REASON_CHIPS.map((c) => c.label)).toEqual([
      'Cambio mal dado',
      'Pago sin registrar',
      'Otro',
    ]);
  });

  it('needs no reason up to $100.00, either way', () => {
    expect(REASON_REQUIRED_OVER).toBe(10000);
    expect(reasonProblem(-5000, { chip: null, text: '' })).toBeNull();
    expect(reasonProblem(-10000, { chip: null, text: '' })).toBeNull();
    expect(reasonProblem(10000, { chip: null, text: '' })).toBeNull();
  });

  it('requires a chip above $100.00, short or over', () => {
    expect(reasonProblem(-10001, { chip: null, text: '' })).toBe('chip');
    expect(reasonProblem(10001, { chip: null, text: 'algo' })).toBe('chip');
    expect(reasonProblem(-10001, { chip: 'change', text: '' })).toBeNull();
  });

  it('"Otro" always needs text, even for a small difference', () => {
    expect(reasonProblem(-5000, { chip: 'other', text: '' })).toBe('text');
    expect(reasonProblem(-5000, { chip: 'other', text: '   ' })).toBe('text');
    expect(reasonProblem(-5000, { chip: 'other', text: 'Se cayó una moneda' })).toBeNull();
    expect(reasonProblem(-50000, { chip: 'other', text: '' })).toBe('text');
  });

  it('sends the chip label as the note, null when nothing is chosen', () => {
    expect(composeNote({ chip: 'change', text: '' })).toBe('Cambio mal dado');
    expect(composeNote({ chip: 'unrecorded', text: '' })).toBe('Pago sin registrar');
    expect(composeNote({ chip: null, text: '' })).toBeNull();
    expect(composeNote({ chip: null, text: '   ' })).toBeNull();
  });

  it('adds the text after the chip, and "Otro" is just the text', () => {
    expect(composeNote({ chip: 'change', text: ' Mesa 4 ' })).toBe('Cambio mal dado · Mesa 4');
    expect(composeNote({ chip: 'other', text: 'Se cayó una moneda' })).toBe('Se cayó una moneda');
    expect(composeNote({ chip: null, text: 'Sin chip' })).toBe('Sin chip');
  });

  it('keeps the count of a shift until it is cleared, so the sheet reopens on the reason', () => {
    expect(lockedCount('s1')).toBeNull();
    lockCount('s1', COUNTED);
    expect(lockedCount('s1')).toEqual(COUNTED);
    expect(lockedCount('s2')).toBeNull();
    clearLockedCount('s1');
    expect(lockedCount('s1')).toBeNull();
  });

  it('has its words in the cash strings', () => {
    expect(T.reasonAsk).toBe('¿Por qué hay diferencia?');
    expect(T.reasonNeedChip).toBe('Elige un motivo para cerrar.');
    expect(T.reasonNeedText).toBe('Escribe el motivo.');
    expect(T.reasonConfirm).toBe('Cerrar turno');
  });
});
