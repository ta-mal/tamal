import { readFileSync } from 'node:fs';
import type { Order, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { onHold, readyLines, waitingLines } from './lineHold';

/**
 * #1714: which dishes are "En espera", read as on the server: both suites read the same cases
 * (`packages/pos-core/tests/vectors/line_hold.json`, `test_line_hold_1714.py`).
 */
interface Case {
  name: string;
  lines: { held: boolean; sent?: boolean; voided?: boolean; superseded?: boolean }[];
  expect: { on_hold: boolean[]; waiting: number; ready: number };
}

const spec = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/line_hold.json', import.meta.url),
    'utf8',
  ),
) as { cases: Case[] };

const AT = '2026-12-01T14:00:00-06:00';

function lineOf(n: number, c: Case['lines'][number]): OrderLine {
  return {
    id: `00000000-0000-0000-0000-0000000000${String(10 + n)}`,
    held: c.held,
    sent_at: c.sent === true ? AT : null,
    void:
      c.voided === true
        ? { at: AT, by: 'w', reason_code: 'not_sent', was_prepared: false, authorized_by: null }
        : null,
    superseded_by: c.superseded === true ? '00000000-0000-0000-0000-000000000999' : null,
  } as unknown as OrderLine;
}

describe('a dish held back reads alike on the server and the tablet (#1714)', () => {
  it.each(spec.cases)('$name', (c) => {
    const lines = c.lines.map((l, n) => lineOf(n, l));
    const order = { lines } as unknown as Order;
    expect(lines.map(onHold)).toEqual(c.expect.on_hold);
    expect(waitingLines(order)).toHaveLength(c.expect.waiting);
    expect(readyLines(order)).toHaveLength(c.expect.ready);
  });
});
