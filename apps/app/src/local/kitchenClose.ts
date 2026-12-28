import type { KitchenState, KitchenStatus, OrderLine, StationKind } from '@tamal/api-client';

/**
 * #1837 (proposed, recommended default "ultima-llamada", contract 5.15): the kitchen's last call
 * and its close, for the whole location. The tablet's twin of `tamal_pos_core.kitchen`, held to
 * the shared vectors `packages/api-contracts/vectors/kitchen_state.json`.
 *
 * The kitchen mark is one changeable fact with its own clock (`changed_at`): the latest stands; at
 * an equal clock "closed" beats "last call" beats "open", then the greater person (`by` as text,
 * none is the empty text), then the fewer minutes. What holds now is always worked out from the
 * standing mark and this tablet's estimate of the SERVER's clock (`onServerClock`), never the
 * tablet's own: nothing is written at the closing time, a reader just reads it again then.
 */

export interface KitchenMark {
  state: KitchenState;
  /** ISO 8601: the mark's own clock. */
  changedAt: string;
  /** Only for a last call. */
  minutes: number | null;
  by: string | null;
}

/** What holds at an instant: the state and when the kitchen closes (ms; null when open). */
export interface KitchenNow {
  state: KitchenState;
  closesAt: number | null;
}

const RANK: Record<KitchenState, number> = { open: 0, last_call: 1, closed: 2 };

/** Where `a` sorts against `b`: its clock, its state, its person, then the fewer minutes last. */
function compare(a: KitchenMark, b: KitchenMark): number {
  const clock = Date.parse(a.changedAt) - Date.parse(b.changedAt);
  if (clock !== 0) return Math.sign(clock);
  const rank = RANK[a.state] - RANK[b.state];
  if (rank !== 0) return Math.sign(rank);
  const [pa, pb] = [(a.by ?? '').toLowerCase(), (b.by ?? '').toLowerCase()];
  if (pa !== pb) return pa < pb ? -1 : 1;
  return Math.sign((b.minutes ?? 0) - (a.minutes ?? 0));
}

/** Whether `incoming` stands over `held` (null: none yet). The same mark twice stands again. */
export function kitchenMarkStands(held: KitchenMark | null, incoming: KitchenMark): boolean {
  return held === null || compare(incoming, held) >= 0;
}

/** The mark that stands after `marks` arrive in this order over `held`. */
export function settleKitchen(
  held: KitchenMark | null,
  marks: readonly KitchenMark[],
): KitchenMark | null {
  let standing = held;
  for (const mark of marks) if (kitchenMarkStands(standing, mark)) standing = mark;
  return standing;
}

/** When the mark closes the kitchen (ms): a last call's clock plus its minutes, a close's clock. */
export function closesAt(mark: KitchenMark | null): number | null {
  if (mark === null || mark.state === 'open') return null;
  const clock = Date.parse(mark.changedAt);
  return mark.state === 'last_call' ? clock + (mark.minutes ?? 0) * 60_000 : clock;
}

/** What holds at `nowMs` (the server's clock) when `mark` stands and ends at `endsAt` (null: never). */
export function kitchenStatus(
  mark: KitchenMark | null,
  endsAt: number | null,
  nowMs: number,
): KitchenNow {
  if (mark === null || mark.state === 'open' || (endsAt !== null && nowMs >= endsAt)) {
    return { state: 'open', closesAt: null };
  }
  const closing = closesAt(mark);
  if (mark.state === 'last_call' && closing !== null && nowMs < closing) {
    return { state: 'last_call', closesAt: closing };
  }
  return { state: 'closed', closesAt: closing };
}

/**
 * Whether sending a dish needs a manager's PIN while the kitchen reads `status`, given the kinds
 * of the stations it goes to (null: a station nobody knows, or none, which counts as a kitchen).
 * Only a closed kitchen asks, and only for a dish that goes to some station other than a bar.
 */
export function needsManagerPin(
  status: KitchenState,
  kinds: readonly (StationKind | null)[],
): boolean {
  if (status !== 'closed') return false;
  return kinds.length === 0 || kinds.some((kind) => kind !== 'bar');
}

/** The kinds of the stations a line goes to: its own and each part's that names another (#1725). */
export function lineStationKinds(
  line: Pick<OrderLine, 'station_id' | 'modifiers'>,
  stationKinds: ReadonlyMap<string, StationKind>,
): (StationKind | null)[] {
  const own = line.station_id == null ? null : (stationKinds.get(line.station_id) ?? null);
  const parts = (line.modifiers ?? [])
    .filter((m) => m.station_id != null)
    .map((m) => stationKinds.get(m.station_id ?? '') ?? null);
  return [own, ...parts];
}

// The document the server sends (snapshot, pulls, the answer of PUT /v1/pos/kitchen) -----------

/** The mark a document holds; null when nobody ever changed it (no `changed_at`). */
export function markOfDoc(doc: KitchenStatus | null | undefined): KitchenMark | null {
  if (doc?.changed_at == null) return null;
  return {
    state: doc.state,
    changedAt: doc.changed_at,
    minutes: doc.minutes ?? null,
    by: doc.by ?? null,
  };
}

const endsOf = (doc: KitchenStatus | null | undefined): number | null =>
  doc?.ends_at == null ? null : Date.parse(doc.ends_at);

/** What holds at `serverNowMs` by the document (null: an older server, or none yet: open). */
export function kitchenNow(doc: KitchenStatus | null | undefined, serverNowMs: number): KitchenNow {
  return kitchenStatus(markOfDoc(doc), endsOf(doc), serverNowMs);
}

/**
 * The next instant (ms, server's clock) what holds changes by itself: a last call's close, then
 * the mark's end at the next business day. Null when nothing will change without a new mark.
 */
export function nextKitchenChange(
  doc: KitchenStatus | null | undefined,
  serverNowMs: number,
): number | null {
  const now = kitchenNow(doc, serverNowMs);
  if (now.state === 'open') return null;
  if (now.state === 'last_call' && now.closesAt !== null) return now.closesAt;
  const ends = endsOf(doc);
  return ends !== null && ends > serverNowMs ? ends : null;
}

/**
 * What the tablet keeps when the server says `incoming` over what it holds: a pull (or an answer)
 * older than a mark the tablet already has never takes it back. A pull with no kitchen (an older
 * server) reads open; a kitchen nobody ever marked is the server's word, as it is.
 */
export function settleDoc(
  held: KitchenStatus | null,
  incoming: KitchenStatus | null | undefined,
): KitchenStatus | null {
  if (incoming == null) return null;
  const [mine, theirs] = [markOfDoc(held), markOfDoc(incoming)];
  if (mine === null || theirs === null) return incoming;
  return kitchenMarkStands(mine, theirs) ? incoming : held;
}

/**
 * Enviar while the kitchen reads `state`: the rows whose dish needs a manager's PIN (a kitchen
 * station's, closed) and the rows that go as before (a bar's, or any while open or in last call).
 */
export function splitClosedSend<T extends { line: Pick<OrderLine, 'station_id' | 'modifiers'> }>(
  rows: readonly T[],
  state: KitchenState,
  stationKinds: ReadonlyMap<string, StationKind>,
): { pin: T[]; free: T[] } {
  const pin: T[] = [];
  const free: T[] = [];
  for (const row of rows) {
    if (needsManagerPin(state, lineStationKinds(row.line, stationKinds))) pin.push(row);
    else free.push(row);
  }
  return { pin, free };
}
