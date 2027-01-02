import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { formatLineQty, paper, type TableAllergy, tableAllergyOf } from '@tamal/tickets';
import {
  checkedAllergies,
  dishAllergy,
  checksAllergy,
  isProven,
  type KitchenStaff,
  marksReady,
  vouchedIds,
} from '../modules/pos/order/allergy';
import { partLine, partStationsOf } from './comboParts';
import { remadeLine } from './corteRemakes';
import { bySend, ticketLines } from './firstSends';
import type { LineMove } from './kitchenMoves';
import { lateNoteAt } from './kitchenNote';
import { movesOf, namedByRecalls, readyCoverOf, readyRemakeIds } from './kitchenRecall';
import { type Actor, eventOf, instantOf, liveLineIds, saved } from './orderDocs';
import { kitchenChange } from './changeExtras'; // #1831
import { heldFromKitchen, pickupMs } from './pickup';
import { waitingSince } from './pickupView';
import { replacedAgeOf } from './remakeAge';
import { type Replacements, replacementsOf } from './remakeReplaces';
import { soldOutSentLines } from './soldOutSent';

/**
 * The Cocina screen (TM-1407): the tickets a station was sent, and the "Listo" that clears one.
 *
 * A ticket is what the order's `sent` event of a station says (its `line_ids`). "Listo" adds a
 * `kitchen_ready` event naming those lines (contract 5.6), so it syncs like any fact and every
 * Cocina screen of the location agrees. A line is ready when some such event names it and no
 * "Volver a cocina" took that event back (#1658, `kitchenRecall.ts`). #1712: a cook marks one
 * dish done (a "Listo" naming only it) and takes one dish back (a recall with `line_ids`); the
 * ticket stays while any of its dishes is not ready. Nothing here reads a clock but the one it is
 * given.
 */

/** How long a sent ticket stays on the screen with no "Listo": a shift's worth, never forever. */
export const KITCHEN_HOURS = 12;

/**
 * A ticket (or a table's wait for food, #1541) turns amber after this many minutes without a
 * "Listo"; Cocina turns it red after twice as many.
 */
export const KITCHEN_SLOW_MIN = 10;

/**
 * #1547: "Revisado" on a ticket with dishes marked "Alergia": adds `allergy_checked` naming them.
 * Set once like `kitchen_ready`: the earliest event naming a line stands.
 */
export function recordAllergyChecked(
  order: Order,
  checked: { station_id: string; line_ids: string[]; table_allergy_ids?: string[] },
  actor: Actor,
): Order {
  const at = instantOf(actor.now);
  // #1775: the table's marks the cook saw on the ticket; left out when the table has none.
  const { table_allergy_ids: marks, ...rest } = checked;
  const data =
    marks === undefined || marks.length === 0 ? rest : { ...rest, table_allergy_ids: [...marks] };
  return saved(order, at, {}, [eventOf('allergy_checked', actor, at, data)]);
}

/**
 * The ticket's dishes with an allergy (#1775: every live dish when its table has one), whether
 * the kitchen checked every one of them, and the table's marks a "Revisado" says it saw.
 */
function allergyOfTicket(
  lines: readonly OrderLine[],
  checked: ReadonlyMap<string, string>,
  table: TableAllergy | null,
): { allergyLineIds: string[]; allergyChecked: boolean; tableAllergyIds: string[] } {
  const allergyLineIds = lines
    .filter((l) => (table !== null || l.allergy != null) && l.void == null)
    .map((l) => l.id);
  return {
    allergyLineIds,
    allergyChecked: allergyLineIds.length > 0 && allergyLineIds.every((id) => checked.has(id)),
    tableAllergyIds: table?.ids ?? [],
  };
}

/** What a manager's vouch records (#1580): which event, who allowed it and the proof of that PIN. */
export interface VouchInput {
  /** The marked event of this order the manager vouches for. */
  eventId: string;
  authorizedBy: string;
  authorizationProof: string;
  /** The id of the `event_vouched` event: the proof is made for exactly this event (5.7). */
  vouchId: string;
}

/**
 * #1580 (proposed, recommended default): a manager vouches for an event of the order the server
 * marked `unproven`, with their PIN: one `event_vouched` event naming it and the order's cycle
 * (its `reopen_count`), which the proof signs. A new fact; the marked event keeps its mark.
 */
export function recordEventVouched(order: Order, input: VouchInput, actor: Actor): Order {
  const at = instantOf(actor.now);
  const event: OrderEvent = {
    ...eventOf('event_vouched', actor, at, {
      event_id: input.eventId,
      cycle: order.reopen_count ?? 0,
    }),
    id: input.vouchId,
    authorized_by: input.authorizedBy,
    authorization_proof: input.authorizationProof,
  };
  return saved(order, at, {}, [event]);
}

/** A kitchen event of a ticket the server could not prove and nobody vouched for (#1580). */
export interface DoubtfulEvent {
  eventId: string;
  kind: 'kitchen_ready' | 'allergy_checked';
  by: string;
}

/**
 * #1580: the marked, unvouched "Listo" events naming a line of the ticket (`lineIds`), and the
 * marked "Revisado" events naming one of its dishes with an allergy (`allergyLineIds`), in the
 * order's order. What a manager may vouch for on Cocina: only an event a vouch would make count
 * (its person may mark it, `kitchen`: #1571), so a confirmed doubt never leaves the ticket stuck.
 * A vouch for a marked `served` counts too, but no screen offers one yet.
 */
// TODO: #1580 a floor path to vouch for a marked "served" (the waiter taps "Lista para servir" again).
// TODO: #1663 "Confirmar" for a marked "Volver a cocina" (`kitchen_recalled`) on its Listas row.
export function doubtfulOf(
  order: Pick<Order, 'events'>,
  lineIds: readonly string[],
  allergyLineIds: readonly string[],
  kitchen: KitchenStaff,
): DoubtfulEvent[] {
  const vouched = vouchedIds(order);
  // #1658: a "Listo" taken back would clear nothing once vouched for: nothing to confirm.
  const recalled = namedByRecalls(order, kitchen);
  const found: DoubtfulEvent[] = [];
  for (const event of order.events ?? []) {
    if (event.kind !== 'kitchen_ready' && event.kind !== 'allergy_checked') continue;
    if (isProven(event, vouched) || recalled.has(event.id)) continue;
    const once = new Set([event.id]);
    const would =
      event.kind === 'kitchen_ready'
        ? marksReady(event, kitchen, once)
        : checksAllergy(event, kitchen, once);
    if (!would) continue;
    const ids: unknown = event.data?.line_ids;
    const mine = event.kind === 'kitchen_ready' ? lineIds : allergyLineIds;
    if (!Array.isArray(ids) || !ids.some((x) => typeof x === 'string' && mine.includes(x)))
      continue;
    found.push({ eventId: event.id, kind: event.kind, by: event.by });
  }
  return found;
}

/** "Listo" on the lines of one ticket of a station. */
export function recordKitchenReady(
  order: Order,
  /** #1597: `remake_ids`, the remakes a REHACER ticket's "Listo" clears (left out: none). */
  ready: { station_id: string; line_ids: string[]; remake_ids?: string[] },
  actor: Actor,
): Order {
  const at = instantOf(actor.now);
  return saved(order, at, {}, [eventOf('kitchen_ready', actor, at, { ...ready })]);
}

export interface KitchenLineView {
  id: string;
  /** "2", or "0.35 kg". */
  qty: string;
  name: string;
  modifiers: string[];
  note: string | null;
  /** #1547: "Cacahuate, Ajonjolí" when the dish is marked "Alergia"; null: none marked. */
  allergy: string | null;
  seat: number | null;
  /** Cancelled since it was sent: the cook sees it struck out and does not make it. */
  voided: boolean;
  /**
   * #1626, #1903: this dish is agotado on the menu now and the kitchen has not finished it (not
   * done, not struck): the cook sees "AGOTADO" with "Avisar al mesero", whether it was sent
   * before the mark or after it (the server's `sold_out_sent`).
   */
  soldOut: boolean;
  /**
   * #1673: a "Rehacer" replaced the dish while this ticket was still open: the cook sees it struck,
   * "REEMPLAZADO · ver REHACER", and makes the REHACER instead.
   */
  replaced: boolean;
  /**
   * #1712: a counted "Listo" marks this dish ready (the cook tapped it done, or the ticket's
   * "Listo"): checked and struck on Cocina, counted on the table's tile.
   */
  done: boolean;
  /** #1712: the counted "Listo" events marking it: what taking only this dish back names. */
  doneBy: string[];
  /** #1712: how many plates the line is ("2 de 3 listos"): its whole quantity, 1 by weight. */
  plates: number;
  /**
   * #1811: "Pasar a…" may move it to another station: a sent dish with no part at another station
   * (#1725), on a pending ticket; the screen also asks it be not done, cancelled or replaced.
   */
  movable: boolean;
  /**
   * #1831: the waiter changed this dish's extras after it was sent ("Cambiar extras"): what
   * changed ("sin aguacate"), shown as "CAMBIO: sin aguacate" on the dish; null: no change.
   */
  change: string | null;
}

export interface KitchenTicketView {
  /** The order and the `sent` event: unique on the screen. */
  key: string;
  orderId: string;
  /**
   * #1883: `note`, the table's note, shows at the top of the ticket. #1903: `assigned_to`, the
   * waiter "Avisar al mesero" names.
   */
  order: Pick<Order, 'channel' | 'table_label' | 'name' | 'note' | 'folio' | 'assigned_to'>;
  stationId: string;
  /** When "Enviar" was tapped (ISO). */
  sentAt: string;
  /**
   * The ids the "Listo" names: the lines as they were sent, but those replaced (#1673) and, #1712,
   * those already done ("Listo lo que falta").
   */
  lineIds: string[];
  lines: KitchenLineView[];
  /** The station already got a ticket of this order before this one. */
  addition: boolean;
  /** #1547: the ticket's live dishes marked "Alergia": what its "Revisado" names. */
  allergyLineIds: string[];
  /** #1547: the kitchen checked every dish with an allergy on this ticket ("Revisado"). */
  allergyChecked: boolean;
  /** #1775: the table's allergy marks shown on this ticket: what its "Revisado" says it saw. */
  tableAllergyIds: string[];
  /**
   * #1580: its "Listo" or "Revisado" events the server could not prove, nobody vouched for and
   * that still matter (a "Revisado" only while the allergy reads unchecked).
   */
  doubtful: DoubtfulEvent[];
  /** #1597: the remake a REHACER ticket is (its "Listo" names it); empty on a sent ticket. */
  remakeIds: string[];
  /**
   * #1597: a dish to make again: what changes and why, in words; null on a sent ticket. #1673:
   * `replaces`, it replaces a ticket of the dish that was still open ("REEMPLAZA al anterior").
   */
  remake: { change: string | null; reason: string | null; replaces: boolean } | null;
  /**
   * #1649: when the guest comes for a take-out for later (ms); null for any other order. The
   * screen reads "Recoge 13:40" in place of the time since it was sent, and `sentAt` is when the
   * ticket left the hold, so its minutes start there.
   */
  pickupMs: number | null;
  /**
   * #1811: a dish another station moved here with "Pasar a…": the name of the station it came
   * from ("Pasó de Cocina"); null on any other ticket. Its age reads from the dish's own send.
   */
  movedFrom: string | null;
  /**
   * TM-2156: when the table's note last changed, if that was after this ticket was sent (the
   * cook has not read it on this ticket); null: the note is as sent, or the ticket is a REHACER.
   */
  noteNewAt: string | null;
}

/**
 * #1543: "Lista para servir" tapped on a table's tile: adds `served` naming the dishes that went to
 * the table. Set once like `kitchen_ready`: the earliest event naming a line stands. #1685:
 * `remakeIds`, the REHACERs it served of a dish a "Rehacer" replaced (`remake_ids`, only when there
 * are some), so the first ticket they replaced stays replaced.
 */
export function recordServed(
  order: Order,
  lineIds: readonly string[],
  actor: Actor,
  remakeIds: readonly string[] = [],
  /** #1762: the id made at the tap; an order that already has it is left as it is. */
  eventId?: string,
): Order {
  if (eventId !== undefined && (order.events ?? []).some((e) => e.id === eventId)) return order;
  const at = instantOf(actor.now);
  const data =
    remakeIds.length === 0
      ? { line_ids: [...lineIds] }
      : { line_ids: [...lineIds], remake_ids: [...remakeIds] };
  const event = eventOf('served', actor, at, data);
  return saved(order, at, {}, [eventId === undefined ? event : { ...event, id: eventId }]);
}

/** The station a `sent` event is for: a dish with no station goes where "Enviar" sends it. */
export function stationOf(event: OrderEvent, stations: readonly Station[]): string | null {
  const named = event.data?.station_id;
  if (typeof named === 'string' && stations.some((s) => s.id === named)) return named;
  const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
  return fallback?.id ?? null;
}

/**
 * #1673: what the remakes of `order` replace on the screens (Cocina, "Listas", the floor's tile,
 * the printed REHACER). A dish or a REHACER is struck only by a remake that shows where it shows:
 * the same station, sent inside the `KITCHEN_HOURS` window. A dish's ticket counts as where every
 * `sent` naming it went (one a modified tablet also sent elsewhere is struck nowhere). A remake a
 * modified tablet sent to another station, or dated past the window, hides nothing, so no dish is
 * left to nobody.
 */
export function replacementsAt(
  order: Order,
  kitchen: KitchenStaff,
  stations: readonly Station[],
  nowMs: number,
): Replacements {
  const since = nowMs - KITCHEN_HOURS * 3600_000;
  // Lines and remakes apart: an event id a modified tablet made equal to a line id moves nothing.
  const lineStations = new Map<string, Set<string | null>>();
  const remakeStation = new Map<string, string | null>();
  for (const event of order.events ?? []) {
    if (event.kind === 'line_remade') remakeStation.set(event.id, stationOf(event, stations));
    if (event.kind !== 'sent' || !Array.isArray(event.data?.line_ids)) continue;
    for (const id of event.data.line_ids) {
      if (typeof id !== 'string') continue;
      const found = lineStations.get(id) ?? new Set<string | null>();
      found.add(stationOf(event, stations));
      lineStations.set(id, found);
    }
  }
  // #1811: a dish moved with "Pasar a…" has its ticket where the move put it.
  for (const [id, move] of movesOf(order, kitchen)) {
    lineStations.set(id, new Set([moveStationOf(move, stations)]));
  }
  return replacementsOf(order, kitchen, (replaced, remake, first) => {
    if (Date.parse(remake.at) < since) return false;
    const station = stationOf(remake, stations);
    if (!first) return remakeStation.has(replaced) && remakeStation.get(replaced) === station;
    const sentTo = lineStations.get(replaced);
    return sentTo?.size === 1 && sentTo.has(station);
  });
}

/** A dish as a Cocina ticket shows it (#1658: and a "Listas" row). */
export function kitchenLineView(
  line: OrderLine,
  weightItems: ReadonlySet<string>,
  /** #1775: the allergy of the dish's table (`tableAllergyOf` its order), shown in its bar. */
  table: TableAllergy | null = null,
): KitchenLineView {
  const sold = line.short_name?.trim();
  const count = Number(line.qty);
  const note = line.note?.trim() === undefined || line.note.trim() === '' ? null : line.note.trim();
  // #1775: "Otra" names what its note says in the bar ("ALERGIA: CACAHUATE"), not repeated under.
  const allergy = dishAllergy(line, table);
  return {
    id: line.id,
    qty: formatLineQty(line, weightItems),
    name: sold !== undefined && sold !== '' ? sold : line.name,
    // #1905: an option taken twice reads as a dish does on Cocina, the count first: "2 Pastor".
    modifiers: (line.modifiers ?? []).map((m) =>
      m.qty !== undefined && m.qty > 1 ? `${String(m.qty)} ${m.name}` : m.name,
    ),
    note: allergy?.noteShown === true ? null : note,
    allergy: allergy?.text ?? null,
    seat: line.seat ?? null,
    voided: line.void != null,
    soldOut: false,
    replaced: false,
    done: false,
    doneBy: [],
    change: null,
    plates:
      line.sold_by_weight === true ||
      weightItems.has(line.menu_item_id) ||
      !Number.isInteger(count) ||
      count < 1
        ? 1
        : count,
    movable: false,
  };
}

/**
 * #1811: the station a moved dish shows at on this device: where its move sent it, or, for a
 * station this device does not know (the server holds such a move `sync_conflict`), where "Enviar"
 * sends a dish with no station, so no dish is left on no screen.
 */
export function moveStationOf(move: LineMove, stations: readonly Station[]): string | null {
  if (stations.some((s) => s.id === move.stationId)) return move.stationId;
  const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
  return fallback?.id ?? null;
}

/**
 * #1811: the station a dish is at on this device: where "Pasar a…" last moved it, else its own
 * station (where "Enviar" sends a dish with no station known here). Null: no station at all.
 */
export function dishStationOf(
  order: Order,
  line: OrderLine,
  stations: readonly Station[],
  kitchen: KitchenStaff,
): string | null {
  const move = movesOf(order, kitchen).get(line.id);
  if (move !== undefined) return moveStationOf(move, stations);
  if (stations.some((s) => s.id === line.station_id)) return line.station_id ?? null;
  const fallback = stations.find((s) => s.kind === 'kitchen') ?? stations[0];
  return fallback?.id ?? null;
}

/** #1811: whether "Pasar a…" may move this dish: sent, not cancelled, with no part elsewhere. */
function movableLine(line: OrderLine, cancelled: boolean): boolean {
  return !cancelled && line.void == null && line.sent_at != null && partStationsOf(line).size === 0;
}

/**
 * #1597 (proposed, "rehacer-libre"): each remake of a dish of `order` sent to `stationId` (its
 * event's `station_id`, else where "Enviar" sends a dish with no station) is a ticket of its own,
 * marked REHACER with what changes, until a "Listo" names it (`remake_ids`; one this screen
 * counts, `marksReady`, #1580 a vouched one too, #1658 not one "Volver a cocina" took back). A
 * dish's earlier "Listo" never hides its remake. #1673: a later remake that replaced it while it
 * was still open hides it (it is on "Listas", struck), and one that replaces says so. #1605: the
 * table's tile reads the same REHACERs (`kitchenWait.ts`, `remadeDishes`): "En cocina" until Listo.
 */
function remakeTickets(
  order: Order,
  stations: readonly Station[],
  stationId: string,
  since: number,
  kitchen: KitchenStaff,
  weightItems: ReadonlySet<string>,
  checked: ReadonlyMap<string, string>,
  replaced: Replacements,
  /** #1626, #1903: the dish is agotado on this tablet's menu now. */
  soldOutOf: (line: OrderLine) => boolean,
): KitchenTicketView[] {
  const ready = readyRemakeIds(order, kitchen);
  const ageOf = replacedAgeOf(order, replaced);
  const byId = new Map((order.lines ?? []).map((each) => [each.id, each] as const));
  return (order.events ?? []).flatMap((event) => {
    const remade = remadeLine(order, event);
    // #1831: a dish whose extras changed after its REHACER (or partly voided) is what is left of
    // it, with its CAMBIO: its first ticket is struck, so this one is where the cook reads it.
    const live =
      remade?.void == null ? remade : byId.get([...liveLineIds(order, [remade.id])][0] ?? '');
    const line = live ?? remade;
    // A dish nobody sent has nothing to remake (only a modified tablet pushes one; the corte
    // does not count it either).
    if (line?.sent_at == null || ready.has(event.id) || Date.parse(event.at) < since) return [];
    if (replaced.remakes.has(event.id)) return [];
    if (stationOf(event, stations) !== stationId) return [];
    const reason = event.reason_code ?? null;
    // #1775: a remade dish of a table with an allergy carries it too.
    const table = tableAllergyOf(order);
    const voided = order.status === 'cancelled' || line.void != null;
    return [
      {
        key: `${order.id}:${event.id}`,
        orderId: order.id,
        order,
        stationId,
        // #1896: a REHACER that replaces an open ticket keeps that ticket's age and place.
        sentAt: ageOf(event),
        lineIds: [],
        lines: [
          {
            // #1725: remaking a combo's drink shows only the drink, at Barra.
            ...kitchenLineView(partLine(line, stationId, stations), weightItems, table),
            voided,
            // #1673: a REHACER that replaces carries the "Agotado" of the dish it replaces, which
            // is no longer what the cook reads (#1903: the dish was never done, so the waiter's
            // tablet marks it too). A REHACER of a dish already done is not marked: the waiter's
            // tablet reads that dish as done, so both screens agree.
            // TODO: #1639 a REHACER of a dish done before it ran out cannot be made either.
            soldOut: !voided && replaced.replacing.has(event.id) && soldOutOf(line),
            change: voided ? null : kitchenChange(order, line, { stationId, stations }),
          },
        ],
        addition: false,
        ...allergyOfTicket([line], checked, table),
        // A REHACER's "Listo" the server marked brings the ticket back; vouching for it from
        // here is not offered yet (its `line_ids` is empty, `doubtfulOf` reads lines).
        // TODO: #1608 "sin comprobar" and Confirmar for a marked REHACER "Listo".
        doubtful: [],
        remakeIds: [event.id],
        pickupMs: null,
        movedFrom: null,
        noteNewAt: null,
        remake: {
          change: event.note ?? null,
          reason: reason === null ? null : paper.kitchen.remakeReasonOf(reason),
          replaces: replaced.replacing.has(event.id),
        },
      },
    ];
  });
}

/** What `kitchenTickets` already worked out for an order, which a moved dish's ticket reads too. */
interface TicketReads {
  /** The line ids a `sent` event of this station names. */
  sentHere: ReadonlySet<unknown>;
  cover: ReadonlyMap<string, string[]>;
  replaced: Replacements;
  checked: ReadonlyMap<string, string>;
  kitchen: KitchenStaff;
  weightItems: ReadonlySet<string>;
  soldOutOf: (line: OrderLine) => boolean;
  /** #1775: the table's allergy, which a moved dish carries to its new station too. */
  table: TableAllergy | null;
}

/**
 * #1811 (proposed, recommended default "pasar-a-estacion"): each dish "Pasar a…" moved to
 * `stationId` from another station is a ticket of its own here, "Pasó de Cocina", aged from the
 * dish's own send (`sent_at`, so it is not "ahora"), until a "Listo" of this station names it. A
 * dish moved back to a station whose ticket names it shows on that ticket again instead.
 */
function movedTickets(
  order: Order,
  moves: ReadonlyMap<string, LineMove>,
  stations: readonly Station[],
  stationId: string,
  since: number,
  reads: TicketReads,
): KitchenTicketView[] {
  const byId = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
  const cancelled = order.status === 'cancelled';
  const found: KitchenTicketView[] = [];
  for (const [lineId, move] of moves) {
    if (moveStationOf(move, stations) !== stationId) continue;
    // Moved back to a station that sent it here: it is on that first ticket again.
    if (move.stationId === stationId && reads.sentHere.has(lineId)) continue;
    const moved = byId.get(lineId);
    if (moved?.sent_at == null || Date.parse(moved.sent_at) < since) continue;
    if (reads.replaced.firstTickets.has(lineId) || reads.cover.has(lineId)) continue;
    // A part void after the move: the rest of the dish stands on a line of its own (#1302).
    const [shownId] = liveLineIds(order, [lineId]);
    const line = (shownId === undefined ? undefined : byId.get(shownId)) ?? moved;
    const voided = cancelled || line.void != null;
    const allergy = allergyOfTicket([line], reads.checked, reads.table);
    const from = stations.find((s) => s.id === move.fromStationId)?.name ?? null;
    found.push({
      key: `${order.id}:${move.eventId}`,
      orderId: order.id,
      order,
      // The station the move names, even when this screen stands in for one this tablet does not
      // have (archived, unknown): its "Listo" then names that station, the only one whose "Listo"
      // marks a moved dish ready, on the server as here (skeptic review round 1).
      stationId: move.stationId,
      sentAt: waitingSince(order, moved.sent_at),
      lineIds: [lineId],
      lines: [
        {
          ...kitchenLineView(line, reads.weightItems, reads.table),
          voided,
          soldOut: !voided && reads.soldOutOf(line),
          movable: movableLine(line, cancelled) && line.id === lineId,
          // #1831: a moved dish whose extras changed carries its "CAMBIO" (no combo part here).
          change: voided ? null : kitchenChange(order, line),
        },
      ],
      addition: false,
      ...allergy,
      doubtful: doubtfulOf(
        order,
        [lineId],
        allergy.allergyChecked ? [] : allergy.allergyLineIds,
        reads.kitchen,
      ),
      remakeIds: [],
      remake: null,
      pickupMs: order.pickup_at == null ? null : pickupMs(order),
      movedFrom: from ?? '',
      // TM-2156: a table note changed after the dish was sent reads "Nota nueva" here too.
      noteNewAt: lateNoteAt(order, waitingSince(order, moved.sent_at)),
    });
  }
  return found;
}

/**
 * #1649: a take-out cancelled while it was still held (before its fire time, with no "Mandar ya"
 * before the cancel) was never cooked: its tickets never reach a screen at the fire time.
 */
function cancelledWhileHeld(order: Order): boolean {
  if (order.status !== 'cancelled' || order.cancelled_at == null) return false;
  const at = Date.parse(order.cancelled_at);
  if (Number.isNaN(at)) return false;
  const before = (order.events ?? []).filter((event) => Date.parse(event.at) <= at);
  return heldFromKitchen({ ...order, events: before }, at);
}

/**
 * The tickets waiting at one station, oldest first (the newest is last). A ticket whose lines
 * all got a "Listo" is gone; one sent more than `KITCHEN_HOURS` ago is too. A "Revisado" counts
 * only from a person the staff list `kitchen` gives `pos.kitchen`, and a "Listo" from anybody it
 * does not show without it (#1571: `checksAllergy`, `marksReady`).
 */
export function kitchenTickets(
  orders: readonly Order[],
  stations: readonly Station[],
  stationId: string,
  nowMs: number,
  kitchen: KitchenStaff,
  weightItems: ReadonlySet<string> = new Set(),
  /** #1626: the dishes agotado on this tablet's menu now. */
  soldOutItems: ReadonlySet<string> = new Set(),
  /** #1649: now on the server's clock (`onServerClock(now)`), which a hold on the kitchen reads. */
  serverNowMs: number = nowMs,
): KitchenTicketView[] {
  const since = nowMs - KITCHEN_HOURS * 3600_000;
  const found: KitchenTicketView[] = [];
  for (const order of orders) {
    // #1649: a take-out for later is listed under "Programados" until it is time.
    if (heldFromKitchen(order, serverNowMs)) continue;
    if (cancelledWhileHeld(order)) continue;
    const checked = checkedAllergies(order, kitchen);
    // #1775: the table's allergy goes on every dish of its tickets, sent before it or after.
    const table = tableAllergyOf(order);
    // #1658: a "Listo" taken back with "Volver a cocina" no longer clears its ticket. #1712: nor
    // the dish a recall of some dishes took back; each ready dish with the "Listo" marking it.
    // #1725: only the "Listo" of this station's part of a combo (Barra's drink is not Cocina's).
    const cover = readyCoverOf(order, kitchen, stationId);
    // #1673: a dish a "Rehacer" replaced while it was open is not cooked from this ticket.
    const replaced = replacementsAt(order, kitchen, stations, nowMs);
    // #1903 (proposed, recommended default "avisar-meseros"): a dish agotado on the menu now that
    // the kitchen has not finished cannot be made, sent before the mark or after it (#1626's
    // `sold_out_sent`, which managers still see). The one rule the waiter's tablet reads too
    // (`soldOutSentLines`: an open order, no counted "Listo" or "Lista para servir"), so Cocina
    // never says "Agotado" of a dish a closed order or a served dish holds.
    const marked = new Set(soldOutSentLines(order, soldOutItems, kitchen).map((line) => line.id));
    const soldOutOf = (line: OrderLine) => marked.has(line.id);
    // #1811: a dish "Pasar a…" moved to another station leaves this station's ticket, even when
    // this screen stands in for that station (one this tablet does not have): it then shows here
    // as a ticket of its own, whose "Listo" names the station the move names.
    const moves = movesOf(order, kitchen);
    const movedAway = (id: string) => {
      const move = moves.get(id);
      return move !== undefined && move.stationId !== stationId;
    };
    const sentHere = new Set<unknown>(
      (order.events ?? [])
        .filter((event) => event.kind === 'sent' && stationOf(event, stations) === stationId)
        .flatMap((event): unknown[] =>
          Array.isArray(event.data?.line_ids) ? (event.data.line_ids as unknown[]) : [],
        ),
    );
    // TM-2126: a dish two tablets sent is drawn once, by its station's earliest send; a send
    // with nothing new is no ticket and makes no later one an "Adición".
    // TODO: #2136 draw only among sends inside the window (a far-behind clock hides the dish).
    const drawn = ticketLines(order, (event) => stationOf(event, stations));
    const sentEvents = (order.events ?? [])
      .filter(
        (event) =>
          event.kind === 'sent' &&
          stationOf(event, stations) === stationId &&
          (drawn.get(event.id)?.length ?? 0) > 0,
      )
      .sort(bySend);
    sentEvents.forEach((event, index) => {
      if (Date.parse(event.at) < since) return;
      const ids = (drawn.get(event.id) ?? []).filter((id) => !movedAway(id));
      // TM-1960: a voided dish is not waited for while another dish of the ticket is live.
      const named = new Set(readyIdsOf(order, ids));
      const open = ids.filter((id) => !replaced.firstTickets.has(id) && named.has(id));
      if (ids.length === 0 || open.every((id) => cover.has(id))) return;
      const byId = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
      const shown = [...liveLineIds(order, ids)]
        .map((id) => byId.get(id))
        .filter((line): line is OrderLine => line !== undefined);
      // Nothing of the ticket is on the order any more: nothing to show.
      if (shown.length === 0) return;
      // A cancelled order keeps its dishes as they were (they are not voided one by one): the
      // cook still sees the ticket, with every dish under "NO PREPARAR", until "Listo".
      const cancelled = order.status === 'cancelled';
      const allergy = allergyOfTicket(shown, checked, table);
      const doubtful = doubtfulOf(
        order,
        ids,
        allergy.allergyChecked ? [] : allergy.allergyLineIds,
        kitchen,
      );
      found.push({
        key: `${order.id}:${event.id}`,
        orderId: order.id,
        order,
        stationId,
        sentAt: waitingSince(order, event.at),
        // #1673: its "Listo" names only what is still cooked here, so it never reads as the
        // replaced dish cooked (that would make the REHACER a dish of its own). #1712: nor what
        // is done already: "Listo lo que falta".
        lineIds: open.filter((id) => !cover.has(id)),
        lines: shown.map((line) => {
          const voided = cancelled || line.void != null;
          const struck = replaced.firstTickets.has(line.id);
          const doneBy = struck ? [] : (cover.get(line.id) ?? []);
          return {
            // #1725: a combo shows here with only this station's part ("INFANTIL" + its drink).
            ...kitchenLineView(partLine(line, stationId, stations), weightItems, table),
            voided,
            // #1903: never a dish already done (it was made before it ran out) or struck.
            soldOut: !voided && !struck && doneBy.length === 0 && soldOutOf(line),
            replaced: struck,
            done: doneBy.length > 0,
            doneBy,
            movable: !struck && movableLine(line, cancelled),
            // #1831: "CAMBIO: sin aguacate" on the dish whose extras changed on this ticket.
            change: voided ? null : kitchenChange(order, line, { stationId, stations }),
          };
        }),
        addition: index > 0,
        ...allergy,
        doubtful,
        remakeIds: [],
        remake: null,
        pickupMs: order.pickup_at == null ? null : pickupMs(order),
        movedFrom: null,
        // A held take-out's ticket starts when it was released, not at its `sent` event.
        noteNewAt: lateNoteAt(order, waitingSince(order, event.at)),
      });
    });
    found.push(
      ...movedTickets(order, moves, stations, stationId, since, {
        sentHere,
        cover,
        replaced,
        checked,
        kitchen,
        weightItems,
        soldOutOf,
        table,
      }),
    );
    found.push(
      ...remakeTickets(
        order,
        stations,
        stationId,
        since,
        kitchen,
        weightItems,
        checked,
        replaced,
        soldOutOf,
      ),
    );
  }
  return found.sort(
    (a, b) =>
      a.sentAt.localeCompare(b.sentAt) ||
      Number(a.remake !== null) - Number(b.remake !== null) ||
      a.key.localeCompare(b.key),
  );
}

/** TM-1960: a ticket of voided dishes only: its button reads "Quitar", not "Listo". */
export function allVoided(lines: readonly { voided: boolean }[]): boolean {
  return lines.length > 0 && lines.every((line) => line.voided);
}

/**
 * TM-1960: of the ids a `sent` event names, the ones a "Listo" must name and wait for: the live
 * dishes. A dish voided with nothing left of it never holds a ticket back and is never marked
 * ready; a ticket of nothing else (or of a cancelled order) names them all, so "Quitar" clears it.
 */
export function readyIdsOf(order: Order, ids: readonly string[]): string[] {
  if (order.status === 'cancelled') return [...ids];
  const byId = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
  const live = ids.filter((id) => {
    const last = byId.get([...liveLineIds(order, [id])][0] ?? id);
    return last !== undefined && last.void == null;
  });
  return live.length === 0 ? [...ids] : live;
}

/** Whole minutes since the ticket was sent; never negative (a device clock can be behind). */
export function minutesSince(sentAt: string, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - Date.parse(sentAt)) / 60_000));
}
