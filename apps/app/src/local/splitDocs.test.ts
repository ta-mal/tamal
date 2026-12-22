import { totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { AGUA, GRINGA, id, item, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, closeIfPaid, openOrder, PosError, replaceLine } from './orderDocs';
import { addPayment, reversePayment } from './paymentDocs';
import {
  currentPlacement,
  openingChoices,
  placeDishes,
  seatSplit,
  splitBySeat,
  splitByItem,
  splitEqual,
  splitLocked,
  unsplit,
} from './splitDocs';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);
const REVERSAL = {
  authorizedBy: id(301),
  authorizationProof: 'proof',
  reasonCode: 'mistake',
  note: null,
} as never;

/** $1,000.00: forty tacos at $25.00. */
function thousand() {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  return addLine(empty, { item: PASTOR, qty: 40 }, ana(1));
}

/** A taco ($25.00) and a gringa ($65.00). */
function ninety() {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0002', table: { id: id(402), label: '2' } },
    ana(),
  );
  return addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2));
}

const dues = (order: ReturnType<typeof thousand>) =>
  [...order.checks].sort((a, b) => a.seq - b.seq).map((check) => check.totals.total);

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'none';
}

const cash = (checkId: string, amount: number) => ({
  checkId,
  method: 'cash' as const,
  amount,
  tip: 0,
  tendered: amount,
});

describe('split in equal parts', () => {
  it('gives $1,000.00 in 3 parts as $333.34, $333.33, $333.33 and they add up', () => {
    const split = splitEqual(thousand(), 3, ana(10));
    expect(split.split_mode).toBe('equal');
    expect(dues(split)).toEqual([33334, 33333, 33333]);
    expect(split.checks.map((c) => c.equal_part)).toEqual([
      { part: 1, parts: 3 },
      { part: 2, parts: 3 },
      { part: 3, parts: 3 },
    ]);
    expect(dues(split).reduce((a, b) => a + b, 0)).toBe(split.totals.total);
    expect(split.checks.every((c) => c.status === 'open' && c.in_split)).toBe(true);
  });

  it('gives $211.01 in 2 parts as $105.51 and $105.50: the first part takes the extra centavo (#1165)', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0003', table: { id: id(403), label: '3' } },
      ana(),
    );
    const order = addLine(empty, { item: item(210, 'Cena', 21101), qty: 1 }, ana(1));
    expect(order.totals.total).toBe(21101);
    const split = splitEqual(order, 2, ana(10));
    expect(dues(split)).toEqual([10551, 10550]);
    expect(dues(split).reduce((a, b) => a + b, 0)).toBe(21101);
  });

  it('dates the split and leaves a trail', () => {
    const split = splitEqual(thousand(), 2, ana(10));
    expect(split.changed_at?.split).toBe(new Date(T + 10).toISOString());
    expect(split.events?.some((e) => e.kind === 'split_changed')).toBe(true);
  });

  it('paying check 1 leaves checks 2 and 3 open, and the order open', () => {
    const split = splitEqual(thousand(), 3, ana(10));
    const first = split.checks.find((c) => c.seq === 1);
    const paid = addPayment(split, cash(first?.id ?? '', 33334), ana(20), SHIFT);
    const settled = closeIfPaid(paid, ana(21));
    expect(settled.status).toBe('open');
    expect(settled.checks.map((c) => c.status).sort()).toEqual(['open', 'open', 'paid']);
  });

  it('closes once the last part is paid', () => {
    let order = splitEqual(thousand(), 2, ana(10));
    for (const check of [...order.checks].sort((a, b) => a.seq - b.seq)) {
      order = addPayment(order, cash(check.id, 50000), ana(20), SHIFT);
    }
    expect(closeIfPaid(order, ana(30)).status).toBe('closed');
  });

  it('changes the number of parts while nothing was paid, reusing the first checks', () => {
    const three = splitEqual(thousand(), 3, ana(10));
    const two = splitEqual(three, 2, ana(11));
    expect(two.checks).toHaveLength(2);
    expect(two.checks.map((c) => c.id)).toEqual(three.checks.slice(0, 2).map((c) => c.id));
    const four = splitEqual(two, 4, ana(12));
    expect(dues(four)).toEqual([25000, 25000, 25000, 25000]);
    expect(four.checks.map((c) => c.equal_part?.parts)).toEqual([4, 4, 4, 4]);
  });

  it('refuses once a payment was taken, so what was paid never changes', () => {
    const split = splitEqual(thousand(), 2, ana(10));
    const paid = addPayment(split, cash(split.checks[0]?.id ?? '', 10000), ana(20), SHIFT);
    expect(splitLocked(paid)).toBe(true);
    expect(refusal(() => splitEqual(paid, 3, ana(30)))).toBe('split_locked');
    expect(refusal(() => unsplit(paid, ana(30)))).toBe('split_locked');
  });

  it('can be split again after the only payment was reversed (#1301)', () => {
    const whole = thousand();
    const paid = addPayment(whole, cash(whole.checks[0]?.id ?? '', 100000), ana(20), SHIFT);
    const undone = reversePayment(paid, paid.payments?.[0]?.id ?? '', REVERSAL, ana(25));
    expect(splitLocked(undone)).toBe(false);
    const split = splitEqual(undone, 3, ana(30));
    expect(dues(split)).toEqual([33334, 33333, 33333]);
    // The reversed payment keeps pointing at check 1, which the split kept.
    expect(split.payments?.[0]?.check_id).toBe(split.checks.find((c) => c.seq === 1)?.id);
    expect(unsplit(split, ana(31)).checks).toHaveLength(1);
  });

  it('is still fixed while one payment stands, and when it would drop a check a reversed payment points at', () => {
    const split = splitEqual(thousand(), 3, ana(10));
    const third = [...split.checks].sort((a, b) => a.seq - b.seq)[2]?.id ?? '';
    const paid = addPayment(split, cash(third, 10000), ana(20), SHIFT);
    const undone = reversePayment(paid, paid.payments?.[0]?.id ?? '', REVERSAL, ana(25));
    expect(refusal(() => splitEqual(undone, 2, ana(30)))).toBe('split_locked');
    expect(refusal(() => unsplit(undone, ana(30)))).toBe('split_locked');
    expect(refusal(() => splitEqual(undone, 4, ana(30)))).toBe('none');
    const again = addPayment(undone, cash(third, 10000), ana(40), SHIFT);
    expect(splitLocked(again)).toBe(true);
  });

  it('does not drop a check outside the split that a reversed payment points at', () => {
    const split = splitEqual(thousand(), 3, ana(10));
    const third = [...split.checks].sort((a, b) => a.seq - b.seq)[2]?.id ?? '';
    const paid = addPayment(split, cash(third, 10000), ana(20), SHIFT);
    const undone = reversePayment(paid, paid.payments?.[0]?.id ?? '', REVERSAL, ana(25));
    // The server kept that check outside the split (`in_split: false`); a new split would lose it.
    const kept = {
      ...undone,
      checks: undone.checks.map((c) => (c.id === third ? { ...c, in_split: false } : c)),
    };
    expect(refusal(() => splitEqual(kept, 4, ana(30)))).toBe('split_locked');
  });

  it('refuses fewer than 2 parts, too many, or nothing to split', () => {
    expect(refusal(() => splitEqual(thousand(), 1, ana(10)))).toBe('invalid_parts');
    expect(refusal(() => splitEqual(thousand(), 1.5, ana(10)))).toBe('invalid_parts');
    expect(refusal(() => splitEqual(thousand(), 21, ana(10)))).toBe('invalid_parts');
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0003', table: { id: id(403), label: '3' } },
      ana(),
    );
    expect(refusal(() => splitEqual(empty, 2, ana(10)))).toBe('nothing_to_split');
  });

  it('a dish added later changes every part, still adding up', () => {
    const split = splitEqual(thousand(), 3, ana(10));
    const more = addLine(split, { item: GRINGA }, ana(11));
    expect(dues(more).reduce((a, b) => a + b, 0)).toBe(106500);
    expect(dues(more)).toEqual([35500, 35500, 35500]);
  });
});

describe('split by item', () => {
  it('each check sums its own lines and the checks add up to the order', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    expect(split.split_mode).toBe('by_item');
    expect(dues(split)).toEqual([2500, 6500]);
    expect(split.checks.every((c) => c.equal_part === null)).toBe(true);
    const moved = split.lines?.find((l) => l.id === gringa?.id);
    expect(moved?.check_id).toBe(split.checks.find((c) => c.seq === 2)?.id);
    expect(moved?.changed_at?.check).toBe(new Date(T + 10).toISOString());
  });

  it('paying check 1 leaves check 2 open', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    const paid = addPayment(split, cash(split.checks[0]?.id ?? '', 2500), ana(20), SHIFT);
    expect(closeIfPaid(paid, ana(21)).status).toBe('open');
    expect(paid.checks.map((c) => c.status)).toEqual(['paid', 'open']);
  });

  it('refuses a check with no dish, a missing dish, or an unknown check', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const both = (n: number) =>
      new Map([
        [taco?.id ?? '', n],
        [gringa?.id ?? '', n],
      ]);
    expect(refusal(() => splitByItem(order, 2, both(1), ana(10)))).toBe('empty_check');
    expect(refusal(() => splitByItem(order, 2, new Map([[taco?.id ?? '', 1]]), ana(10)))).toBe(
      'line_without_check',
    );
    expect(refusal(() => splitByItem(order, 2, both(3), ana(10)))).toBe('line_without_check');
  });

  it('a dish added to a split by item goes to the first check still unpaid', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    const paid = addPayment(split, cash(split.checks[0]?.id ?? '', 2500), ana(20), SHIFT);
    const more = addLine(paid, { item: PASTOR }, ana(30));
    const added = more.lines?.[more.lines.length - 1];
    expect(added?.check_id).toBe(split.checks[1]?.id);
  });

  it('changing a dish keeps the new version on the check of the dish it replaces', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    const changed = replaceLine(split, gringa?.id ?? '', { item: GRINGA, qty: 2 }, ana(20));
    const second = changed.checks.find((c) => c.seq === 2);
    expect(changed.lines?.find((l) => l.replaces_line_id === gringa?.id)?.check_id).toBe(
      second?.id,
    );
    expect(dues(changed)).toEqual([2500, 13000]);
  });

  it('a dish that changed after the sheet opened shows on the check the order holds it on (#838)', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    const opened = currentPlacement(split);
    // Another tablet changes the gringa: a new line on check 2 while the sheet is open.
    const changed = replaceLine(split, gringa?.id ?? '', { item: GRINGA, qty: 2 }, ana(20));
    const next = changed.lines?.find((l) => l.replaces_line_id === gringa?.id);
    const placed = placeDishes(changed, opened);
    expect(placed[next?.id ?? '']).toBe(2);
    expect(placed[taco?.id ?? '']).toBe(1);
    // A person's own choice on the old dish carries to its replacement.
    const moved = placeDishes(changed, { ...opened, [gringa?.id ?? '']: 1 });
    expect(moved[next?.id ?? '']).toBe(1);
    // An order that is not split by dish puts everything on check 1.
    expect(Object.values(placeDishes(ninety(), {}))).toEqual([1, 1]);
  });

  it('with nothing chosen, a dish shows on the check the order holds it on (#838 item 8)', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    const changed = replaceLine(split, gringa?.id ?? '', { item: GRINGA, qty: 2 }, ana(20));
    const next = changed.lines?.find((l) => l.replaces_line_id === gringa?.id);
    const placed = placeDishes(changed, {});
    expect(placed[next?.id ?? '']).toBe(2);
    expect(placed[taco?.id ?? '']).toBe(1);
  });

  it('a choice on the first dish carries through a chain of changes (#838 item 7)', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    // The person moves the gringa (A) to check 1; then other tablets change A to B and B to C.
    const b = replaceLine(split, gringa?.id ?? '', { item: GRINGA, qty: 2 }, ana(20));
    const lineB = b.lines?.find((l) => l.replaces_line_id === gringa?.id);
    const c = replaceLine(b, lineB?.id ?? '', { item: GRINGA, qty: 3 }, ana(30));
    const lineC = c.lines?.find((l) => l.replaces_line_id === lineB?.id);
    const placed = placeDishes(c, { [gringa?.id ?? '']: 1 });
    expect(placed[lineC?.id ?? '']).toBe(1);
    // A choice on the nearer dish wins over one further back.
    expect(placeDishes(c, { [gringa?.id ?? '']: 1, [lineB?.id ?? '']: 2 })[lineC?.id ?? '']).toBe(
      2,
    );
  });

  it('the sheet opens with no choices, so a dish moved and changed elsewhere follows the move (#964 item 1)', () => {
    const order = addLine(ninety(), { item: AGUA }, ana(3));
    const [taco, gringa, agua] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
        [agua?.id ?? '', 2],
      ]),
      ana(10),
    );
    const opened = openingChoices();
    // Another tablet moves the gringa to check 1 and then changes it.
    const moved = splitByItem(
      split,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 1],
        [agua?.id ?? '', 2],
      ]),
      ana(20),
    );
    const changed = replaceLine(moved, gringa?.id ?? '', { item: GRINGA, qty: 2 }, ana(30));
    const next = changed.lines?.find((l) => l.replaces_line_id === gringa?.id);
    expect(placeDishes(changed, opened)[next?.id ?? '']).toBe(1);
    // Nothing is chosen at opening: every dish stays where the order holds it.
    expect(opened).toEqual({});
  });

  it('two tablets change one dish into two: both follow the choice made on either (#964 item 2)', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    const changed = replaceLine(split, gringa?.id ?? '', { item: GRINGA, qty: 2 }, ana(20));
    const b = changed.lines?.find((l) => l.replaces_line_id === gringa?.id);
    if (b === undefined) throw new Error('no replacement');
    // The second tablet changed the same dish into B' at the same time.
    const b2 = { ...b, id: id(990) };
    const both = { ...changed, lines: [...(changed.lines ?? []), b2] };
    const placed = placeDishes(both, { [b.id]: 1 });
    expect(placed[b.id]).toBe(1);
    expect(placed[b2.id]).toBe(1);
    // With no choice anywhere, both stay where the order holds them.
    expect(placeDishes(both, {})[b2.id]).toBe(2);
  });

  it('a dish held on a check that no longer exists goes to check 1 (#964 item 3)', () => {
    const order = addLine(ninety(), { item: AGUA }, ana(3));
    const [taco, gringa, agua] = order.lines ?? [];
    const split = splitByItem(
      order,
      3,
      new Map([
        [taco?.id ?? '', 1],
        [agua?.id ?? '', 2],
        [gringa?.id ?? '', 3],
      ]),
      ana(10),
    );
    expect(placeDishes(split, {})[gringa?.id ?? '']).toBe(3);
    expect(placeDishes(split, {}, 2)[gringa?.id ?? '']).toBe(1);
    // A choice past the last check goes to check 1 too, and comes back when checks are added.
    expect(placeDishes(split, { [taco?.id ?? '']: 3 }, 2)[taco?.id ?? '']).toBe(1);
    expect(placeDishes(split, { [taco?.id ?? '']: 3 }, 3)[taco?.id ?? '']).toBe(3);
  });

  it('closes when the checks with something on them are paid, an emptied one included', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    // The gringa is taken off after the split: check 2 is left with nothing on it.
    const emptied = {
      ...split,
      lines: split.lines?.map((l) =>
        l.id === gringa?.id ? { ...l, void: { at: new Date(T).toISOString() } as never } : l,
      ),
    };
    const paid = addPayment(
      emptied as typeof split,
      cash(split.checks[0]?.id ?? '', 2500),
      ana(20),
      SHIFT,
    );
    expect(closeIfPaid(paid, ana(21)).status).toBe('closed');
  });
});

describe('clocks', () => {
  it('a split is dated at least 1 ms after the one it replaces, even from a slow clock', () => {
    const ahead = new Date(T + 600_000).toISOString();
    const order = thousand();
    const skewed = { ...order, changed_at: { ...order.changed_at, split: ahead } } as typeof order;
    const split = splitEqual(skewed, 2, ana(10));
    expect(split.changed_at?.split).toBe(new Date(T + 600_001).toISOString());
  });

  it('a moved dish is dated after its previous check clock', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const ahead = new Date(T + 600_000).toISOString();
    const skewed = {
      ...order,
      lines: order.lines?.map((l) =>
        l.id === gringa?.id ? { ...l, changed_at: { ...l.changed_at, check: ahead } } : l,
      ),
    } as typeof order;
    const split = splitByItem(
      skewed,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    const moved = split.lines?.find((l) => l.id === gringa?.id);
    expect(moved?.changed_at?.check).toBe(new Date(T + 600_001).toISOString());
  });

  it('a dish that no longer counts follows check 1, whatever the placement says', () => {
    const order = addLine(ninety(), { item: AGUA }, ana(3));
    const [taco, gringa, agua] = order.lines ?? [];
    const gone = {
      ...order,
      lines: order.lines?.map((l) =>
        l.id === taco?.id ? { ...l, void: { at: new Date(T).toISOString() } as never } : l,
      ),
    } as typeof order;
    const split = splitByItem(
      gone,
      2,
      new Map([
        [gringa?.id ?? '', 2],
        [agua?.id ?? '', 1],
        [taco?.id ?? '', 99],
      ]),
      ana(10),
    );
    expect(split.lines?.find((l) => l.id === taco?.id)?.check_id).toBe(split.checks[0]?.id);
  });
});

describe('split by seat (#1201)', () => {
  /** Seat 2 has a taco and a horchata ($55.00), seat 1 a gringa ($65.00). */
  function seated(extra: { agua?: number | null } = {}) {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0004', table: { id: id(404), label: '4' } },
      ana(),
    );
    const withGringa = addLine(empty, { item: GRINGA, seat: 1 }, ana(1));
    const withTaco = addLine(withGringa, { item: PASTOR, seat: 2 }, ana(2));
    return addLine(
      withTaco,
      { item: AGUA, seat: extra.agua === undefined ? 2 : extra.agua },
      ana(3),
    );
  }

  it('makes one check per seat, in seat order, each with its own dishes', () => {
    const order = seated();
    const found = seatSplit(order);
    expect(found?.count).toBe(2);
    expect(found?.shared).toEqual([]);
    const split = splitByItem(
      order,
      found?.count ?? 0,
      new Map(Object.entries(found?.placement ?? {})),
      ana(10),
    );
    expect(split.split_mode).toBe('by_item');
    expect(dues(split)).toEqual([6500, 5500]);
    expect(dues(split).reduce((a, b) => a + b, 0)).toBe(split.totals.total);
  });

  it('numbers the checks by the seats in use, not by the seat numbers', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0005', table: { id: id(405), label: '5' } },
      ana(),
    );
    const order = addLine(
      addLine(empty, { item: PASTOR, seat: 3 }, ana(1)),
      { item: GRINGA, seat: 1 },
      ana(2),
    );
    const found = seatSplit(order);
    expect(found?.count).toBe(2);
    const [taco, gringa] = order.lines ?? [];
    expect(found?.placement[gringa?.id ?? '']).toBe(1);
    expect(found?.placement[taco?.id ?? '']).toBe(2);
  });

  it('lists the dishes with no seat as shared', () => {
    const order = seated({ agua: null });
    const found = seatSplit(order);
    expect(found?.count).toBe(2);
    expect(found?.shared.map((line) => line.name)).toEqual(['Agua de horchata']);
    expect(Object.keys(found?.placement ?? {})).toHaveLength(2);
  });

  it('splitBySeat: one check per seat, the dishes with no seat shared evenly (#1289)', () => {
    const order = seated({ agua: null }); // gringa $65.00 seat 1, taco $25.00 seat 2, agua shared
    const split = splitBySeat(order, ana(10));
    expect(split.split_mode).toBe('by_seat');
    expect(split.checks.map((c) => c.equal_part ?? null)).toEqual([null, null]);
    // seat 1 (the gringa) pays $65.00 and half of the $30.00 water; seat 2 the taco and half
    expect(dues(split)).toEqual([6500 + 1500, 2500 + 1500]);
    expect(dues(split).reduce((a, b) => a + b, 0)).toBe(split.totals.total);
    expect(totalsMatch(split)).toBe(true);
  });

  it('splitBySeat with an odd shared total gives the extra centavo to the first check', () => {
    // a $211.01 dish nobody sat for, two seats: $105.51 for seat 1 and $105.50 for seat 2
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0007', table: { id: id(407), label: '7' } },
      ana(),
    );
    const order = addLine(
      addLine(addLine(empty, { item: PASTOR, seat: 1 }, ana(1)), { item: PASTOR, seat: 2 }, ana(2)),
      { item: item(211, 'Parrillada', 21101) },
      ana(3),
    );
    const split = splitBySeat(order, ana(10));
    expect(dues(split)).toEqual([2500 + 10551, 2500 + 10550]);
    expect(dues(split).reduce((a, b) => a + b, 0)).toBe(split.totals.total);
  });

  it('splitBySeat needs two seats in use and an order nobody has paid', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0008', table: { id: id(408), label: '8' } },
      ana(),
    );
    const one = addLine(empty, { item: PASTOR, seat: 2 }, ana(1));
    expect(() => splitBySeat(one, ana(10))).toThrow(PosError);
    const split = splitBySeat(seated(), ana(10));
    const paid = addPayment(split, cash(split.checks[0]?.id ?? '', 100), ana(11), SHIFT);
    expect(() => splitBySeat(paid, ana(12))).toThrow(PosError);
  });

  it("a dish added later to a seat goes on that seat's check; one with no seat is shared", () => {
    const split = splitBySeat(seated(), ana(10));
    const more = addLine(split, { item: PASTOR, seat: 1 }, ana(11));
    const added = more.lines?.at(-1);
    const seatOne = split.lines?.find((l) => l.seat === 1)?.check_id;
    expect(added?.check_id).toBe(seatOne);
    const shared = addLine(more, { item: PASTOR }, ana(12));
    expect(dues(shared).reduce((a, b) => a + b, 0)).toBe(shared.totals.total);
    expect(totalsMatch(shared)).toBe(true);
  });

  it("changing the seat of a dish moves it to that seat's check", () => {
    const split = splitBySeat(seated(), ana(10)); // gringa seat 1 -> check 1, taco and agua seat 2
    const gringa = split.lines?.find((l) => l.name === 'Gringa');
    const taco = split.lines?.find((l) => l.name === 'Taco al pastor');
    const moved = replaceLine(split, gringa?.id ?? '', { item: GRINGA, seat: 2 }, ana(11));
    const now = moved.lines?.at(-1);
    expect(now?.seat).toBe(2);
    expect(now?.check_id).toBe(taco?.check_id);
    const shared = replaceLine(split, gringa?.id ?? '', { item: GRINGA }, ana(12));
    expect(dues(shared).reduce((a, b) => a + b, 0)).toBe(shared.totals.total);
  });

  it('a split by seat goes back to one check', () => {
    const whole = unsplit(splitBySeat(seated(), ana(10)), ana(11));
    expect(whole.split_mode).toBe('none');
    expect(whole.checks).toHaveLength(1);
  });

  it('has nothing to split with one seat, or none', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0006', table: { id: id(406), label: '6' } },
      ana(),
    );
    expect(seatSplit(addLine(empty, { item: PASTOR, seat: 2 }, ana(1)))).toBeNull();
    expect(seatSplit(addLine(empty, { item: PASTOR }, ana(1)))).toBeNull();
  });

  it('does not count a dish that was voided', () => {
    const order = seated();
    const [gringa] = order.lines ?? [];
    const gone = {
      ...order,
      lines: order.lines?.map((l) =>
        l.id === gringa?.id ? { ...l, void: { at: new Date(T).toISOString() } as never } : l,
      ),
    } as typeof order;
    expect(seatSplit(gone)).toBeNull();
  });
});

describe('back to one check', () => {
  it('puts every dish on check 1 again while nothing was paid', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 2],
      ]),
      ana(10),
    );
    const whole = unsplit(split, ana(11));
    expect(whole.split_mode).toBe('none');
    expect(whole.checks).toHaveLength(1);
    expect(dues(whole)).toEqual([9000]);
    expect(whole.lines?.every((l) => l.check_id === whole.checks[0]?.id)).toBe(true);
  });
});
