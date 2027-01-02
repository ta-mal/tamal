import { hasPermission } from '@tamal/api-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fireClock, heldOrders, pickupClock } from '../../../local/pickupView';
import { onServerClock } from '../../../local/serverClock';
import { showStation } from '../../../local/stationScreens';
import { clockOf } from '../order/clock';
import {
  allVoided,
  KITCHEN_HOURS,
  KITCHEN_SLOW_MIN,
  kitchenTickets,
  minutesSince,
  type KitchenLineView,
  type KitchenTicketView,
} from '../../../local/kitchenDocs';
import { readyTickets, type ReadyTicketView } from '../../../local/kitchenListas';
import {
  NOTE_SEEN_KEY,
  type NoteSeen,
  noteSeenIn,
  seenAfterTap,
  unseenNote,
  withoutOld,
} from '../../../local/kitchenNote';
import { isLate, lateAsk } from '../../../local/kitchenPace';
import { useOrderCommands, useVoidInfo } from '../../../local/orderStore';
import { useStations } from '../../../local/useStations';
import { useKitchenOrders } from '../../../local/useKitchen';
import { localWrites } from '../../../local/writes';
import { kitchenTitle, orderTitle } from '../orders';
import { usePosContext } from '../PosContext';
import { CocinaTicket, tappable } from './CocinaTicket';
import { eachLine, rowAction } from './cocinaGroups';
import {
  dishKey,
  type Held,
  failedToggle,
  hiddenKeys,
  keptToggles,
  overHeld,
  readHeld,
  readToggles,
  savedToggle,
  type Toggle,
  writtenReadyId,
} from './cocinaTaps';
import { K } from './kitchenStrings';
import { KitchenSoldOut } from './KitchenSoldOut';
import { ListasPanel } from './ListasPanel';
import { dishTally } from './cocinaTally';
import { StationChip } from './StationChip';
import { TodoStrip } from './TodoStrip';
import { otherStationWithTickets, stationCounts } from './stationCounts';
import { VouchSheet } from './VouchSheet';
import './kitchen.css';
import './kitchenBig.css';

/** #1811: a dish this screen moved to another station, while its "Deshacer" lasts. */
interface MovedDish {
  orderId: string;
  lineId: string;
  eventId: string;
  /** Where it was: "Deshacer" moves it back here. */
  fromStationId: string;
  /** The station it went to, by name. */
  toName: string;
  text: string;
}

/** #1580: the kitchen event a manager is confirming with their PIN. */
interface Vouching {
  orderId: string;
  eventId: string;
  what: string;
  who: string;
}

const STATION_KEY = 'tamal.kitchen.station';
/** A ticket waits this long before it turns amber, then red. */
const SLOW_MIN = KITCHEN_SLOW_MIN;
const LATE_MIN = 2 * KITCHEN_SLOW_MIN;
/** "Listo" can be taken back with "Deshacer" for this long before it is saved (#1425). */
export const UNDO_MS = 5_000;

/**
 * #1775: a "Revisado" being saved is for the ticket as it showed: the same ticket with a table
 * allergy mark added since reads unchecked again, with its button back.
 */
const checkKey = (ticket: KitchenTicketView): string =>
  `${ticket.key}|${ticket.tableAllergyIds.join(',')}`;

function remembered(): string | null {
  try {
    return window.localStorage.getItem(STATION_KEY);
  } catch {
    return null;
  }
}

function savedNoteSeen(): string | null {
  try {
    return window.localStorage.getItem(NOTE_SEEN_KEY);
  } catch {
    return null;
  }
}

function saveNoteSeen(seen: NoteSeen): void {
  try {
    window.localStorage.setItem(NOTE_SEEN_KEY, JSON.stringify(seen));
  } catch {
    // Storage refused: the note reads as seen until the page closes.
  }
}

/**
 * The clock the "hace 6 min" reads, moved on every 20 s: the server's as this tablet knows it
 * (TM-2153: the tickets are stamped on it, whatever this tablet's own hour).
 */
function useNow(): number {
  const [now, setNow] = useState(() => onServerClock(Date.now()));
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(onServerClock(Date.now()));
    }, 20_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

/**
 * "Cocina" (TM-1407): the tickets sent to one station, newest last, each with its dishes, the
 * table or order name, the time since it was sent and a big "Listo" that clears it. "Listo" is
 * an order fact (`kitchen_ready`) that syncs like the others, so two screens agree.
 */
export function CocinaScreen() {
  const { orders, weightItems, offMenuItems, soldOutItems, kitchen, names, failed, readAt } =
    useKitchenOrders();
  // #1930: the lines that are a dish the menu does not have: their tickets say "Fuera de menú".
  const offMenuLines = useMemo(
    () =>
      new Set(
        (orders ?? [])
          .flatMap((order) => order.lines ?? [])
          .filter((line) => offMenuItems.has(line.menu_item_id))
          .map((line) => line.id),
      ),
    [orders, offMenuItems],
  );
  const stations = useStations();
  const commands = useOrderCommands();
  const pos = usePosContext();
  const [vouching, setVouching] = useState<Vouching | null>(null);
  const now = useNow();
  const [picked, setPicked] = useState<string | null>(remembered);
  const [error, setError] = useState<string | null>(null);
  // #1425, #1762: "Listo" is written on the tablet at the tap, then hides the ticket and shows
  // "Deshacer" for UNDO_MS; "Deshacer" adds the recall that takes it back.
  const [held, setHeld] = useState<readonly Held[]>([]);
  // TM-2156: the new table notes this device's cook has seen (local to the device).
  const [noteSeen, setNoteSeen] = useState<NoteSeen>(() => noteSeenIn(savedNoteSeen()));
  const [checking, setChecking] = useState<ReadonlySet<string>>(() => new Set());
  // #1658: "Listas" open in place of the pending tickets, what is being sent back, and the toast.
  const [listasOpen, setListasOpen] = useState(false);
  // #1915: only the late tickets; Mesas' "Cocina: N atrasadas" chip opens Cocina with it on.
  const [lateOnly, setLateOnly] = useState<boolean>(() => lateAsk.take());
  const [recalling, setRecalling] = useState<ReadonlySet<string>>(() => new Set());
  const [recalled, setRecalled] = useState<string | null>(null);
  // #1712: dishes tapped, by `dishKey`, with the state they were tapped to; `saved` once the save
  // is done and the orders were not read again since the tap (the next read clears it).
  const [toggled, setToggled] = useState<ReadonlyMap<string, Toggle>>(() => new Map());
  // #1762: the end of each written "Listo"'s "Deshacer" time, by ticket; the tickets whose
  // "Listo" is being written; the screen is still up. A "Listo" on a ticket in either writes
  // nothing, so "Deshacer" always takes back the only one this screen wrote.
  const timers = useRef(new Map<string, number>());
  const writing = useRef(new Set<string>());
  const alive = useRef(true);
  const ordersRef = useRef<unknown>(null);
  // #1811: the dish whose "Pasar a…" is open, and the last move still in its "Deshacer" time; its
  // paper prints at the other station once that time is over (or when the screen goes).
  const [moving, setMoving] = useState<{ ticketKey: string; lineId: string } | null>(null);
  const [moved, setMoved] = useState<MovedDish | null>(null);
  // TODO: #1819 keep the waiting paper on the tablet, so a reload inside the 5 s still prints it.
  const movedRef = useRef<{ dish: MovedDish; timer: number } | null>(null);
  // The paper of a move still waiting prints when the screen goes, with the commands of then.
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  const printMoved = useCallback((dish: MovedDish) => {
    void Promise.resolve(commandsRef.current?.printKitchenMove(dish.orderId, dish.eventId)).catch(
      () => undefined,
    );
  }, []);
  const settleMove = useCallback(() => {
    const waiting = movedRef.current;
    if (waiting === null) return;
    window.clearTimeout(waiting.timer);
    movedRef.current = null;
    printMoved(waiting.dish);
  }, [printMoved]);
  useEffect(() => settleMove, [settleMove]);
  const readAtRef = useRef(0);
  const tapCount = useRef(0);

  useEffect(() => {
    alive.current = true;
    const waiting = timers.current;
    return () => {
      // Every "Listo" is written at its tap: only the "Deshacer" times end with the screen.
      alive.current = false;
      for (const timer of waiting.values()) window.clearTimeout(timer);
      waiting.clear();
    };
  }, []);

  const station =
    stations.find((s) => s.id === picked) ??
    stations.find((s) => s.kind === 'kitchen') ??
    stations[0];
  // TM-2116: while this screen is up, every pull tells the server which station it shows, so a
  // station that "Recibe en pantalla" counts a send as reached.
  const shownId = station?.id ?? null;
  useEffect(() => {
    showStation(shownId);
    return () => {
      showStation(null);
    };
  }, [shownId]);
  const { timeZone } = useVoidInfo();
  // #1649: a hold on the kitchen is read on the server's clock (`now` already is, TM-2153).
  const serverNow = now;
  const tickets = useMemo(
    () =>
      station === undefined || orders === null
        ? []
        : kitchenTickets(
            orders,
            stations,
            station.id,
            now,
            kitchen,
            weightItems,
            soldOutItems,
            serverNow,
          ),
    [orders, stations, station, now, kitchen, weightItems, soldOutItems, serverNow],
  );
  // TM-2156: tickets of every station, for the dot on a station's chip and to forget the gone.
  const everyTicket = useMemo(
    () =>
      orders === null
        ? []
        : stations.flatMap((each) =>
            kitchenTickets(
              orders,
              stations,
              each.id,
              now,
              kitchen,
              weightItems,
              soldOutItems,
              serverNow,
            ),
          ),
    [orders, stations, now, kitchen, weightItems, soldOutItems, serverNow],
  );
  const freshStations = useMemo(
    () => new Set(everyTicket.filter((t) => unseenNote(t, noteSeen)).map((t) => t.stationId)),
    [everyTicket, noteSeen],
  );
  useEffect(() => {
    const keep = withoutOld(noteSeen, now, KITCHEN_HOURS);
    if (keep === noteSeen) return;
    saveNoteSeen(keep);
    setNoteSeen(keep);
  }, [noteSeen, now]);
  ordersRef.current = orders;
  readAtRef.current = readAt;
  const scheduled = useMemo(
    () => (orders === null ? [] : heldOrders(orders, serverNow)),
    [orders, serverNow],
  );
  const canFire = pos !== null && hasPermission(pos.permissions, 'pos.sell');
  async function fire(orderId: string) {
    setError(null);
    try {
      await commands?.fireKitchen(orderId);
    } catch {
      setError(K.fireFailed);
    }
  }
  // TM-2148: every station's pending tickets, from the same list each station draws.
  const lists = useMemo(
    () =>
      new Map(
        stations.map((s) => [
          s.id,
          orders === null
            ? []
            : kitchenTickets(
                orders,
                stations,
                s.id,
                now,
                kitchen,
                weightItems,
                soldOutItems,
                serverNow,
              ),
        ]),
      ),
    [orders, stations, now, kitchen, weightItems, soldOutItems, serverNow],
  );
  const listas = useMemo(
    () =>
      station === undefined || orders === null
        ? []
        : readyTickets(orders, stations, station.id, now, kitchen, weightItems, serverNow),
    [orders, stations, station, now, kitchen, weightItems, serverNow],
  );
  // The toast "Mesa 2: vuelve a cocina." goes after UNDO_MS, like the "Listo" one.
  useEffect(() => {
    if (recalled === null) return;
    const timer = window.setTimeout(() => {
      setRecalled(null);
    }, UNDO_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [recalled]);

  useEffect(() => {
    // #1712: a dish tap shows its new state until the list itself reads it (or the ticket left).
    setToggled((all) => {
      const keep = keptToggles(all, tickets);
      return keep.size === all.size ? all : keep;
    });
  }, [tickets]);
  // #1712: once its save is done, a tap shows the list's own state at the next read of the
  // orders, even when another screen's fact keeps the list from showing what was tapped.
  // #1762: a written "Listo" likewise stops hiding its ticket at that read.
  // TODO: #1716 clear saved taps when that read fails (`failed`), or the dish stays blocked.
  useEffect(() => {
    setToggled((all) => {
      const keep = readToggles(all, readAt);
      return keep.size === all.size ? all : keep;
    });
    setHeld(readHeld);
  }, [orders, readAt]);

  // #1915: opened from Mesas' chip while a bar was the last station chosen, Cocina moves to the
  // kitchen once; after that the person's own station choice stands.
  const kitchenId = stations.find((s) => s.kind === 'kitchen')?.id;
  const toKitchen = useRef(false);
  useEffect(() => {
    if (toKitchen.current || station === undefined) return;
    toKitchen.current = true;
    if (lateOnly && station.kind !== 'kitchen' && kitchenId !== undefined) setPicked(kitchenId);
  }, [lateOnly, station, kitchenId]);

  if (failed && orders === null) return <p role="alert">{K.readFailed}</p>;
  if (stations.length === 0) return <p className="hint">{K.noStations}</p>;
  if (orders === null || station === undefined) return <p role="status">{K.loading}</p>;

  // #1762: "Listo" is written on the tablet first (it waits to be pushed like any order change),
  // so a tablet that closes, reloads or dies right after the tap keeps it; only once it is
  // written does the ticket hide and "Deshacer" show. It stays hidden until the orders are read
  // again (no flicker back); then the list is the truth (#1712: another screen may have sent a
  // dish back meanwhile).
  /** TM-2156: the cook read the ticket's new note (tapped it, or marked the ticket Listo). */
  function seeNote(ticket: KitchenTicketView) {
    if (!unseenNote(ticket, noteSeen)) return;
    const next = seenAfterTap(noteSeen, ticket);
    saveNoteSeen(next);
    setNoteSeen(next);
  }

  async function ready(ticket: KitchenTicketView) {
    if (writing.current.has(ticket.key) || timers.current.has(ticket.key)) return;
    setError(null);
    seeNote(ticket);
    writing.current.add(ticket.key);
    const readAtTap = ordersRef.current;
    let eventId: string | null;
    try {
      if (commands === null) throw new Error('no order commands');
      const order = await commands.markKitchenReady(
        ticket.orderId,
        ticket.stationId,
        ticket.lineIds,
        ticket.remakeIds,
      );
      eventId = writtenReadyId(order, ticket.stationId);
    } catch {
      setError(K.failed);
      return;
    } finally {
      writing.current.delete(ticket.key);
    }
    if (!alive.current) return;
    const title = kitchenTitle(ticket.order);
    // Read again since the tap: the list already has the "Listo" (as `savedToggle`).
    // TODO: #1879 a read that began before the write counts here; compare write counts (`readAt`).
    const read = ordersRef.current !== readAtTap;
    setHeld((all) => [
      ...all.filter((h) => h.ticket.key !== ticket.key),
      { ticket, title, over: false, read, eventId },
    ]);
    // Set in the same turn as `writing` was cleared: no tap falls in between.
    const timer = window.setTimeout(() => {
      timers.current.delete(ticket.key);
      setHeld((all) => overHeld(all, ticket.key));
    }, UNDO_MS);
    timers.current.set(ticket.key, timer);
  }

  // #1547: "Revisado" saves at once (no undo: it only says the kitchen saw the allergy, and a
  // second tap elsewhere changes nothing). Shown as checked while it saves.
  async function check(ticket: KitchenTicketView) {
    setError(null);
    setChecking((all) => new Set(all).add(checkKey(ticket)));
    try {
      await commands?.markAllergyChecked(
        ticket.orderId,
        ticket.stationId,
        ticket.allergyLineIds,
        ticket.tableAllergyIds,
      );
    } catch {
      setError(K.checkFailed);
      setChecking((all) => {
        const next = new Set(all);
        next.delete(checkKey(ticket));
        return next;
      });
    }
  }

  // #1658: "Volver a cocina" saves at once (a new fact; a wrong one is undone with "Listo") and
  // shows the pending tickets again, the one sent back in its place by age.
  async function recall(row: ReadyTicketView) {
    setError(null);
    setRecalling((all) => new Set(all).add(row.key));
    // #1762: a "Listo" of this screen on the same ticket still in its "Deshacer" time is already
    // written: its "Deshacer" ends and the recall names it too, even before the list read it.
    const mine = endUndo(row.key);
    try {
      if (commands === null) throw new Error('no order commands');
      await commands.recallKitchenReady(row.orderId, row.stationId, withMine(row.eventIds, mine));
      // One saved and held hidden must not keep the ticket hidden now that it is back.
      setHeld((all) => all.filter((h) => h.ticket.key !== row.key));
      setRecalled(K.recalled(kitchenTitle(row.order)));
      setListasOpen(false);
    } catch {
      setError(K.recallFailed);
    } finally {
      setRecalling((all) => {
        const next = new Set(all);
        next.delete(row.key);
        return next;
      });
    }
  }

  // #1712: one tap on a dish saves at once: done (a "Listo" naming that dish) or, on a done dish,
  // taken back (a recall naming only it). It shows the new state while it saves. The last dish
  // still to make is the ticket's "Listo" (5 s "Deshacer", then Listas).
  // #1924: a row of the same dish stands for several lines: one tap acts on each of them, and
  // when they are all that is left to make, it is the ticket's "Listo".
  async function dishRow(ticket: KitchenTicketView, lines: readonly KitchenLineView[]) {
    if (commands === null || lines.some((l) => toggled.has(dishKey(ticket, l)))) return;
    const doneNow = (l: KitchenLineView) => toggled.get(dishKey(ticket, l))?.done ?? l.done;
    const left = ticket.lines.filter((l) => tappable(l) && !doneNow(l));
    if (rowAction(lines, left) === 'ready') {
      void ready(ticket);
      return;
    }
    // A plate that fails stops the row, with its message left on screen: never cleared by the next.
    await eachLine(lines, (line) => dish(ticket, line));
  }

  // Resolves true when the tap was saved (or needed no write), false when it failed (`error` says so).
  async function dish(ticket: KitchenTicketView, line: KitchenLineView): Promise<boolean> {
    const key = dishKey(ticket, line);
    // One tap at a time per dish: the next waits until the list read the last (`readToggles`).
    if (toggled.has(key) || commands === null) return true;
    const doneOf = (l: KitchenLineView) => toggled.get(dishKey(ticket, l))?.done ?? l.done;
    const left = ticket.lines.filter((l) => tappable(l) && !doneOf(l));
    if (!line.done && left.length === 1 && left[0]?.id === line.id) {
      void ready(ticket);
      return true;
    }
    setError(null);
    tapCount.current += 1;
    const tap = tapCount.current;
    setToggled((all) => new Map(all).set(key, { done: !line.done, saved: false, tap, after: 0 }));
    try {
      if (line.done) {
        await commands.recallKitchenDish(ticket.orderId, ticket.stationId, line.id, line.doneBy);
      } else {
        await commands.markKitchenReady(ticket.orderId, ticket.stationId, [line.id]);
      }
      // Saved: if the orders on screen were read after this write the list shows the truth now;
      // else (a read already under way when it saved shows the dish as it was) the next read does.
      const writes = localWrites.getCount();
      setToggled((all) => savedToggle(all, key, tap, writes, readAtRef.current));
      return true;
    } catch {
      setError(line.done ? K.dishUndoFailed : K.dishFailed);
      setToggled((all) => failedToggle(all, key, tap));
      return false;
    }
  }

  // #1712: "Volver" on one dish of a Listas row: only that dish goes back; the rest stays done.
  async function recallDish(row: ReadyTicketView, line: KitchenLineView) {
    setError(null);
    setRecalling((all) => new Set(all).add(row.key));
    const mine = endUndo(row.key);
    try {
      if (commands === null) throw new Error('no order commands');
      const named = withMine(line.doneBy, mine);
      await commands.recallKitchenDish(row.orderId, row.stationId, line.id, named);
      setHeld((all) => all.filter((h) => h.ticket.key !== row.key));
      setRecalled(K.dishRecalled(`${line.qty} ${line.name}`, kitchenTitle(row.order)));
      setListasOpen(false);
    } catch {
      setError(K.recallFailed);
    } finally {
      setRecalling((all) => {
        const next = new Set(all);
        next.delete(row.key);
        return next;
      });
    }
  }

  // #1811: a long press on a dish opens "Pasar a…" under it; a dish done here is not moved, and
  // the screen says so (the cook takes the "hecho" back first).
  function askMove(ticket: KitchenTicketView, line: KitchenLineView) {
    const done = toggled.get(dishKey(ticket, line))?.done ?? line.done;
    if (done || !line.movable) {
      setMoving(null);
      setError(done ? K.moveDone : null);
      return;
    }
    if (stations.length < 2) {
      setError(K.moveNoStation);
      return;
    }
    setError(null);
    setMoving({ ticketKey: ticket.key, lineId: line.id });
  }

  // #1811: one tap on the other station moves the dish there at once (a new fact, `kitchen_moved`);
  // the toast keeps "Deshacer" for UNDO_MS and the other station's paper prints once it is over.
  async function move(
    ticket: KitchenTicketView,
    line: KitchenLineView,
    to: { id: string; name: string },
  ) {
    setMoving(null);
    setError(null);
    if (commands === null) return;
    try {
      const { eventId } = await commands.moveKitchenDish(ticket.orderId, line.id, to.id);
      if (eventId === null) return;
      settleMove();
      const dish: MovedDish = {
        orderId: ticket.orderId,
        lineId: line.id,
        eventId,
        // Back to the station the ticket names, or this screen's when it stands in for one this
        // tablet does not have (a move must name a station the tablet knows).
        fromStationId: stations.some((s) => s.id === ticket.stationId)
          ? ticket.stationId
          : (station?.id ?? ticket.stationId),
        toName: to.name,
        text: K.moved(line.name, to.name),
      };
      const timer = window.setTimeout(() => {
        settleMove();
        setMoved((shown) => (shown?.eventId === eventId ? null : shown));
      }, UNDO_MS);
      movedRef.current = { dish, timer };
      setMoved(dish);
    } catch (failure) {
      const code = (failure as { code?: unknown } | null)?.code;
      setError(code === 'dish_ready' ? K.moveDone : K.moveFailed);
    }
  }

  // #1811: "Deshacer" moves the dish back where it was (a new fact too); nothing was printed yet.
  async function undoMove() {
    const waiting = movedRef.current;
    if (waiting === null) return;
    window.clearTimeout(waiting.timer);
    movedRef.current = null;
    setMoved(null);
    const { dish } = waiting;
    try {
      if (commands === null) throw new Error('no order commands');
      await commands.moveKitchenDish(dish.orderId, dish.lineId, dish.fromStationId);
    } catch (failure) {
      // The move stands: say why (marked done over there meanwhile) and print it there.
      const code = (failure as { code?: unknown } | null)?.code;
      setError(code === 'dish_ready' ? K.moveUndoDone(dish.toName) : K.moveUndoFailed);
      printMoved(dish);
    }
  }

  /** Ends a ticket's "Deshacer" here and hands back its "Listo" (null: none was showing). */
  function endUndo(key: string): Held | null {
    const timer = timers.current.get(key);
    if (timer === undefined) return null;
    window.clearTimeout(timer);
    timers.current.delete(key);
    setHeld((all) => all.filter((h) => h.ticket.key !== key));
    return held.find((h) => h.ticket.key === key) ?? null;
  }

  /** The "Listo" events a recall names, with this screen's own one when it has its id. */
  function withMine(eventIds: readonly string[], mine: Held | null): readonly string[] {
    const id = mine?.eventId ?? null;
    return id === null || eventIds.includes(id) ? eventIds : [...eventIds, id];
  }

  // #1762: "Deshacer" takes back a "Listo" already written: it adds the `kitchen_recalled` naming
  // it, as "Volver a cocina" does, and the ticket shows again once the list reads it.
  async function undo(key: string) {
    const mine = endUndo(key);
    if (mine === null) return;
    try {
      if (commands === null || mine.eventId === null) throw new Error('nothing to take back');
      await commands.recallKitchenReady(mine.ticket.orderId, mine.ticket.stationId, [mine.eventId]);
    } catch {
      setError(K.undoFailed);
    }
  }

  const heldKeys = hiddenKeys(held);
  const pill = held.findLast((h) => !h.over);
  const waiting = tickets.filter((t) => !heldKeys.has(t.key));
  // #1915: "atrasadas" are this station's tickets sent 10 minutes ago or more (a cancelled
  // order's ticket stays until Listo, so it counts, as its red age says).
  const lateCount = waiting.filter((t) => isLate(t.sentAt, now)).length;
  // TM-2306: "Por hacer": each dish across every waiting ticket of this station (the late filter
  // only narrows the wall), a dish just tapped done counting as done before the list reads it.
  const totals = dishTally(
    waiting,
    (ticket, line) => toggled.get(dishKey(ticket, line))?.done ?? line.done,
  );
  const shown = lateOnly ? waiting.filter((t) => isLate(t.sentAt, now)) : waiting;
  const counts = stationCounts(
    stations,
    (id) => lists.get(id) ?? [],
    held.filter((h) => !h.read).map((h) => h.ticket),
  );
  const countOf = (id: string): number => counts.get(id) ?? 0;
  const elsewhere = otherStationWithTickets(stations, counts, station.id);
  const pick = (id: string): void => {
    setPicked(id);
    try {
      window.localStorage.setItem(STATION_KEY, id);
    } catch {
      // Storage refused: the choice lasts until the page closes.
    }
  };

  return (
    <section className="cocina" data-testid="cocina" aria-label={K.title}>
      <div className="cocina-bar">
        {stations.length > 1 && (
          <div className="cocina-stations" role="group" aria-label={K.stations}>
            {stations.map((each) => (
              <StationChip
                key={each.id}
                name={K.stationChip(each.name, countOf(each.id))}
                pressed={each.id === station.id}
                freshNote={freshStations.has(each.id)}
                onPick={() => {
                  pick(each.id);
                }}
              />
            ))}
          </div>
        )}
        <button
          type="button"
          className="cocina-station cocina-listas-chip"
          aria-pressed={listasOpen}
          aria-label={K.listasFor(listas.length)}
          data-testid="cocina-listas-chip"
          onClick={() => {
            setListasOpen((open) => !open);
          }}
        >
          {K.listas}
          {/* TM-2122: its place is kept with no count, so the first "Listo" does not jump. */}
          <b className="cocina-listas-count" data-empty={listas.length === 0} aria-hidden="true">
            {listas.length}
          </b>
        </button>
        <KitchenSoldOut stationId={station.id} />
        <span className="cocina-count" role="status">
          {K.count(shown.length)}
        </span>
        {(lateCount > 0 || lateOnly) && (
          <button
            type="button"
            className="cocina-station cocina-late-chip"
            aria-pressed={lateOnly}
            data-testid="cocina-late-chip"
            onClick={() => {
              setLateOnly((on) => !on);
            }}
          >
            {K.late(lateCount)}
          </button>
        )}
        {/* TM-2306: inside the pinned bar, so it stays in view while the tickets scroll. Hidden
            while "Listas" is open (no tickets to make then). */}
        {!listasOpen && <TodoStrip totals={totals} />}
      </div>
      {/* TM-2122: the notice is one pill over the bottom of the screen, never in the list's
          flow (08-pos-design.md section 9: one at a time, a new one replaces it), so the
          tickets do not move when a "Listo" is tapped or when its "Deshacer" ends. An earlier
          ticket's "Deshacer" is still there from "Listas". TM-2254: it is never in the pinned
          bar either, so the bar stays one row. */}
      <div className="cocina-toasts">
        {recalled !== null && (
          <p className="cocina-undo" role="status" data-testid="cocina-recalled">
            <span>{recalled}</span>
          </p>
        )}
        {/* #1811: a move's "Deshacer" is the one pill while it lasts (one at a time). */}
        {recalled === null && moved !== null && (
          <p className="cocina-undo" role="status" data-testid="cocina-moved">
            <span>{moved.text}</span>
            <button
              type="button"
              className="cocina-undo-button"
              onClick={() => {
                void undoMove();
              }}
            >
              {K.undo}
            </button>
          </p>
        )}
        {recalled === null && moved === null && pill !== undefined && (
          <p key={pill.ticket.key} className="cocina-undo" role="status">
            <span>
              {allVoided(pill.ticket.lines) ? K.dismissDone(pill.title) : K.readyDone(pill.title)}
            </span>
            <button
              type="button"
              className="cocina-undo-button"
              onClick={() => {
                void undo(pill.ticket.key);
              }}
            >
              {K.undo}
            </button>
          </p>
        )}
      </div>
      {error !== null && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {/* "Programados" stays above the live tickets; "Listas" (#1658) shows in their place alone. */}
      {!listasOpen && scheduled.length > 0 && (
        <section className="cocina-held" data-testid="cocina-held" aria-label={K.held}>
          <h2 className="cocina-held-title">{K.held}</h2>
          <ul className="cocina-held-list">
            {scheduled.map((row) => {
              const title = `${orderTitle(row.order)} · ${row.order.folio}`;
              const fires = fireClock(row.order, timeZone);
              return (
                <li key={row.orderId} className="cocina-held-row" data-order={row.orderId}>
                  <strong className="cocina-held-name">{title}</strong>
                  <span>{K.pickup(pickupClock(row.order, timeZone) ?? '')}</span>
                  <span>{fires === null ? K.firesOnSync : K.fires(fires)}</span>
                  <span>{K.dishes(row.dishes)}</span>
                  {canFire && (
                    <button
                      type="button"
                      className="cocina-held-fire"
                      aria-label={K.fireNowFor(title)}
                      onClick={() => {
                        void fire(row.orderId);
                      }}
                    >
                      {K.fireNow}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {listasOpen ? (
        <ListasPanel
          rows={listas}
          now={now}
          recalling={recalling}
          onRecall={(row) => {
            void recall(row);
          }}
          onRecallDish={(row, line) => {
            void recallDish(row, line);
          }}
          onClose={() => {
            setListasOpen(false);
          }}
        />
      ) : shown.length === 0 ? (
        <div className="cocina-empty" data-testid="cocina-empty">
          <strong>{lateOnly ? K.lateNone : K.empty}</strong>
          <span>{lateOnly ? K.lateOnlyHint : K.emptyHint}</span>
          {!lateOnly && elsewhere !== null && (
            <button
              type="button"
              className="cocina-empty-other"
              data-testid="cocina-empty-other"
              onClick={() => {
                pick(elsewhere.id);
              }}
            >
              {K.otherStation(elsewhere.count, elsewhere.name)}
            </button>
          )}
        </div>
      ) : (
        <ol className="cocina-list">
          {shown.map((ticket) => {
            const minutes = minutesSince(ticket.sentAt, now);
            return (
              <CocinaTicket
                key={ticket.key}
                ticket={ticket}
                title={kitchenTitle(ticket.order)}
                minutes={minutes}
                pickup={
                  ticket.pickupMs === null
                    ? null
                    : K.pickup(clockOf(new Date(ticket.pickupMs).toISOString(), timeZone))
                }
                pace={minutes >= LATE_MIN ? 'late' : minutes >= SLOW_MIN ? 'slow' : 'ok'}
                doneOf={(line) => toggled.get(dishKey(ticket, line))?.done ?? line.done}
                busyOf={(line) => toggled.has(dishKey(ticket, line))}
                nameOf={(staffId) => names.get(staffId) ?? K.someone}
                canVouch={pos !== null}
                checking={checking.has(checkKey(ticket))}
                offMenuLines={offMenuLines}
                // Never this screen's own station, which also stands in for one it lacks.
                others={stations.filter((s) => s.id !== ticket.stationId && s.id !== station.id)}
                moving={moving?.ticketKey === ticket.key ? moving.lineId : null}
                onMoveAsk={(line) => {
                  askMove(ticket, line);
                }}
                onMove={(line, to) => {
                  void move(ticket, line, to);
                }}
                onMoveCancel={() => {
                  setMoving(null);
                }}
                noteNew={unseenNote(ticket, noteSeen)}
                onNoteSeen={() => {
                  seeNote(ticket);
                }}
                onDish={(lines) => {
                  void dishRow(ticket, lines);
                }}
                onReady={() => {
                  void ready(ticket);
                }}
                onCheck={() => {
                  void check(ticket);
                }}
                onVouch={(ask) => {
                  setVouching({ orderId: ticket.orderId, ...ask });
                }}
              />
            );
          })}
        </ol>
      )}
      {vouching !== null && pos !== null && (
        <VouchSheet
          what={vouching.what}
          name={vouching.who}
          authority={pos.authority}
          onConfirm={async (manager, keys) => {
            if (commands === null) throw new Error('no order commands');
            await commands.vouchEvent(vouching.orderId, vouching.eventId, {
              staffId: manager.id,
              keys,
            });
            setVouching(null);
          }}
          onClose={() => {
            setVouching(null);
          }}
        />
      )}
    </section>
  );
}
