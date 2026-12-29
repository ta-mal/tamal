import type {
  MenuItem,
  ModifierGroup,
  Order,
  OrderLine,
  Permission,
  Station,
} from '@tamal/api-client';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob } from '../print/queue';
import { applySnapshot } from './apply';
import { changeExtrasLine, changeWords, kitchenChange, removedPricedExtra } from './changeExtras';
import { kitchenVoids } from './corteVoids';
import { ANA, id, item, LOCATION_ID, order, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { changeOf } from './orderDocs';
import { createOrderCommands, PosError } from './orderStore';
import { readOrder } from './queries';

/**
 * #1831 (proposed, recommended default "cambiar-extras", waiter loop r53): "Cambiar extras" on a
 * sent dish, against the contract's vectors (`packages/api-contracts/vectors/change_extras.json`),
 * the cases the server's `tamal_pos_core.voided_qty` is tested against too: the bill takes the new
 * extras, only a lower price needs a manager, the corte counts only what the price went down by,
 * and the kitchen reads "CAMBIO: sin aguacate".
 */
interface Case {
  name: string;
  qty: string;
  before: string[];
  after: string[];
  total_before: number;
  total_after: number;
  needs_pin: boolean;
  corte_void: number | null;
  kitchen: string;
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/change_extras.json', import.meta.url),
    'utf8',
  ),
) as {
  dish: { name: string; price: number };
  options: Record<string, { name: string; price_delta: number }>;
  cases: Case[];
};

const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const KEYS = Object.keys(VECTORS.options);
const optionId = (key: string) => id(820 + KEYS.indexOf(key));
const EXTRAS = {
  id: id(810),
  name: 'Extras',
  min_select: 0,
  max_select: 5,
  options: KEYS.map((key, n) => ({
    id: optionId(key),
    name: VECTORS.options[key]?.name ?? key,
    price_delta: VECTORS.options[key]?.price_delta ?? 0,
    sort_order: n,
  })),
  version: 1,
} as unknown as ModifierGroup;
const ALAMBRE: MenuItem = item(830, VECTORS.dish.name, VECTORS.dish.price, {
  station_id: COCINA.id,
  modifier_group_ids: [EXTRAS.id],
});

function printer() {
  const jobs: PrintJob[] = [];
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      return Promise.resolve({ ok: true });
    },
  };
  return { jobs, driver };
}

async function tablet(permissions: Permission[] = ['pos.sell']) {
  const { jobs, driver } = printer();
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [ALAMBRE],
      modifier_groups: [EXTRAS],
      // The staff list says what the person may do, as the session does.
      staff: [{ ...ANA, permissions }, VOID_MANAGER],
    }),
  );
  let clock = Date.parse('2026-12-27T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions },
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands, jobs };
}

const counted = (keys: string[]) => {
  const times = new Map<string, number>();
  for (const key of keys) times.set(key, (times.get(key) ?? 0) + 1);
  return [...times].map(([key, qty]) =>
    qty === 1 ? { optionId: optionId(key) } : { optionId: optionId(key), qty },
  );
};

async function sent(c: Case, permissions?: Permission[]) {
  const t = await tablet(permissions);
  const opened = await t.commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: ALAMBRE.id, qty: Number(c.qty), options: counted(c.before) },
  );
  await t.commands.sendOrder(opened.id);
  const order = await readOrder(t.db, opened.id);
  const line = order?.lines?.[0];
  if (order === null || line === undefined) throw new Error('the dish was not sent');
  t.jobs.length = 0;
  return { ...t, order, line };
}

const text = (job: PrintJob | undefined) => JSON.stringify(job?.ticket.blocks ?? []);

describe('Cambiar extras on a sent dish, the contract vectors (#1831)', () => {
  for (const c of VECTORS.cases) {
    it(`${c.name}: the bill, the PIN, the corte and the kitchen`, async () => {
      const { db, commands, order, line, jobs } = await sent(c);
      expect(order.totals.total).toBe(c.total_before);
      const asked = commands.changeExtras(order.id, line.id, {
        options: counted(c.after),
        authorizer: null,
      });
      if (c.needs_pin) {
        // A waiter alone cannot lower the bill: the change is refused and nothing is saved.
        await expect(asked).rejects.toBeInstanceOf(PosError);
        expect((await readOrder(db, order.id))?.totals.total).toBe(c.total_before);
        await commands.changeExtras(order.id, line.id, {
          options: counted(c.after),
          authorizer: { staffId: VOID_MANAGER.id, keys: { proofKey: new Uint8Array(32).fill(7) } },
        });
      } else {
        await asked;
      }
      const after = await readOrder(db, order.id);
      if (after === null) throw new Error('the order is gone');
      expect(after.totals.total).toBe(c.total_after);
      const now = after.lines?.find((l) => l.void == null);
      const old = after.lines?.find((l) => l.id === line.id);
      expect(old?.void?.authorized_by ?? null).toBe(c.needs_pin ? VOID_MANAGER.id : null);
      expect(now?.sent_at).toBe(line.sent_at);
      expect(now !== undefined && kitchenChange(after, now)).toBe(c.kitchen);
      expect(kitchenVoids([after])).toEqual(
        c.corte_void === null ? { count: 0, amount: 0 } : { count: 1, amount: c.corte_void },
      );
      // The kitchen had not made it: its ticket stays, with the change on the dish, and the
      // paper says it replaces the earlier one. No cancellation is printed.
      const [ticket] = kitchenTickets(
        [after],
        [COCINA],
        COCINA.id,
        Date.parse(after.updated_at),
        new Map(),
      );
      expect(ticket?.sentAt).toBe(line.sent_at);
      expect(ticket?.lines.map((l) => [l.id, l.change])).toEqual([[now?.id, c.kitchen]]);
      expect(jobs).toHaveLength(1);
      expect(text(jobs[0])).toContain(`CAMBIO: ${c.kitchen.toLocaleUpperCase('es-MX')}`);
      expect(text(jobs[0])).not.toContain('CANCELADO');
    });
  }

  it('a dish already made goes out again as a REHACER with the change', async () => {
    const c = VECTORS.cases[1];
    if (c === undefined) throw new Error('no case');
    const { db, commands, order, line, jobs } = await sent(c, ['pos.sell', 'pos.kitchen']);
    await commands.markKitchenReady(order.id, COCINA.id, [line.id]);
    await commands.changeExtras(order.id, line.id, { options: counted(c.after), authorizer: null });
    const after = await readOrder(db, order.id);
    const remakes = (after?.events ?? []).filter((e) => e.kind === 'line_remade');
    const now = after?.lines?.find((l) => l.void == null);
    expect(remakes).toHaveLength(1);
    expect(remakes[0]).toMatchObject({ note: 'con aguacate', data: { line_id: now?.id } });
    // Not prepared on the void: the waste is the remake's (#1771), counted once.
    expect(after?.lines?.find((l) => l.id === line.id)?.void?.was_prepared).toBe(false);
    expect(text(jobs.at(-1))).toContain('REHACER');
    expect(text(jobs.at(-1))).toContain('CAMBIO: CON AGUACATE');
  });

  // Skeptic review (merge of #1946): a change of a dish whose open REHACER replaced its ticket.
  it('a dish under an open REHACER shows its new extras there, never vanishing', async () => {
    const c = VECTORS.cases[1];
    if (c === undefined) throw new Error('no case');
    const { db, commands, order, line } = await sent(c);
    await commands.remakeDish(order.id, line.id, { note: 'Bien dorado', reasonCode: null });
    await commands.changeExtras(order.id, line.id, { options: counted(c.after), authorizer: null });
    const after = await readOrder(db, order.id);
    if (after === null) throw new Error('the order is gone');
    const now = after.lines?.find((l) => l.void == null);
    const shown = kitchenTickets(
      [after],
      [COCINA],
      COCINA.id,
      Date.parse(after.updated_at),
      new Map(),
    )
      .flatMap((ticket) => ticket.lines)
      .filter((l) => !l.voided && !l.replaced);
    expect(shown.map((l) => [l.id, l.change])).toEqual([[now?.id, c.kitchen]]);
  });

  // Skeptic review round 2: the REHACER's "Listo" names the remake, not the dish.
  it('a dish whose REHACER was marked Listo goes out again as a REHACER', async () => {
    const c = VECTORS.cases[1];
    if (c === undefined) throw new Error('no case');
    const { db, commands, order, line } = await sent(c, ['pos.sell', 'pos.kitchen']);
    await commands.remakeDish(order.id, line.id, { note: 'Bien dorado', reasonCode: null });
    const remade = (await readOrder(db, order.id))?.events?.find((e) => e.kind === 'line_remade');
    await commands.markKitchenReady(order.id, COCINA.id, [], [remade?.id ?? '']);
    await commands.changeExtras(order.id, line.id, { options: counted(c.after), authorizer: null });
    const after = await readOrder(db, order.id);
    const now = after?.lines?.find((l) => l.void == null);
    const remakes = (after?.events ?? []).filter((e) => e.kind === 'line_remade');
    expect(remakes.at(-1)).toMatchObject({ note: 'con aguacate', data: { line_id: now?.id } });
    expect(remakes).toHaveLength(2);
  });

  it('a person who may void lowers the price with no PIN', async () => {
    const c = VECTORS.cases[0];
    if (c === undefined) throw new Error('no case');
    const { db, commands, order, line } = await sent(c, ['pos.sell', 'pos.void']);
    await commands.changeExtras(order.id, line.id, { options: counted(c.after), authorizer: null });
    expect((await readOrder(db, order.id))?.totals.total).toBe(c.total_after);
  });

  // Skeptic review, round 2: a dish rung on a tablet whose clock was ahead of this one.
  it('refuses a change the server would read as a cancellation, and saves nothing', async () => {
    const c = VECTORS.cases[1];
    if (c === undefined) throw new Error('no case');
    const { order: sentOrder, line } = await sent(c);
    const ahead = { ...line, created_at: '2026-12-27T19:00:00Z' };
    const doc = { ...sentOrder, lines: [ahead] };
    const modifiers = [
      ...(line.modifiers ?? []),
      { group_id: EXTRAS.id, option_id: optionId('aguacate'), name: 'Aguacate', price_delta: 2000 },
    ] as never;
    const input = {
      modifiers,
      authorizedBy: null,
      authorizationProof: null,
      mayVoid: false,
      made: false,
      stationId: null,
    };
    const actor = { by: ANA.id, deviceId: id(900), now: Date.parse('2026-12-27T18:30:00Z') };
    expect(() => changeExtrasLine(doc, line.id, input, actor)).toThrow(
      expect.objectContaining({ code: 'change_clock' }),
    );
    // The same change from a tablet whose clock is right goes through.
    const later = { ...actor, now: Date.parse('2026-12-27T19:30:00Z') };
    expect(changeExtrasLine(doc, line.id, input, later).order.totals.total).toBe(c.total_after);
  });

  it('refuses a change that changes nothing', async () => {
    const c = VECTORS.cases[0];
    if (c === undefined) throw new Error('no case');
    const { commands, order, line } = await sent(c);
    await expect(
      commands.changeExtras(order.id, line.id, { options: counted(c.before), authorizer: null }),
    ).rejects.toBeInstanceOf(PosError);
  });
});

// Skeptic and security review, round 1: a change is one to one and never back, as the server's
// `voided_qty.change_of` reads it (`test_change_extras_1831.py`), so a pushed bill cannot lower
// itself with a "change" nobody allowed.
describe('a forged change is an ordinary void (#1831 review)', () => {
  const SENT_AT = '2026-12-27T18:00:01Z';
  const T = '2026-12-27T18:00:09Z';
  const taco = (n: number, createdAt = '2026-12-27T18:00:00Z', qty = '1'): OrderLine =>
    ({
      id: id(n),
      menu_item_id: id(830),
      name: 'Taco',
      qty,
      price: 10000,
      tax_rate: '0.16',
      modifiers: [],
      sent_at: SENT_AT,
      round_id: id(77),
      created_at: createdAt,
      created_by: ANA.id,
      amounts: { gross: 10000 * Number(qty), discount: 0, net: 10000 * Number(qty), tax: 0 },
    }) as unknown as OrderLine;
  const voided = (line: OrderLine): OrderLine => ({
    ...line,
    void: { at: T, by: ANA.id, reason_code: 'cambio_extras', was_prepared: false },
  });
  const bill = (...lines: OrderLine[]) => ({ ...order(1), lines }) as Order;

  it('one new line never covers two voided dishes', () => {
    const doc = bill(voided(taco(1)), voided(taco(2)), taco(50, T));
    expect(doc.lines?.map((l) => changeOf(doc, l))).toEqual([undefined, undefined, undefined]);
    expect(kitchenVoids([doc])).toEqual({ count: 2, amount: 20000 });
  });

  it('an honest partial void leaves no change for another void', () => {
    const doc = bill(voided(taco(1, undefined, '2')), voided(taco(2)), taco(50, T));
    const [, other] = doc.lines ?? [];
    if (other === undefined) throw new Error('no second dish');
    expect(changeOf(doc, other)).toBeUndefined();
    expect(kitchenVoids([doc]).count).toBe(2);
  });

  it('two lines are never each other’s change', () => {
    const doc = bill(voided(taco(1, T)), voided(taco(50, T)));
    expect(doc.lines?.map((l) => changeOf(doc, l))).toEqual([undefined, undefined]);
    expect(kitchenVoids([doc])).toEqual({ count: 2, amount: 20000 });
  });
});

describe('the words of a change (#1831)', () => {
  const mods = (...names: [string, number][]) => ({
    modifiers: names.map(([name, qty], n) => ({
      group_id: id(1),
      option_id: id(10 + n + (name === 'Queso' ? 0 : name.length)),
      name,
      price_delta: 0,
      qty,
    })) as never,
  });
  it('keeps an acronym as it is', () => {
    expect(changeWords(mods(['BBQ', 1]), mods())).toBe('sin BBQ');
  });
});

describe('Rehacer never takes a priced extra off (#1831)', () => {
  const line = {
    modifiers: [
      { group_id: id(1), option_id: id(2), name: 'Aguacate', price_delta: 2000, qty: 1 },
      { group_id: id(1), option_id: id(3), name: 'Cebolla asada', price_delta: 0, qty: 1 },
    ],
  } as never;
  it('finds "Sin aguacate" however it is typed', () => {
    for (const note of [
      'Sin aguacate',
      'sin  AGUACATE',
      'Sin el aguacate, bien dorado',
      'Sín aguacáte',
    ]) {
      expect(removedPricedExtra(line, note)?.name).toBe('Aguacate');
    }
  });
  it('leaves a free extra, another word and plain notes alone', () => {
    for (const note of ['Sin cebolla asada', 'Con aguacate', 'Sin aguacates', 'Bien cocido', '']) {
      expect(removedPricedExtra(line, note)).toBeNull();
    }
  });
});
