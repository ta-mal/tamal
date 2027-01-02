import {
  type CashMovement,
  type ApiError,
  isApiError,
  type Order,
  type PinSession,
  type PushResponse,
  type Shift,
} from '@tamal/api-client';
import type { LocalDb } from '../db/types';
import { type AvailabilityCall, pushMarks } from './availability';
import { pushTableMarks, type TableMarkCall } from './tableMarks';
import { forgetCashBatch, nextCashBatch, settleCash } from './cashOutbox';
import { type FacturaCall, pushFacturas } from './factura';
import { forgetBatch, MAX_ORDERS_IN_A_PUSH, nextBatch, settle, unpinOrders } from './outbox';
import { nextSessionBatch, sessionsWaiting, settleSessions } from './sessionOutbox';

/**
 * One push cycle: sends what waits in the outbox, batch after batch (contract 5.3, rule 9). The
 * sync engine runs it in its own lane, before every pull and every snapshot, never beside them,
 * so an order is never in two requests at once and an older copy never lands after a newer one.
 *
 * Anything can be cut anywhere. Before the request, nothing was sent. Between the request and
 * `settle` (no answer, a killed app), the same batch goes again under the same key and the
 * server merges by id: a repeat changes nothing. After `settle` there is nothing to repeat.
 */

/** The call the push makes, so tests can answer it without HTTP. */
export interface PushApi {
  push: (locationId: string, orders: Order[], key: string) => Promise<PushResponse>;
  /** The PIN sessions (#168), in a push of their own, before the cash and the orders. */
  /** The device id this api pushes as: a session written under another one can never be taken. */
  deviceId?: string;
  pushSessions?: (locationId: string, sessions: PinSession[], key: string) => Promise<PushResponse>;
  /** The cash shifts and movements (#175), in a push of their own, before the orders. */
  pushCash: (
    locationId: string,
    docs: { shifts: Shift[]; cashMovements: CashMovement[] },
    key: string,
  ) => Promise<PushResponse>;
  /** A manager's mark of a dish (#1244), sent before the orders; optional like `pushSessions`. */
  putAvailability?: AvailabilityCall;
  /** #1923: a table's hold or out-of-service mark, sent right after the dish marks. */
  putTableMark?: TableMarkCall;
  /** A guest's factura request (#1904), sent after the orders; optional like `putAvailability`. */
  putFactura?: FacturaCall;
}

/** What a cycle that did not throw says. */
export interface PushCycle {
  /** Orders the server refused for this device or location: they stay waiting. */
  misplaced: number;
  /** Orders this cycle could not settle (misplaced, unanswered, too large alone), still waiting. */
  stuck: string[];
  /** The refused ones among them. */
  misplacedIds: string[];
}

/** What the engine hands a cycle and reads back even when the cycle throws. */
export interface PushOptions {
  /** Orders still in their own pause: left out of this cycle. */
  paused?: ReadonlySet<string>;
  /** Filled as the cycle goes, so an error that ends it does not lose the count. */
  tally?: { misplaced: number; stuck?: string[]; misplacedIds?: string[] };
}

/** Batches in one cycle; what is left goes in the next, after a pull. */
const MOST_BATCHES = 20;

/**
 * A push the server answered without confirming or refusing any of its orders: refused for
 * where it came from (`wrong_device`, `wrong_location`, a pairing problem), an outcome this app
 * does not know, or no answer for them. They stay waiting, and the engine backs off instead of
 * sending the same orders again and again.
 */
export class StalledPushError extends Error {
  constructor(
    readonly misplaced: number,
    readonly unanswered: number,
  ) {
    super(
      `a push confirmed nothing: ${String(misplaced)} refused for this device or location, ${String(unanswered)} unanswered`,
    );
  }
}

/** A failure that is likely to pass by itself: no network, a busy or restarting server. */
function passingFailure(error: ApiError): boolean {
  return (
    error.unreachable ||
    error.code === 'unavailable' ||
    error.status === 429 ||
    error.status === 502 ||
    error.status === 503 ||
    error.status === 504
  );
}

/**
 * The PIN sessions, before everything else of the cycle: the server checks each change against
 * the session it was made in, and a change with no session known is held `identity_unverified`.
 * Batch after batch; one that fails throws, and the next cycle sends the same sessions again.
 */
async function pushSessionDocs(
  db: LocalDb,
  api: PushApi,
  locationId: string,
  stopped: () => boolean,
): Promise<{ stalled: boolean }> {
  const send = api.pushSessions; // the app's own api always has it; a test double may not
  if (send === undefined) return { stalled: false };
  let progress = true;
  for (let round = 0; round < MOST_BATCHES && progress && !stopped(); round += 1) {
    const batch = await nextSessionBatch(db);
    if (batch === null) return { stalled: false };
    const answer = await send(locationId, batch.sessions, batch.key);
    const report = await settleSessions(db, batch, answer.results, api.deviceId);
    // Nothing confirmed or marked: what waits is refused for the place or the device (a pairing
    // problem), so asking again within this cycle would only repeat the answer.
    if (report.confirmed + report.refused === 0) return { stalled: true };
    progress = batch.more;
  }
  return { stalled: false };
}

/**
 * The cash documents next (the server takes shifts before orders, and a payment names its
 * shift), batch after batch. A failure of the whole push throws, as for orders, with the batch
 * kept for the next try under the same key; a `409` takes a new key once. What the server
 * refused for this device or location stays waiting; what it rejected as invalid is marked.
 */
async function pushCashDocs(
  db: LocalDb,
  api: PushApi,
  locationId: string,
  now: () => number,
  stopped: () => boolean,
  sessionsFirst: () => Promise<void>,
): Promise<void> {
  let conflicts = 0;
  let progress = true;
  for (let round = 0; round < MOST_BATCHES && progress && !stopped(); round += 1) {
    await sessionsFirst();
    const batch = await nextCashBatch(db, locationId, now());
    if (batch === null) return;
    let answer: PushResponse;
    try {
      answer = await api.pushCash(
        locationId,
        { shifts: batch.shifts, cashMovements: batch.movements },
        batch.key,
      );
    } catch (error) {
      if (isApiError(error) && error.code === 'idempotency_conflict') {
        await forgetCashBatch(db);
        conflicts += 1;
        if (conflicts === 1) continue;
      }
      throw error;
    }
    const report = await settleCash(db, batch, answer.results);
    // Nothing confirmed or marked: waiting for a pairing fix, so no point asking again now.
    progress = report.confirmed + report.refused > 0 && batch.more;
  }
}

/**
 * Sends every waiting order of `locationId`, or throws what stopped it (the network, the
 * server, a `422`), with the batch on its way kept for the next try under the same key. No
 * error of the whole push marks an order: a `422` is the envelope's (every local order has a
 * readable id, contract 5.2), so it is a bug of the app or the server, and the engine waits and
 * tries again. Only a document the server answers `rejected` (`invalid`) is marked (`settle`).
 *
 * - A push too large (`413`, the server's or a proxy's) is halved, down to one order; one order
 *   alone too large waits.
 * - A key the server says it saw with other documents (`409`) is dropped for a new one, once a
 *   cycle; a second one waits like a server failure.
 * - An order the push could not settle (refused for the device or location, unanswered, or one
 *   alone too large) is skipped for the rest of the cycle, so it never holds back newer ones.
 * - A cycle that confirmed and refused nothing, with orders skipped, ends in `StalledPushError`
 *   (or the `413`, when that was the cause).
 * - `stopped` true (un-paired, paired again) ends the cycle between two pushes.
 *
 * Returns how many orders were refused for the device or location (`misplaced`), for the engine
 * to show, since a cycle that got others through looks like a clean one.
 */
export async function pushOutbox(
  db: LocalDb,
  api: PushApi,
  locationId: string,
  now: () => number,
  stopped: () => boolean = () => false,
  options: PushOptions = {},
): Promise<PushCycle> {
  // The PIN sessions go first (they say who made the rest), and again before every cash and
  // orders push, since a person may type their PIN while the cycle runs. A change the server
  // receives before its session is held `identity_unverified` (an owner can clear it), so while
  // the failure is a passing one (no network, a busy or restarting server) the sales wait for
  // their sessions. Any other failure of the sessions push must not stop every sale from
  // leaving the tablet: the sessions are not tried again this cycle, the cash and the orders
  // go, and the cycle ends with that error.
  let sessionsFailure: unknown = null;
  let sessionsGaveUp: unknown = null;
  let stalledAt: number | null = null; // sessions that waited when the server last took none
  const sessionsFirst = async (): Promise<void> => {
    if (sessionsGaveUp !== null) return;
    try {
      // Only a session typed since then is worth asking about again this cycle.
      if (stalledAt !== null && stalledAt === (await sessionsWaiting(db))) return;
      stalledAt = null;
      const { stalled } = await pushSessionDocs(db, api, locationId, stopped);
      if (stalled) stalledAt = await sessionsWaiting(db);
    } catch (error) {
      if (!isApiError(error) || passingFailure(error)) {
        sessionsFailure = error; // the cash push below must not take it for its own failure
        throw error;
      }
      sessionsGaveUp = error;
    }
  };
  await sessionsFirst();
  // A manager's mark of a dish (#1244) is sent before the sales, so the other tablets stop
  // offering it as soon as they can. A passing failure (no network, a busy server) ends the cycle
  // as for the sessions; any other failure of the mark must not hold the sales back.
  let marksFailure: unknown = null;
  if (api.putAvailability !== undefined) {
    try {
      await pushMarks(db, api.putAvailability);
    } catch (error) {
      if (!isApiError(error) || passingFailure(error)) throw error;
      marksFailure = error;
    }
  }
  // #1923: a table's hold or out-of-service mark goes the same way, right after the dish marks.
  if (api.putTableMark !== undefined) {
    try {
      await pushTableMarks(db, api.putTableMark);
    } catch (error) {
      if (!isApiError(error) || passingFailure(error)) throw error;
      marksFailure ??= error;
    }
  }
  // The cash goes next. A refusal of the server that is the cash push's alone (a 500, a second
  // 409) must not hold the sales back: the orders go, then the cycle fails with the cash error.
  // No network at all fails at once: nothing would get through.
  let cashFailure: unknown = null;
  try {
    await pushCashDocs(db, api, locationId, now, stopped, sessionsFirst);
  } catch (error) {
    if (error === sessionsFailure || !isApiError(error) || error.code === 'unavailable')
      throw error;
    cashFailure = error;
  }
  // A guest's factura request (#1904) goes after the orders, and even when the orders stalled (it
  // names its order by id and the server flags one it does not know yet). A passing failure ends
  // the cycle like the marks; any other failure is kept and thrown last.
  let facturaFailure: unknown = null;
  const sendFacturas = async (orderError: unknown): Promise<void> => {
    if (api.putFactura === undefined) return;
    try {
      await pushFacturas(db, api.putFactura, now);
    } catch (error) {
      if (orderError !== null) return; // the orders' failure is the cycle's cause
      if (!isApiError(error) || passingFailure(error)) throw error;
      facturaFailure = error;
    }
  };
  let cycle: PushCycle;
  try {
    cycle = await pushOrders(db, api, locationId, now, stopped, options, sessionsFirst);
  } catch (error) {
    await sendFacturas(error);
    // Orders that confirmed nothing must not hide the cash failure that is the cycle's cause
    // (#718); what got stuck is in `options.tally`.
    const failure = cashFailure ?? sessionsGaveUp ?? marksFailure;
    if (failure !== null && error instanceof StalledPushError) throw failure as Error;
    throw error;
  }
  await sendFacturas(null);
  const failure = cashFailure ?? sessionsGaveUp ?? marksFailure ?? facturaFailure;
  if (failure !== null) throw failure as Error;
  return cycle;
}

async function pushOrders(
  db: LocalDb,
  api: PushApi,
  locationId: string,
  now: () => number,
  stopped: () => boolean,
  options: PushOptions,
  sessionsFirst: () => Promise<void>,
): Promise<PushCycle> {
  let limit = MAX_ORDERS_IN_A_PUSH;
  let conflicts = 0;
  const skip = new Set<string>(options.paused);
  const stuck = new Set<string>();
  const misplacedIds = new Set<string>();
  let progress = 0;
  let misplaced = 0;
  let unanswered = 0;
  let tooLargeAlone: unknown = null;
  for (let round = 0; round < MOST_BATCHES && !stopped(); round += 1) {
    await sessionsFirst();
    const batch = await nextBatch(db, locationId, now(), limit, skip);
    if (batch === null) break;
    let answer: PushResponse;
    try {
      answer = await api.push(locationId, batch.orders, batch.key);
    } catch (error) {
      if (!isApiError(error)) throw error;
      const tooLarge = error.status === 413 || error.code === 'payload_too_large';
      // Orders joined in one action are never halved apart (client rule 17): too large for one
      // push, they are stuck together like one order too large alone.
      if (tooLarge && batch.orders.length > 1 && !batch.indivisible) {
        limit = Math.max(1, Math.floor(batch.orders.length / 2));
        continue;
      }
      if (tooLarge) {
        for (const each of batch.sent) {
          skip.add(each.id);
          stuck.add(each.id);
        }
        await unpinOrders(
          db,
          batch.sent.map((each) => each.id),
        );
        // The server stored nothing, so no push is on its way: a snapshot and the pull are not
        // held back by it (#735).
        await forgetBatch(db);
        tooLargeAlone = error;
        if (options.tally) options.tally.stuck = [...stuck];
        if (!batch.more) break;
        continue;
      }
      if (error.code === 'idempotency_conflict') {
        await forgetBatch(db);
        conflicts += 1;
        if (conflicts === 1) continue;
      }
      throw error;
    }
    const report = await settle(db, batch, answer.results);
    progress += report.confirmed + report.refused;
    misplaced += report.misplaced;
    for (const id of report.misplacedIds) misplacedIds.add(id);
    unanswered += report.unanswered;
    for (const id of report.stuck) {
      skip.add(id);
      stuck.add(id);
    }
    if (options.tally) {
      options.tally.misplaced = misplaced;
      options.tally.stuck = [...stuck];
      options.tally.misplacedIds = [...misplacedIds];
    }
    // `wrong_device` is the whole device's: the next push would be refused too. A
    // `wrong_location` is per document, so newer orders may still get through.
    if (report.wrongDevice > 0 && report.wrongDevice === batch.sent.length) break;
    if (!batch.more) break;
  }
  if (stopped() || progress > 0 || stuck.size === 0) {
    return { misplaced, misplacedIds: [...misplacedIds], stuck: [...stuck] };
  }
  if (tooLargeAlone !== null) throw tooLargeAlone as Error;
  throw new StalledPushError(misplaced, unanswered);
}
