import type { LineVoid, Order } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { item, LOCATION_ID } from './fixtures.testing';
import { rescueOne } from './foldRescue';
import { type Actor, addLine, openOrder, replaceLine, saved } from './orderDocs';
import { foldBill, planJoin } from './tableJoin';

/**
 * #1440: tablets that fold the bills of one table, each with what it pulled, and a server that
 * merges what they push the way pos-core does for the money: lines, events added by id (the
 * first copy stands), a void and `sent_at` set once (the earliest), the status only forward,
 * `merged_into_order_id` set once, the families of changed lines worked out again.
 */

const T0 = Date.parse('2026-12-13T18:00:00Z');
const TABLE = { id: '00000000-0000-4000-8000-000000000441', label: '9' };
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };

const earliest = (a: string | null | undefined, b: string | null | undefined) =>
  a == null ? (b ?? null) : b == null ? a : Date.parse(a) <= Date.parse(b) ? a : b;

function firstVoid(a: LineVoid | null | undefined, b: LineVoid | null | undefined) {
  if (a == null || b == null) return a ?? b ?? null;
  return Date.parse(a.at) <= Date.parse(b.at) ? a : b;
}

/** What the server holds after `pushed` reaches it (see the top). */
export function serverMerge(stored: Order | undefined, pushed: Order): Order {
  if (stored === undefined) return saved(pushed, pushed.updated_at, { lines: pushed.lines ?? [] });
  const theirs = new Map((pushed.lines ?? []).map((line) => [line.id, line]));
  const mine = new Set((stored.lines ?? []).map((line) => line.id));
  const lines = (stored.lines ?? []).map((line) => {
    const other = theirs.get(line.id);
    if (other === undefined) return line;
    return {
      ...line,
      void: firstVoid(line.void, other.void),
      sent_at: earliest(line.sent_at, other.sent_at),
    };
  });
  lines.push(...(pushed.lines ?? []).filter((line) => !mine.has(line.id)));
  const known = new Set((stored.events ?? []).map((event) => event.id));
  const events = [
    ...(stored.events ?? []),
    ...(pushed.events ?? []).filter((e) => !known.has(e.id)),
  ];
  const into = [stored.merged_into_order_id, pushed.merged_into_order_id].filter((x) => x != null);
  const status = stored.status === 'open' ? pushed.status : stored.status;
  const base: Order = {
    ...stored,
    status,
    merged_into_order_id: [...into].sort()[0] ?? null,
    cancelled_at: earliest(stored.cancelled_at, pushed.cancelled_at),
    events,
  };
  const at =
    Date.parse(pushed.updated_at) > Date.parse(stored.updated_at)
      ? pushed.updated_at
      : stored.updated_at;
  return saved(base, at, { lines });
}

export type Device = 'X' | 'Y' | 'Z' | 'W';

export class World {
  readonly server = new Map<string, Order>();
  readonly views = new Map<Device, Map<string, Order>>();
  readonly pending = new Map<Device, Set<string>>();
  readonly bills = new Map<string, string>();
  readonly dishes: string[] = [];
  private clock = T0;

  constructor(devices: readonly Device[]) {
    for (const device of devices) {
      this.views.set(device, new Map());
      this.pending.set(device, new Set());
    }
  }

  private readonly offsets = new Map<Device, number>();

  /** `device`'s clock runs `ms` ahead of the others (behind when negative). */
  skew(device: Device, ms: number): void {
    this.offsets.set(device, ms);
  }

  actor(device: Device): Actor {
    this.clock += 1000;
    const now = this.clock + (this.offsets.get(device) ?? 0);
    return {
      by: `00000000-0000-4000-8000-00000000030${device.charCodeAt(0) - 87}`,
      deviceId: `00000000-0000-4000-8000-00000000090${device.charCodeAt(0) - 87}`,
      now,
    };
  }

  view(device: Device): Map<string, Order> {
    const view = this.views.get(device);
    if (view === undefined) throw new Error(`no device ${device}`);
    return view;
  }

  write(device: Device, order: Order): void {
    this.view(device).set(order.id, order);
    this.pending.get(device)?.add(order.id);
  }

  read(device: Device) {
    return (orderId: string) => Promise.resolve(this.view(device).get(orderId) ?? null);
  }

  /** `device` opens bill `name` on the table with one dish of its own (a menu item for each). */
  open(device: Device, name: string): void {
    const actor = this.actor(device);
    const opened = openOrder({ location: LOCATION, folio: name, table: TABLE }, actor);
    const dish = item(300 + this.dishes.length, `Plato ${name}`, 2500);
    this.dishes.push(dish.id);
    this.bills.set(name, opened.id);
    this.write(device, addLine(opened, { item: dish }, actor));
  }

  push(device: Device): void {
    const view = this.view(device);
    for (const orderId of this.pending.get(device) ?? []) {
      const doc = view.get(orderId);
      if (doc !== undefined) this.server.set(orderId, serverMerge(this.server.get(orderId), doc));
    }
    this.pending.get(device)?.clear();
  }

  pull(device: Device): void {
    const mine = this.pending.get(device) ?? new Set();
    for (const [orderId, doc] of this.server)
      if (!mine.has(orderId)) this.view(device).set(orderId, doc);
  }

  /** `device` taps "Unir": folds the `pick`-th bill of its plan (all of them when null). */
  async fold(device: Device, pick: number | null = null): Promise<void> {
    const plan = planJoin([...this.view(device).values()]);
    if (plan === null) return;
    const sources =
      pick === null ? plan.folded : plan.folded.slice(pick % plan.folded.length).slice(0, 1);
    let survivor = plan.survivor;
    for (const source of sources) {
      const joined = await foldBill(source, survivor, this.actor(device), 'tap');
      this.write(device, joined.source);
      survivor = joined.target;
    }
    this.write(device, survivor);
  }

  /** `device` changes the dish of menu item `dish` on bill `name` (one more), when it can. */
  change(device: Device, name: string, dish: number): void {
    const order = this.view(device).get(this.bills.get(name) ?? '');
    const menuId = this.dishes[dish % this.dishes.length] ?? '';
    const line = order?.lines?.find(
      (each) => counts(each) && each.menu_item_id === menuId && each.sent_at == null,
    );
    if (order?.status !== 'open' || line === undefined) return;
    const qty = Math.min(Number(line.qty) + 1, 9);
    this.write(
      device,
      replaceLine(
        order,
        line.id,
        { item: item(Number(menuId.slice(-12)), line.name, 2500), qty },
        this.actor(device),
      ),
    );
  }

  /** `device` moves its dishes stranded on a folded-away bill on (#1268). */
  async rescue(device: Device): Promise<void> {
    for (const order of [...this.view(device).values()]) {
      const fresh = this.view(device).get(order.id);
      if (fresh?.status !== 'cancelled') continue;
      const moved = await rescueOne(this.read(device), fresh, this.actor(device));
      if (moved === null) continue;
      this.write(device, moved.source);
      this.write(device, moved.target);
    }
  }

  /** Every tablet comes back: pushes, pulls, rescues and folds until nothing changes. */
  async settle(): Promise<void> {
    for (let round = 0; round < 4; round += 1) {
      for (const device of this.views.keys()) {
        this.push(device);
        this.pull(device);
        await this.rescue(device);
        await this.fold(device);
        this.push(device);
      }
    }
    for (const device of this.views.keys()) this.pull(device);
  }

  /** How many lines charge each dish (by menu item) on the open bills the server holds. */
  charged(): number[] {
    const open = [...this.server.values()].filter((order) => order.status === 'open');
    return this.dishes.map(
      (menuId) =>
        open
          .flatMap((order) => order.lines ?? [])
          .filter((l) => counts(l) && l.menu_item_id === menuId).length,
    );
  }

  /** The quantity each dish is charged with on the open bills (lines that count, summed). */
  quantities(): string[] {
    const open = [...this.server.values()].filter((order) => order.status === 'open');
    const lines = open.flatMap((order) => order.lines ?? []).filter(counts);
    return this.dishes.map((menuId) =>
      String(lines.filter((l) => l.menu_item_id === menuId).reduce((n, l) => n + Number(l.qty), 0)),
    );
  }
}
