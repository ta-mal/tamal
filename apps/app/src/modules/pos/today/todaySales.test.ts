import type { Centavos, SalesReport, SalesRow } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { TODAY_EVERY_MS, todayView, hourLabel, maySeeTodaySales } from './todaySales';

const c = (n: number) => n as Centavos;

const row = (
  key: string,
  label: string,
  net: number,
  more: { tickets?: number; tips?: number; refunds?: number } = {},
): SalesRow => ({
  key,
  label,
  net_sales: c(net),
  discounts: c(0),
  voids_count: 0,
  voids_amount: c(0),
  tickets: more.tickets ?? 1,
  tips: more.tips === undefined ? null : c(more.tips),
  ...(more.refunds === undefined ? {} : { dish_refunds: c(more.refunds) }),
});

const report = (rows: SalesRow[], total: SalesRow, group: 'hour' | 'staff'): SalesReport => ({
  location_id: 'loc',
  start: '2026-12-27',
  end: '2026-12-27',
  group_by: group,
  rows,
  total,
});

describe('#1757 Ventas de hoy', () => {
  it('opens only for a session that holds reports.read, as the server decides', () => {
    expect(maySeeTodaySales(['pos.sell', 'reports.read'])).toBe(true);
    expect(maySeeTodaySales(['pos.sell', 'pos.pay', 'pos.shift'])).toBe(false);
  });

  it('asks the server again every minute', () => {
    expect(TODAY_EVERY_MS).toBe(60_000);
  });

  it('says each hour the way the tablet shows times', () => {
    expect(hourLabel('2026-12-27T23:00')).toBe('11 p. m.');
    expect(hourLabel('2026-12-28T00:00')).toBe('12 a. m.');
    expect(hourLabel('2026-12-27T12:00')).toBe('12 p. m.');
    expect(hourLabel('2026-12-27T09:00')).toBe('9 a. m.');
  });

  it('shows the server total, each hour as a bar of the busiest, and each waiter with tips', () => {
    const total = row('total', 'Total', 1248000, { tickets: 41, tips: 162000 });
    const hours = report(
      [row('2026-12-27T21:00', '21:00', 400000), row('2026-12-27T22:00', '22:00', 800000)],
      total,
      'hour',
    );
    const staff = report(
      [
        row('ana', 'Ana', 700000, { tickets: 20, tips: 100000 }),
        row('beto', 'Beto', 548000, { tickets: 21, tips: 0 }),
      ],
      total,
      'staff',
    );
    const view = todayView(hours, staff);
    expect(view.total).toBe(1248000);
    expect(view.bills).toBe(41);
    expect(view.tips).toBe(162000);
    expect(view.day).toBe('2026-12-27');
    expect(view.hours.map((h) => [h.label, h.amount, h.share])).toEqual([
      ['9 p. m.', 400000, 50],
      ['10 p. m.', 800000, 100],
    ]);
    expect(view.waiters.map((w) => [w.name, w.amount, w.bills, w.tips])).toEqual([
      ['Ana', 700000, 20, 100000],
      ['Beto', 548000, 21, 0],
    ]);
  });

  it('keeps a bar visible for a tiny hour and reads an empty day as zero', () => {
    const total = row('total', 'Total', 0, { tickets: 0, tips: 0 });
    const empty = todayView(report([], total, 'hour'), report([], total, 'staff'));
    expect([empty.total, empty.bills, empty.hours, empty.waiters]).toEqual([0, 0, [], []]);
    const hours = report(
      [row('2026-12-27T14:00', '14:00', 1), row('2026-12-27T15:00', '15:00', 100000)],
      total,
      'hour',
    );
    expect(todayView(hours, report([], total, 'staff')).hours[0]?.share).toBe(2);
  });

  // #1994 (proposed, "fuga-gerente"): the server's total already leaves a walkout's unpaid rest
  // out; the screen says how many and how much under it, from the server's own numbers
  it('says the walkouts under the total, as the server counts them, and none when none', () => {
    const total = {
      ...row('total', 'Total', 5000, { tickets: 1, tips: 0 }),
      walkouts_count: 1,
      walkouts_amount: c(8000),
    };
    const view = todayView(report([], total, 'hour'), report([], total, 'staff'));
    expect(view.total).toBe(5000);
    expect(view.walkouts).toEqual({ count: 1, amount: 8000 });
    const plain = row('total', 'Total', 5000, { tickets: 1, tips: 0 });
    expect(todayView(report([], plain, 'hour'), report([], plain, 'staff')).walkouts).toEqual({
      count: 0,
      amount: 0,
    });
  });

  it('TM-2030: takes dish refunds off "Vendido", each hour and each waiter, as the corte does', () => {
    // round 105: $1,000.00 earlier plus Mesa 1's $260.00, one Gringa ($85.00) refunded at 3 a.m.
    const total = row('total', 'Total', 126000, { tickets: 2, tips: 10283, refunds: 8500 });
    const hours = report(
      [
        row('2026-12-28T01:00', '01:00', 100000, { refunds: 0 }),
        row('2026-12-28T02:00', '02:00', 26000, { refunds: 0 }),
        row('2026-12-28T03:00', '03:00', 0, { tickets: 0, refunds: 8500 }),
      ],
      total,
      'hour',
    );
    const staff = report(
      [row('ana', 'Ana', 126000, { tickets: 2, tips: 10283, refunds: 8500 })],
      total,
      'staff',
    );
    const view = todayView(hours, staff);
    expect([view.total, view.refunds]).toEqual([117500, 8500]);
    expect(view.hours.map((h) => [h.label, h.amount, h.share])).toEqual([
      ['1 a. m.', 100000, 100],
      ['2 a. m.', 26000, 26],
      ['3 a. m.', -8500, 0], // only a refund: no bar
    ]);
    expect(view.hours.reduce((sum, h) => sum + h.amount, 0)).toBe(view.total);
    expect(view.waiters.map((w) => [w.name, w.amount])).toEqual([['Ana', 117500]]);
  });

  it('TM-2030: an older server with no dish_refunds takes nothing off', () => {
    const total = row('total', 'Total', 26000, { tickets: 1 });
    const view = todayView(report([], total, 'hour'), report([], total, 'staff'));
    expect([view.total, view.refunds]).toEqual([26000, 0]);
  });
});
