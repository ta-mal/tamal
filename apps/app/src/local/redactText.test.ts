import { readFileSync } from 'node:fs';
import type { CashMovement, Order, Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  jsonTextsForTests,
  redactCashMovement,
  redactNote,
  redactOrderTexts,
  redactShiftTexts,
} from './redactText';

/** #912: the tablet masks like the server (`tamal_pos_core.references.redact_note`). */
const VECTORS = new URL(
  '../../../../packages/pos-core/tests/vectors/note_redaction.json',
  import.meta.url,
);
const SAID = 'tarjeta 4242 4242 4242 4242';
const HIDDEN = 'tarjeta **** **** **** 4242';

describe('redactNote', () => {
  const cases = (JSON.parse(readFileSync(VECTORS, 'utf-8')) as { cases: [string, string][] }).cases;

  it.each(cases)('%s', (text, expected) => {
    expect(redactNote(text)).toBe(expected);
  });

  it('masks twice to the same text', () => {
    for (const [text] of cases) {
      const once = redactNote(text);
      expect(redactNote(once)).toBe(once);
    }
  });
});

describe('the data of an event', () => {
  const cases = (JSON.parse(readFileSync(VECTORS, 'utf-8')) as { data_cases: [unknown, unknown][] })
    .data_cases;

  it.each(cases)('%j', (data, expected) => {
    expect(jsonTextsForTests(data)).toEqual(expected);
  });
});

const asOrder = (o: object) => o as unknown as Order;
const asShift = (o: object) => o as unknown as Shift;

describe('redactOrderTexts', () => {
  it('masks every typed text but a discount note (a proof signs it)', () => {
    const discount = { kind: 'percent', note: SAID };
    const order = asOrder({
      id: 'o1',
      note: SAID,
      table_label: SAID,
      name: SAID,
      discount,
      checks: [{ id: 'c1', label: SAID }],
      lines: [
        {
          id: 'l1',
          note: SAID,
          modifiers: [{ name: SAID }],
          void: { note: SAID },
          discount: { note: SAID },
        },
      ],
      payments: [{ id: 'p1', reference: '4242424242424242', reversal: { note: SAID } }],
      events: [
        {
          id: 'e1',
          note: SAID,
          data: { printer: SAID, line_id: '00000000-0000-4000-8000-000000000001', n: 4242 },
        },
      ],
    });
    const out = redactOrderTexts(order);
    expect(out.note).toBe(HIDDEN);
    expect(out.table_label).toBe(HIDDEN);
    expect(out.name).toBe(HIDDEN); // #1246
    expect(out.checks[0]?.label).toBe(HIDDEN);
    expect(out.lines?.[0]?.note).toBe(HIDDEN);
    expect(out.lines?.[0]?.modifiers?.[0]?.name).toBe(HIDDEN);
    expect(out.lines?.[0]?.void?.note).toBe(HIDDEN);
    expect(out.payments?.[0]?.reversal?.note).toBe(HIDDEN);
    expect(out.payments?.[0]?.reference).toBe('************4242');
    expect(out.events?.[0]?.note).toBe(HIDDEN);
    expect(out.events?.[0]?.data).toEqual({
      printer: HIDDEN,
      line_id: '00000000-0000-4000-8000-000000000001',
      n: 4242,
    });
    expect(out.discount?.note).toBe(SAID);
    expect(out.lines?.[0]?.discount?.note).toBe(SAID);
  });

  it('masks the name an off-menu line carries (#1930)', () => {
    const order = asOrder({
      id: 'o1',
      lines: [{ id: 'l1', name: 'Pastel 4242 4242 4242 4242' }],
    });
    expect(redactOrderTexts(order).lines?.[0]?.name).toBe('Pastel **** **** **** 4242');
    const clean = asOrder({ id: 'o2', lines: [{ id: 'l2', name: 'Quesadillas de flor' }] });
    expect(redactOrderTexts(clean)).toBe(clean);
  });

  it('returns the same object when there is nothing to mask', () => {
    const order = asOrder({
      note: 'sin cebolla',
      table_label: 'Mesa 4',
      checks: [{ label: 'Cuenta de Ana' }],
      lines: [{ note: null, modifiers: [{ name: 'Con queso' }] }],
      payments: [{ reversal: null }],
      events: [{ note: null, data: { copies: 2 } }],
    });
    expect(redactOrderTexts(order)).toBe(order);
  });
});

describe('redactShiftTexts and redactCashMovement', () => {
  it('masks the close, what the server received, the recount and the clearance', () => {
    const close = { note: SAID, recount_reason: SAID };
    const shift = asShift({
      close,
      received: [{ close }, { opening: {} }],
      recount: { close },
      resolution: { reason: SAID },
    });
    const out = redactShiftTexts(shift);
    expect(out.close).toMatchObject({ note: HIDDEN, recount_reason: HIDDEN });
    expect(out.received?.[0]?.close).toMatchObject({ note: HIDDEN, recount_reason: HIDDEN });
    expect(out.recount?.close?.note).toBe(HIDDEN);
    expect(out.resolution?.reason).toBe(HIDDEN);
    expect(JSON.stringify(out)).not.toContain('4242 4242 4242 4242');
  });

  it('leaves a clean shift and movement as they are', () => {
    const shift = asShift({ close: { note: 'faltaron 20 pesos' }, received: [] });
    expect(redactShiftTexts(shift)).toBe(shift);
    const movement = { note: 'propina' } as unknown as CashMovement;
    expect(redactCashMovement(movement)).toBe(movement);
    expect(redactCashMovement({ note: SAID } as unknown as CashMovement).note).toBe(HIDDEN);
  });
});
