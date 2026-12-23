import type { LineVoid, Order, OrderLine } from '@tamal/api-client';
import { ANA, id } from './fixtures.testing';

const off = (at: string): LineVoid => ({
  at,
  by: ANA.id,
  authorized_by: null,
  reason_code: 'wrong_item',
  note: null,
  was_prepared: false,
});

/**
 * A partial void (#1302) of the live line of `qty`, as the tablet writes it: the line is voided
 * and a new line, made at the void's instant by the same person, holds `rest`.
 */
export function partlyOff(order: Order, qty: string, rest: string): Order {
  const at = '2026-12-13T18:20:00.000Z';
  const sentAt = '2026-12-13T18:05:00.000Z';
  const lines = (order.lines ?? []).flatMap((line): OrderLine[] => {
    if (line.qty !== qty || line.void != null) return [line];
    const sent: OrderLine = { ...line, sent_at: line.sent_at ?? sentAt };
    const kept = { ...sent, id: id(990), qty: rest, created_at: at, created_by: ANA.id };
    return [{ ...sent, void: off(at) }, kept as OrderLine];
  });
  return { ...order, lines };
}

/**
 * The live unsent line of `qty` changed, its new version sent: once that version is voided the
 * old one is left voided as unsent with no `superseded_by` (`offTheOrder`).
 */
export function changedAndSent(order: Order, qty: string): Order {
  const lines = (order.lines ?? []).flatMap((line): OrderLine[] => {
    if (line.qty !== qty || line.void != null) return [line];
    const unsent = { ...off('2026-12-13T18:04:00.000Z'), reason_code: 'not_sent' };
    const next: OrderLine = {
      ...line,
      id: id(991),
      replaces_line_id: line.id,
      sent_at: '2026-12-13T18:05:00.000Z',
    };
    return [{ ...line, void: unsent, superseded_by: null }, next];
  });
  return { ...order, lines };
}

/** The live line of `qty` taken off the bill whole. */
export function takenOff(order: Order, qty: string): Order {
  const lines = (order.lines ?? []).map((line): OrderLine =>
    line.qty === qty && line.void == null
      ? { ...line, void: off('2026-12-13T18:10:00.000Z') }
      : line,
  );
  return { ...order, lines };
}
