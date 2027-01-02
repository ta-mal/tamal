import type { MenuItem, Order, OrderLine } from '@tamal/api-client';
import { MONEY_LIMITS } from '@tamal/money';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type ChangeExtrasCommand,
  type DiscountCommandInput,
  type DishInput,
  PosError,
  type RemakeDishInput,
  type RerouteTarget,
  type SendWhich,
  useOrderCommands,
  type VoidDishInput,
} from '../../local/orderStore';
import { owedPartsOf } from '../../local/comboParts';
import { failedVoidStations, liveLineIds, unprintedKitchenLines } from '../../local/orderDocs';
import { offlineNow } from '../../local/offlineNow';
import { standsReleased } from '../../local/release';
import { printerCutOff } from './printCutOff';
import type { RepeatResult } from '../../local/orderRepeat';
import { useStations } from '../../local/useStations';
import type { PinKeys } from '../../pin/pinCrypto';
import { S } from '../../strings';
import {
  inputOf,
  kilosText,
  pieces,
  steppable,
  ticketRows,
  unsentRows,
  wholeQty,
} from './order/lines';
import { addedRow } from './order/addedRow';
import { addedWhere, checkShortName } from './order/checkNames';
import { remakeToast } from './order/remakeStation';
import { seatPrinted } from './order/seatChecks';
import { voidedSaid } from './order/voidSoldOut';
import { joinNamesLower } from './stationNames';
import { partialSend } from './sendPartial';
import { reachedOnScreen } from './screenReach';
import { screenReaches } from '../../local/stationScreens';
import { screenOnline } from '../../local/screenOnline';

/** #1241: taps on "Repetir" closer than this are one tap. */
const REPEAT_DEBOUNCE_MS = 700;

/** Where the order is written: an order already open, or a table that will get one. */
export interface OrderTarget {
  orderId: string | null;
  tableId: string | null;
  /** The table's name, for the title while the order does not exist yet. */
  tableLabel?: string | null;
  /** With no table: "Para llevar" (default) or "Venta rápida". */
  channel?: 'takeout' | 'counter';
  /** The people at a table that has no order yet, when the waiter said (optional). */
  guests?: number | null;
  /** #1246: the name an order with no table opens with, when the waiter said (optional). */
  name?: string | null;
  /** #1817 "+ Agregar": the paid take-out the new bill goes out with (its own bill). */
  addOnOf?: string | null;
  /** #1883: the table note a table's order opens with, when the waiter said it first (optional). */
  note?: string | null;
  /** Open the order with the pay sheet already up: "Cobrar" from the table's sheet (#1136). */
  pay?: boolean;
  /**
   * #2168: "Cobrar" from Entregar's question on a closed take-out that still owes: the bill is
   * reopened first (reason and a manager's PIN, as any closed bill, #1988), then Cobrar opens.
   */
  reopenToPay?: boolean;
  /** Open the order with the split sheet already up: "Dividir" from the table's actions (#1242). */
  split?: boolean;
}

const ERRORS: Readonly<Record<string, string>> = S.pos.errors;

/** What a person is told when a write is refused, in words and with what to do. */
export function messageOf(error: unknown): string {
  const code = error instanceof PosError ? error.code : 'unknown';
  return ERRORS[code] ?? S.pos.errors.unknown;
}

/** Why a printer did not answer, in words. */
export function printFailureText(reason: string): string {
  return S.pos.ticket.printFailure[reason] ?? S.pos.ticket.printFailure.offline ?? '';
}

/** Why the order's latest ticket did not come out, from its `print_failed` trail. */
function lastFailure(order: Order): string {
  const failed = (order.events ?? []).filter((e) => e.kind === 'print_failed').at(-1);
  return typeof failed?.data?.reason === 'string' ? failed.data.reason : 'offline';
}

/** #1129: one station's entry in a send note: its own title, and "Reimprimir" when it was sent. */
export interface SendNoteItem {
  stationId: string;
  stationName: string;
  title: string;
  /** Why, when the stations do not share one reason (the shared one is in the note's tail). */
  why?: string;
  reprint: boolean;
}

/**
 * What the last send did, in words. `text` is the whole message; `items` is it per station.
 * `warn` (TM-1568): it did not print for want of a network, nothing the waiter can fix now
 * (yellow, as the "Sin internet" chip); `bad`: a fault to fix or a refusal (red).
 */
export interface SendNote {
  tone: 'ok' | 'warn' | 'bad';
  text: string;
  items?: readonly SendNoteItem[];
  /** One line above the entries: what a copy just did. */
  lead?: string;
  /** One line under the entries, for all of them. */
  tail?: string;
  /** TM-1451: the note in one sentence, the part a phone's collapsed bar still shows. */
  brief?: string;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * #1129: the red note of tickets that did not come out, one short entry per station. `sent` is a
 * ticket marked sent anyway (#1130: "Reimprimir" and tell the kitchen); otherwise its lines are
 * still to send. A reason all of them share is said once, in the tail.
 */
export function stationsNote(
  sent: boolean,
  list: readonly { stationId: string; stationName: string; reason: string }[],
  offline: 'network' | 'server' | null = null,
): SendNote {
  if (offline !== null && sent) return offlineNote(list, offline === 'network');
  const reasons = new Set(list.map((f) => f.reason));
  const shared = reasons.size === 1 ? printFailureText(list[0]?.reason ?? 'offline') : null;
  const who = joinNamesLower(list.map((f) => f.stationName));
  const tail = sent ? S.pos.ticket.unprintedTail(who) : S.pos.ticket.sendFailedTail;
  return {
    tone: 'bad',
    ...(sent ? { brief: S.pos.ticket.unprintedBrief } : {}),
    text: list
      .map((f) =>
        sent
          ? S.pos.ticket.unprinted(f.stationName, printFailureText(f.reason))
          : S.pos.ticket.sendFailed(f.stationName, printFailureText(f.reason)),
      )
      .join(' '),
    items: list.map((f) => ({
      stationId: f.stationId,
      stationName: f.stationName,
      title: sent
        ? S.pos.ticket.unprintedTitle(f.stationName)
        : S.pos.ticket.sendFailedTitle(f.stationName),
      ...(shared === null ? { why: capital(printFailureText(f.reason)) } : {}),
      reprint: sent,
    })),
    tail: shared === null ? tail : `${capital(shared)} ${tail}`,
  };
}

/**
 * TM-1563: the same note when the device has no internet. It says first that the order is kept
 * here and goes up by itself. With no network at all (`network`) a printer that does not answer
 * is out of reach for the same reason and gets no reason of its own (it is not the printer's
 * fault); with a network that only lacks the server, the printers are on the Wi-Fi, so it is the
 * printer's. Any other printer fault (no paper, no printer here) is still said, on its station or
 * once in the tail when every station shares it.
 *
 * TM-1568: with no network at all, a station whose printer is out of reach (or that has no
 * printer here) gets no "Reimprimir" beside it, a tap would fail the same way; the order's own
 * "Reimprimir comanda" stays for when it is back. With none left to reprint the note is yellow,
 * as the "Sin internet" chip; a printer it can reach and fix keeps the red and its button.
 */
function offlineNote(
  list: readonly { stationId: string; stationName: string; reason: string }[],
  network: boolean,
): SendNote {
  const cut = (f: { reason: string }) => network && f.reason === 'offline';
  const reprintable = (f: { reason: string }) => !cut(f) && !(network && f.reason === 'no_printer');
  const own = list.filter((f) => !cut(f));
  const reasons = new Set(own.map((f) => f.reason));
  // A printer fault every station shares is said once, in the tail; otherwise on its station.
  const shared =
    own.length === list.length && reasons.size === 1
      ? printFailureText(own[0]?.reason ?? 'offline')
      : null;
  const tail = S.pos.ticket.offlineTail(joinNamesLower(list.map((f) => f.stationName)));
  return {
    tone: list.some(reprintable) ? 'bad' : 'warn',
    brief: S.pos.ticket.offlineBrief,
    lead: S.pos.ticket.offlineSaved,
    text: [
      S.pos.ticket.offlineSaved,
      ...list.map((f) => S.pos.ticket.unprintedTitle(f.stationName)),
      tail,
    ].join(' '),
    items: list.map((f) => ({
      stationId: f.stationId,
      stationName: f.stationName,
      title: S.pos.ticket.unprintedTitle(f.stationName),
      ...(shared === null && !cut(f) ? { why: capital(printFailureText(f.reason)) } : {}),
      reprint: reprintable(f),
    })),
    tail: shared === null ? tail : `${capital(shared)} ${tail}`,
  };
}

/**
 * #1195: `next` under a red note already on screen: its error stays as the lead, its entries
 * stay as they are (each says its own reason) and `next`'s entries follow, with their own why.
 */
export function withPrevious(before: SendNote | null, next: SendNote): SendNote {
  // A yellow note (TM-1568, no network) stays as well: it says what did not print.
  if (before === null || before.tone === 'ok') return next;
  const lead = before.lead ?? (before.items === undefined ? before.text : undefined);
  const known = new Set((before.items ?? []).map((i) => `${i.stationId}:${i.title}`));
  const added = (next.items ?? [])
    .filter((i) => !known.has(`${i.stationId}:${i.title}`))
    .map((i) => ({ ...i, why: i.why ?? capital(printFailureText('timeout')) }));
  if (added.length === 0 && before.items !== undefined) return before;
  const tails = [...new Set([before.tail, next.tail].filter((t): t is string => t !== undefined))];
  const briefs = [
    ...new Set([before.brief, next.brief].filter((b): b is string => b !== undefined)),
  ];
  return {
    tone: 'bad',
    text: `${before.text} ${next.text}`,
    items: [...(before.items ?? []), ...added],
    ...(lead === undefined ? {} : { lead }),
    ...(tails.length === 0 ? {} : { tail: tails.join(' ') }),
    ...(briefs.length === 0 ? {} : { brief: briefs.join(' ') }),
  };
}

/**
 * #1148: the note of an Enviar whose save failed after other stations were done. The error is
 * the lead line above the stations it left sent without a ticket (or, as for any send, the ones
 * whose printer failed), so the kitchen still hears about them; with none, the error alone.
 */
export function failedSendNote(failure: unknown): SendNote {
  const message = messageOf(failure);
  // #1195: `sendOrder` only puts `timeout` tickets in `failed` (they are asked about, never shown
  // as a red entry), so only the stations sent without a ticket are told here.
  const { unprinted } = partialSend(failure);
  if (unprinted.length === 0) return { tone: 'bad', text: message };
  // TM-1568: with no internet these read as kept here, as Enviar's do.
  const note = stationsNote(true, unprinted, offlineNow());
  return { ...note, text: `${message} ${note.text}`, lead: message };
}

/** #1070: a ticket that came out at another printer than its station's. */
export interface SentReroute {
  station: string;
  printer: string;
}

/** A ticket nobody can tell came out (`timeout`): the station and the lines it was for. */
export interface UnsureTicket {
  stationId: string;
  stationName: string;
  lineIds: string[];
  /**
   * #1038: the other printer the ticket was sent to (a reroute that timed out): the question
   * names it and "Reimprimir" prints there. Left out: the station's own printer.
   */
  printer?: RerouteTarget;
}

export interface OrderActions {
  /** The last refusal, in words; null when the last change was saved. */
  error: string | null;
  clearError: () => void;
  /** Said to a screen reader after a dish was added. */
  said: string;
  add: (
    item: MenuItem,
    input?: Omit<DishInput, 'menuItemId'>,
    merge?: boolean,
    /**
     * Told the ticket row the dish landed on, once it is saved (#1173: "Otro extra"), with the
     * saved order (#1737: the notice names the check the dish went on).
     */
    onAdded?: (rowKey: string, saved: Order) => void,
  ) => void;
  /** #1737 "Pasar a Cuenta 2": a dish whole onto another check of a split by dish. */
  moveLine: (line: OrderLine, checkId: string) => void;
  /** One more or one less of a row not sent yet. */
  step: (rowKey: string, by: 1 | -1) => void;
  /** TM-2344: a count typed on the quantity pad (1 to 9999) for a row not sent yet. */
  setQty: (rowKey: string, qty: number) => void;
  /** Another quantity, options or note for a row not sent yet. */
  replace: (rowKey: string, input: Omit<DishInput, 'menuItemId'>) => void;
  remove: (rowKey: string) => void;
  /** "Deshacer" after a face tap: takes off one of the row, or the row when it is the last. */
  undoOne: (rowKey: string) => void;
  /**
   * TM-2317 "Solo 2": the row's note is made by `change` from the note and the quantity it has in
   * the saved order (not the screen's), so a second tap never works from an old copy.
   */
  changeNote: (rowKey: string, change: (note: string, qty: number) => string) => void;
  /**
   * #1241 "Repetir": copies the sent lines as new unsent lines; `onDone` hears what came back
   * and what was left out, once it is saved. #1737: `checkId`, the current check after a split
   * by dish, takes the copies.
   */
  repeat: (
    lineIds: readonly string[],
    onDone: (result: RepeatResult) => void,
    checkId?: string | null,
  ) => void;
  /** "Deshacer" after a repeat: takes off exactly those copies (the rows still not sent). */
  undoRows: (rowKeys: readonly string[]) => void;
  /**
   * "Enviar": prints one ticket per station and marks what came out as sent. The lines to send
   * are worked out from the saved order: #1714, the dishes not "En espera" (`ready`, the plain
   * Enviar), only those on hold (`waiting`, "Enviar en espera") or both (`all`, "Enviar y
   * cobrar"). `out` are the sold-out rows: they never go. `keep` (#1718): rows left out without a
   * word, another waiter's draft on a table this person does not hold.
   */
  send: (out?: ReadonlySet<string>, which?: SendWhich, keep?: ReadonlySet<string>) => void;
  /** #1714: a row not sent yet goes "En espera", or back to going with the next Enviar. */
  /** #1714: a tap on a dish's circle; `shownHeld`: the circle showed the dish "En espera". */
  hold: (rowKey: string, shownHeld: boolean) => void;
  /**
   * #1623 "Cambiar": the sold-out row not sent yet becomes `item`, keeping its count, note, seat
   * and the options that still apply (`input.options`).
   */
  swap: (rowKey: string, item: MenuItem, input?: Omit<DishInput, 'menuItemId'>) => void;
  /**
   * #1626: the unsent rows named are taken off the order (a sold-out dish before Cobrar). Runs
   * behind any change still being saved; resolves true once every row is off, false when a save
   * failed (the error is shown as for any change).
   */
  drop: (rowKeys: ReadonlySet<string>) => Promise<boolean>;
  sending: boolean;
  /**
   * #1362: a change (the first dish opens the order) is still being saved. The order is not read
   * back until it ends, so a count of guests tapped meanwhile is only held.
   */
  saving: boolean;
  /** D11: the station whose ticket is at the printer now, while an Enviar is sending. */
  printingAt: string | null;
  /** #1038: the tickets that may have come out, the first one is being asked about. */
  unsure: readonly UnsureTicket[];
  /** "Sí, salió": the first unsure ticket's lines are marked sent. */
  confirmUnsure: () => void;
  /** "Reimprimir": a copy of the first unsure ticket; its lines are marked sent when it prints. */
  reprintUnsure: () => void;
  /** Closes the question without answering: the lines stay unsent. */
  dismissUnsure: () => void;
  /** #1038: the tickets whose printer did not answer; each can be sent to another printer. */
  failures: readonly UnsureTicket[];
  /** #1038: prints a failed ticket on another printer; said in `sendNote`. */
  reroute: (ticket: UnsureTicket, to: RerouteTarget) => void;
  /** What the last send did, in words: where it went, or which printer did not answer. */
  sendNote: SendNote | null;
  /** #166: a copy of the last ticket of a station ("Reimprimir comanda"); said in `sendNote`. */
  reprintKitchen: (stationId: string, stationName: string, sentEventId?: string) => void;
  /** #1036: a copy of the last cancellation ticket of a station; said in `sendNote`. */
  reprintVoid: (stationId: string, stationName: string) => void;
  /** #174: prints the bill ("Cuenta"); its result is said in `sendNote`. The order stays open. */
  printBill: (check?: { id: string; seq: number }) => void;
  /** #168: voids a sent line with a manager's PIN proof; rejects with a `PosError`. */
  voidSent: (line: OrderLine, input: VoidDishInput) => Promise<void>;
  /**
   * #1597: sends a sent dish to the kitchen again, no PIN; rejects with a `PosError`. Answers the
   * words of a ticket that did not come out (also put in `sendNote`), or null (#2095: a closed
   * bill, which shows no `sendNote`, says them itself).
   */
  remakeSent: (line: OrderLine, input: RemakeDishInput) => Promise<string | null>;
  /**
   * #1831: "Cambiar extras" on a sent dish: the bill takes the new extras and the kitchen gets the
   * change. Rejects with a `PosError` (`authorization_needed`, `approver_not_allowed`: a lower
   * price needs a manager's PIN).
   */
  changeExtrasSent: (line: OrderLine, input: ChangeExtrasCommand) => Promise<void>;
  /** #169: a discount or courtesy on a dish; rejects with a `PosError`. The PIN is spent by then. */
  discountLine: (line: OrderLine, input: DiscountCommandInput) => Promise<void>;
  /**
   * TM-2277: one discount on several dishes, one PIN. Dishes that could not take it are said on
   * the ticket; rejects with a `PosError` when none could.
   */
  discountLines: (lines: readonly OrderLine[], input: DiscountCommandInput) => Promise<void>;
  /** #169: a discount on the whole order. */
  discountOrder: (input: DiscountCommandInput) => Promise<void>;
  /** #169: takes a dish's discount off (`line`), or the order's (`null`); a refusal is `error`. */
  removeDiscount: (line: OrderLine | null) => Promise<void>;
}

/**
 * Every change of the order, one at a time and in the order tapped: a second tap made while
 * the first is still being saved (the first dish opens the order) waits for it, so the order
 * is opened once and a "+" tapped twice adds two. Each change is saved on the device; there
 * is nothing to wait for on the screen.
 *
 * `order` is what the screen reads now; between changes it is where the next one starts.
 */
export function useOrderActions(
  target: OrderTarget,
  order: Order | null,
  onOrderId: (orderId: string) => void,
  /** The ids of the dishes sold by weight: their lines have kilos, not a count. */
  weightItems?: ReadonlySet<string>,
  /** Called with the stations when an "Enviar" went out whole (#1038). */
  onSent?: (stationNames: string[], rerouted: SentReroute[], scheduled?: string) => void,
): OrderActions {
  const commands = useOrderCommands();
  const stations = useStations();
  // #1725: read when a send runs (behind any save), for the combo parts still owed.
  const stationsRef = useRef(stations);
  stationsRef.current = stations;
  const weightRef = useRef(weightItems);
  weightRef.current = weightItems;
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const tail = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef(0);
  const [savingCount, setSavingCount] = useState(0);
  const known = useRef<{ id: string | null; order: Order | null }>({
    id: target.orderId,
    order,
  });
  // The saved order of a change that just finished is newer than what the screen has read. When
  // the screen moves to another order (a join made the dishes go to the bill that stays, #1259),
  // the next tap and "Enviar" go to that one, not to the order that was cancelled.
  const latest = useRef(order);
  latest.current = order;
  useEffect(() => {
    if (waiting.current === 0 && order !== null) known.current = { id: order.id, order };
  }, [order]);

  const queue = useCallback(
    (
      change: (cmd: NonNullable<typeof commands>, now: Order | null) => Promise<Order> | null,
      /**
       * A manager's proof keys (#750; TM-2117 a discount given again): zeroed when the change is
       * done, run or not.
       */
      ...keys: (PinKeys | undefined)[]
    ) => {
      waiting.current += 1;
      setSavingCount((n) => n + 1);
      tail.current = tail.current.then(async () => {
        try {
          const done = commands === null ? null : change(commands, known.current.order);
          if (done === null) return;
          const saved = await done;
          known.current = { id: saved.id, order: saved };
          onOrderId(saved.id);
          setError(null);
        } catch (failure) {
          setError(messageOf(failure));
        } finally {
          for (const key of keys) key?.proofKey.fill(0);
          waiting.current -= 1;
          setSavingCount((n) => n - 1);
          // A change that failed on a bill that was joined meanwhile (#1259) leaves the screen's
          // order as it was: the effect above skipped it while this change waited. Go to the order
          // the screen shows now, so the next tap and "Enviar" do not fail on the cancelled one.
          const shown = latest.current;
          if (waiting.current === 0 && shown !== null && shown.id !== known.current.id) {
            known.current = { id: shown.id, order: shown };
          }
        }
      });
    },
    [commands, onOrderId],
  );

  const rowOf = (now: Order | null, rowKey: string) =>
    now === null
      ? undefined
      : unsentRows(ticketRows(now, weightRef.current)).find((row) => row.key === rowKey);

  const add = useCallback<OrderActions['add']>(
    (item, input = {}, merge = false, onAdded) => {
      queue(async (cmd, now) => {
        const saved = await cmd.addDish(
          {
            // #1922: a dish tapped right after the trash freed the table (before the screen shows
            // it free) opens a new bill on the table, as a tap on the free table would.
            orderId: now !== null && standsReleased(now) ? null : known.current.id,
            tableId: target.tableId,
            ...(target.channel === undefined ? {} : { channel: target.channel }),
            ...(target.guests === undefined ? {} : { guests: target.guests }),
            ...(target.name === undefined ? {} : { name: target.name }),
            ...(target.addOnOf == null ? {} : { addOnOf: target.addOnOf }),
            ...(target.note === undefined ? {} : { note: target.note }),
          },
          { ...input, menuItemId: item.id },
          { merge },
        );
        const row = addedRow(ticketRows(saved, weightRef.current), item.id);
        if (row !== undefined) onAdded?.(row.key, saved);
        const qty = row === undefined ? 1 : (wholeQty(row.line.qty) ?? 1);
        // #1737: after a split by dish, the check it went on ("en la Cuenta 2").
        const where = row === undefined ? null : addedWhere(saved, row.line.check_id);
        // #1930: a dish not on the menu is announced by the name the waiter typed.
        const said = row?.line.name ?? item.name;
        setSaid(
          row?.weight === true
            ? S.pos.ticket.addedKilos(kilosText(row.line.qty), said)
            : where === null
              ? S.pos.ticket.added(qty, said)
              : S.pos.ticket.addedIn(qty, said, where),
        );
        return saved;
      }, input.priceApproval?.keys);
    },
    [
      queue,
      target.tableId,
      target.channel,
      target.guests,
      target.name,
      target.addOnOf,
      target.note,
    ],
  );

  const step = useCallback<OrderActions['step']>(
    (rowKey, by) => {
      queue((cmd, now) => {
        const row = rowOf(now, rowKey);
        // A weight, or a price a manager allowed, has no "one more": its sheet changes it.
        const count = row === undefined || !steppable(row) ? null : wholeQty(row.line.qty);
        if (row === undefined || count === null || now === null || count + by < 1) return null;
        return cmd.replaceDish(now.id, row.line.id, inputOf(row.line, count + by));
      });
    },
    [queue],
  );

  const setQty = useCallback<OrderActions['setQty']>(
    (rowKey, qty) => {
      queue((cmd, now) => {
        const row = rowOf(now, rowKey);
        // Same rule as the stepper: a weight, or a price a manager allowed, has its sheet.
        const count = row === undefined || !steppable(row) ? null : wholeQty(row.line.qty);
        if (row === undefined || count === null || now === null) return null;
        if (!Number.isSafeInteger(qty) || qty < 1 || qty > MONEY_LIMITS.maxCount) return null;
        return cmd.replaceDish(now.id, row.line.id, inputOf(row.line, qty));
      });
    },
    [queue],
  );

  const replace = useCallback<OrderActions['replace']>(
    (rowKey, input) => {
      queue(
        (cmd, now) => {
          const row = rowOf(now, rowKey);
          if (row === undefined || now === null) return null;
          return cmd.replaceDish(now.id, row.line.id, {
            ...input,
            menuItemId: row.line.menu_item_id,
          });
        },
        input.priceApproval?.keys,
        input.discountApproval?.keys,
      );
    },
    [queue],
  );

  const swap = useCallback<OrderActions['swap']>(
    (rowKey, item, input = {}) => {
      queue((cmd, now) => {
        const row = rowOf(now, rowKey);
        const count = row === undefined || !steppable(row) ? null : wholeQty(row.line.qty);
        if (row === undefined || count === null || now === null) return null;
        // The count, note, allergy and seat stay with the line; the options are the caller's.
        return cmd.replaceDish(now.id, row.line.id, {
          ...input,
          menuItemId: item.id,
          qty: count,
          note: row.line.note ?? null,
          allergy: row.line.allergy ?? null,
          seat: row.line.seat ?? null,
        });
      }, input.priceApproval?.keys);
    },
    [queue],
  );

  const changeNote = useCallback<OrderActions['changeNote']>(
    (rowKey, change) => {
      queue((cmd, now) => {
        const row = rowOf(now, rowKey);
        const count = row === undefined ? null : wholeQty(row.line.qty);
        if (row === undefined || count === null || now === null) return null;
        const note = change(row.line.note ?? '', count);
        return cmd.replaceDish(now.id, row.line.id, {
          ...inputOf(row.line, count),
          note: note === '' ? null : note,
        });
      });
    },
    [queue],
  );

  // #1174 "Deshacer": decided on the saved order inside the queue, so a second tap still being
  // saved is counted: one less of a merged line, the line itself when it is the last one.
  const undoOne = useCallback<OrderActions['undoOne']>(
    (rowKey) => {
      queue(async (cmd, now) => {
        if (now === null) return Promise.reject(new Error('no order'));
        const row = rowOf(now, rowKey);
        if (row === undefined) return now;
        const count = steppable(row) ? wholeQty(row.line.qty) : null;
        if (count !== null && count > 1) {
          return cmd.replaceDish(now.id, row.line.id, inputOf(row.line, count - 1));
        }
        // #1922: taking back the table's only dish leaves it free, as it was before the tap.
        return cmd.removeDish(now.id, row.line.id, { free: true });
      });
    },
    [queue],
  );

  const lastRepeat = useRef(Number.NEGATIVE_INFINITY);
  const repeat = useCallback<OrderActions['repeat']>(
    (lineIds, onDone, checkId) => {
      // A double tap is one tap: a second "Repetir" a moment after the first is ignored (a
      // deliberate one a second later is another round).
      const at = Date.now();
      if (at - lastRepeat.current < REPEAT_DEBOUNCE_MS) return;
      lastRepeat.current = at;
      queue(async (cmd, now) => {
        if (now === null) return Promise.reject(new Error('no order'));
        const result = await cmd.repeatRound(now.id, lineIds, checkId);
        onDone(result);
        return result.order;
      });
    },
    [queue],
  );

  const undoRows = useCallback<OrderActions['undoRows']>(
    (rowKeys) => {
      queue(async (cmd, now) => {
        if (now === null) return Promise.reject(new Error('no order'));
        let order = now;
        for (const key of rowKeys) {
          // A copy sent in the meantime, or already taken off, stays as it is.
          const row = rowOf(order, key);
          // A copy the waiter changed since (a "+", an extra) is theirs now: it stays.
          if (row?.line.id === key) {
            order = await cmd.removeDish(order.id, key);
          }
        }
        return order;
      });
    },
    [queue],
  );

  // #1714: the hold is saved with the order at once, behind any change still being saved, so it
  // is there when the table is opened again, on any tablet. A tap on the circle asks for the
  // opposite of what it showed; a tap while an earlier tap on the same dish is still being saved
  // flips the dish as saved by then, so two quick taps hold it and let it go. (A flip of the saved
  // value alone would let go a dish another tablet held a moment before this screen caught up.)
  const holdsQueued = useRef(new Map<string, number>());
  const hold = useCallback<OrderActions['hold']>(
    (rowKey, shownHeld) => {
      const queued = holdsQueued.current;
      const first = (queued.get(rowKey) ?? 0) === 0;
      queued.set(rowKey, (queued.get(rowKey) ?? 0) + 1);
      queue(async (cmd, now) => {
        try {
          const row = rowOf(now, rowKey);
          if (now === null) return await Promise.reject(new Error('no order'));
          if (row === undefined) return now;
          const held = first ? !shownHeld : row.line.held !== true;
          return await cmd.holdDishes(now.id, [row.line.id], held);
        } finally {
          const left = (queued.get(rowKey) ?? 1) - 1;
          if (left > 0) queued.set(rowKey, left);
          else queued.delete(rowKey);
        }
      });
    },
    [queue],
  );

  const remove = useCallback<OrderActions['remove']>(
    (rowKey) => {
      queue(async (cmd, now) => {
        const row = rowOf(now, rowKey);
        if (now === null) return Promise.reject(new Error('no order'));
        // A second tap on the same trash button: it is already off.
        if (row === undefined) return now;
        // One step: every version of a changed dish goes off the order together. #1922: the
        // last dish of a bill nothing came of frees the table in the same save.
        return cmd.removeDish(now.id, row.line.id, { free: true });
      });
    },
    [queue],
  );

  // #1626: the unsent rows named go off the order (a sold-out dish before Cobrar), behind any
  // change still being saved and before any send queued after it. True once all are off.
  const drop = useCallback<OrderActions['drop']>(
    (rowKeys) =>
      new Promise<boolean>((resolve) => {
        if (commands === null) {
          resolve(false);
          return;
        }
        queue(async (cmd, now) => {
          if (now === null) {
            resolve(false);
            return Promise.reject(new Error('no order'));
          }
          try {
            let order = now;
            for (const key of rowKeys) {
              // A row already off (or sent meanwhile) is left as it is.
              const row = rowOf(order, key);
              if (row !== undefined) order = await cmd.removeDish(order.id, row.line.id);
            }
            resolve(true);
            return order;
          } catch (failure) {
            resolve(false);
            throw failure;
          }
        });
      }),
    [commands, queue],
  );

  const [sending, setSending] = useState(false);
  const [printingAt, setPrintingAt] = useState<string | null>(null);
  const [sendNote, setSendNote] = useState<OrderActions['sendNote']>(null);

  // #1038: tickets that may or may not have come out (a `timeout`), asked about one at a time.
  const [unsure, setUnsureState] = useState<UnsureTicket[]>([]);
  const unsureRef = useRef<UnsureTicket[]>([]);
  const setUnsure = useCallback((list: UnsureTicket[]) => {
    unsureRef.current = list;
    setUnsureState(list);
  }, []);
  // #1038: tickets that definitely did not come out, offered another printer.
  const [failures, setFailuresState] = useState<UnsureTicket[]>([]);
  const failuresRef = useRef<UnsureTicket[]>([]);
  const setFailures = useCallback((list: UnsureTicket[]) => {
    failuresRef.current = list;
    setFailuresState(list);
  }, []);
  // Only a failed ticket whose dishes are all still on the screen and still owed their ticket can
  // be rerouted (#1130: they are marked sent, but no ticket came out for them): a dish edited or
  // voided since then is a different line, and the offer would print the old one.
  const offered = useMemo(
    () =>
      // #1302: a dish part-voided since is offered as the line that holds the rest.
      failures
        .map((ticket) =>
          order === null ? ticket : { ...ticket, lineIds: [...liveLineIds(order, ticket.lineIds)] },
        )
        .filter((ticket) => {
          const owed =
            order === null ? new Set<string>() : unprintedKitchenLines(order, ticket.stationId);
          return ticket.lineIds.every((lineId) =>
            (order?.lines ?? []).some(
              (line) =>
                line.id === lineId &&
                (line.sent_at == null || owed.has(lineId)) &&
                line.void == null &&
                line.superseded_by == null,
            ),
          );
        }),
    [failures, order],
  );
  const sentRef = useRef<string[]>([]);
  // #1070: tickets that came out at another printer, so the toast can say where to pick them up.
  const reroutedRef = useRef<SentReroute[]>([]);
  const failedRef = useRef(false);
  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;

  const send = useCallback<OrderActions['send']>(
    (out, which = 'ready', keep) => {
      if (commands === null || known.current.id === null) return;
      const tapped = known.current.id;
      setSending(true);
      setSendNote(null);
      setFailures([]);
      // Behind any change still being saved: what was just tapped goes in this send.
      tail.current = tail.current.then(async () => {
        try {
          // A join made while it waited (#1259) moved the dishes to the bill that stays, with new
          // line ids: the holds no longer match and that bill may have the other tablet's dishes.
          // Nothing goes to the kitchen; the waiter looks at the bill that stays and sends again.
          const orderId = known.current.id;
          if (orderId === null) return;
          if (orderId !== tapped) {
            setSendNote({ tone: 'bad', text: S.pos.ticket.joinedBeforeSend });
            return;
          }
          // The lines to send are worked out from the order as saved by now: a dish tapped just
          // before "Enviar" is in it, and so is a hold tapped just before (#1714: the holds are
          // the order's own, `held`, never this screen's).
          const saved = known.current.order;
          const allUnsent = saved === null ? [] : unsentRows(ticketRows(saved, weightRef.current));
          // #1718: another waiter's draft is left out as if it were not there.
          // TODO: #1722 work out `keep` from the saved order at send time, and leave the table
          // when everything left is kept back.
          const unsentNow = allUnsent.filter((row) => keep?.has(row.key) !== true);
          if (allUnsent.length > 0 && unsentNow.length === 0) return;
          // #1714: "Enviar en espera" tapped just after a held dish was let go (the screen had not
          // caught up) sends the dish let go, never the ones still held: a dish to go wins.
          const anyReady = unsentNow.some(
            (row) => row.line.held !== true && out?.has(row.key) !== true,
          );
          const pick: SendWhich = which === 'waiting' && anyReady ? 'ready' : which;
          const inSend = unsentNow.filter(
            (row) => pick === 'all' || (pick === 'waiting') === (row.line.held === true),
          );
          // #1623: a dish that ran out never goes, with or without a hold.
          const outNow = inSend.filter((row) => out?.has(row.key) === true);
          const going = inSend.filter((row) => out?.has(row.key) !== true);
          // #1725: a sent combo whose part a station still owes (its ticket timed out) goes with
          // any Enviar, even when no unsent dish does; `sendOrder` sends only the parts not sent.
          const owed = owedPartsOf(saved, stationsRef.current).map((each) => each.line.id);
          if (unsentNow.length > 0 && going.length === 0 && owed.length === 0) {
            if (outNow.length > 0) {
              setSendNote({
                tone: 'bad',
                text: S.pos.ticket.soldOutNotSent(pieces(outNow)),
              });
            } else if (pick === 'ready') {
              // #1714: the last dish to go was just put "En espera": the held ones never go with
              // a plain Enviar; the button now says "Enviar en espera".
              setSendNote({ tone: 'warn', text: S.pos.ticket.allWaiting });
            }
            return;
          }
          // With nothing left out, the store takes every unsent dish of `which` (and saves a
          // ticket on paper whose save failed, #1148, even with nothing to send).
          const only =
            going.length === allUnsent.length
              ? undefined
              : [...going.map((row) => row.line.id), ...owed];
          // TM-2116: a station that reads on its Cocina screen, with a screen there, is reached.
          const online = screenOnline();
          const result = reachedOnScreen(
            await commands.sendOrder(orderId, only, setPrintingAt, pick),
            (id) =>
              screenReaches(
                stationsRef.current.find((s) => s.id === id),
                online,
              ),
          );
          sentRef.current = result.sent.map((s) => s.stationName);
          reroutedRef.current = [];
          const maybe = result.failed.filter((f) => f.reason === 'timeout');
          if (maybe.length > 0) setUnsure(maybe);
          const failed = result.failed.filter((f) => f.reason !== 'timeout');
          // A printer that did not answer keeps the order on screen, whatever else is asked.
          // #1130: lines whose printer failed are sent anyway; the order stays on screen with a
          // banner so the waiter can tell the kitchen. A tablet with no printer has no other to try.
          failedRef.current = failed.length > 0 || result.unprinted.length > 0;
          setFailures(result.unprinted.filter((f) => f.reason !== 'no_printer'));
          if (result.unprinted.length > 0) {
            // TM-1563: with no internet, the note says the order is kept here, not "no printer".
            setSendNote(stationsNote(true, result.unprinted, offlineNow()));
          } else if (failed.length > 0) {
            // One entry per station: each printer has its own reason (#1129).
            setSendNote(stationsNote(false, failed));
          } else if (maybe.length === 0 && result.sent.length > 0) {
            // #1649: a take-out for later says it is scheduled, not that it went to Cocina.
            const text =
              result.held?.text ??
              S.pos.ticket.sentTo(result.sent.map((s) => s.stationName).join(', '));
            if (outNow.length > 0) {
              // #1623: the dish that ran out is still on the ticket: the waiter stays to swap it.
              setSendNote({
                tone: 'bad',
                text: `${text} ${S.pos.ticket.soldOutNotSent(pieces(outNow))}`,
              });
              return;
            }
            // #1714: "Enviar en espera" that sent a dish let go (or just added) instead: the held
            // dishes are still to send, so the waiter stays on the table and is told.
            const stillHeld = unsentNow.filter((row) => row.line.held === true);
            if (which === 'waiting' && pick === 'ready' && stillHeld.length > 0) {
              setSendNote({
                tone: 'warn',
                text: `${text} ${S.pos.ticket.stillWaiting(pieces(stillHeld))}`,
              });
              return;
            }
            // The note is a live region: it is what a screen reader hears.
            setSendNote({ tone: 'ok', text });
            // Everything went: the waiter is done with this table (design 5.3).
            onSentRef.current?.(
              result.sent.map((s) => s.stationName),
              [],
              result.held?.text,
            );
          }
        } catch (failure) {
          // #1148: a save that failed after other stations were saved as sent without a ticket:
          // the error is told with those stations, so the kitchen still hears about them, and the
          // tickets that may have come out are asked about, as after any send.
          const partial = partialSend(failure);
          sentRef.current = partial.sent;
          reroutedRef.current = [];
          const maybe = partial.failed.filter((f) => f.reason === 'timeout');
          if (maybe.length > 0) setUnsure(maybe);
          // Something was not saved: answering the questions never sends the waiter to Mesas.
          failedRef.current = true;
          setFailures(partial.unprinted.filter((f) => f.reason !== 'no_printer'));
          setSendNote(failedSendNote(failure));
        } finally {
          setPrintingAt(null);
          setSending(false);
        }
      });
    },
    [commands, setFailures, setUnsure],
  );

  /** Takes the first ticket off the questions; the last answer sends the waiter back to Mesas. */
  const answered = useCallback(
    (stationName: string, printer?: RerouteTarget) => {
      const left = unsureRef.current.slice(1);
      unsureRef.current = left;
      setUnsure(left);
      // Every station answered so far is named in the toast.
      sentRef.current = [...sentRef.current, stationName];
      if (printer !== undefined) {
        reroutedRef.current = [
          ...reroutedRef.current,
          { station: stationName, printer: printer.name },
        ];
      }
      // Back to Mesas only when nothing is left unsent by a printer that did not answer.
      if (left.length === 0 && !failedRef.current) {
        onSentRef.current?.(sentRef.current, reroutedRef.current);
      }
    },
    [setUnsure],
  );

  const confirmUnsure = useCallback<OrderActions['confirmUnsure']>(() => {
    const ticket = unsure[0];
    if (commands === null || known.current.id === null || ticket === undefined) return;
    const orderId = known.current.id;
    setSending(true);
    tail.current = tail.current.then(async () => {
      try {
        await commands.confirmSent(orderId, ticket.stationId, ticket.lineIds, ticket.printer);
        answered(ticket.stationName, ticket.printer);
      } catch (failure) {
        setSendNote({ tone: 'bad', text: messageOf(failure) });
      } finally {
        setSending(false);
      }
    });
  }, [commands, unsure, answered]);

  const reprintUnsure = useCallback<OrderActions['reprintUnsure']>(() => {
    const ticket = unsure[0];
    if (commands === null || known.current.id === null || ticket === undefined) return;
    const orderId = known.current.id;
    setSending(true);
    tail.current = tail.current.then(async () => {
      try {
        const outcome = await commands.reprintUnsure(
          orderId,
          ticket.stationId,
          ticket.lineIds,
          ticket.printer,
        );
        if (outcome.ok) {
          answered(ticket.stationName, ticket.printer);
        } else if (outcome.reason === 'timeout') {
          // Asked again: the copy may have come out too.
        } else {
          // A plain failure: the lines are unsent and the red note says why; the other
          // stations that may have printed are still asked about. No other printer is offered:
          // the first ticket may be on paper already, and a second one would be a double.
          failedRef.current = true;
          setUnsure(unsureRef.current.slice(1));
          // A ticket sent to another printer is already marked sent (#1130): say so.
          setSendNote(
            stationsNote(
              ticket.printer !== undefined,
              [
                {
                  stationId: ticket.stationId,
                  stationName: ticket.stationName,
                  reason: outcome.reason,
                },
              ],
              offlineNow(),
            ),
          );
        }
      } catch (failure) {
        setSendNote({ tone: 'bad', text: messageOf(failure) });
      } finally {
        setSending(false);
      }
    });
  }, [commands, unsure, answered, setUnsure]);

  const dismissUnsure = useCallback(() => {
    // Left unanswered: the lines stay unsent and the red note says so, as for any failure.
    const left = unsureRef.current;
    // Not offered another printer: that ticket may be on paper already, and a second one at
    // another printer would be a double.
    setUnsure([]);
    // One entry per station (#1129); the ones sent to another printer are marked sent, the rest not.
    const note = (sent: boolean) =>
      stationsNote(
        sent,
        left
          .filter((t) => (t.printer !== undefined) === sent)
          .map((t) => ({ stationId: t.stationId, stationName: t.stationName, reason: 'timeout' })),
      );
    const unsent = note(false);
    const sentNote = note(true);
    if (left.length === 0) return;
    // #1195: what the failed save already said (its error and the stations left without a
    // ticket) stays; the tickets nobody could tell about are added to it.
    const put = (next: SendNote) => {
      setSendNote((before) => withPrevious(before, next));
    };
    if (sentNote.items?.length === 0) put(unsent);
    else if (unsent.items?.length === 0) put(sentNote);
    else {
      put({
        tone: 'bad',
        text: `${unsent.text} ${sentNote.text}`,
        items: [...(unsent.items ?? []), ...(sentNote.items ?? [])].map((i) => ({
          ...i,
          why: capital(printFailureText('timeout')),
        })),
        tail: `${S.pos.ticket.sendFailedTail} ${S.pos.ticket.unprintedTail(joinNamesLower((sentNote.items ?? []).map((i) => i.stationName)))}`,
        ...(sentNote.brief === undefined ? {} : { brief: sentNote.brief }),
      });
    }
  }, [setUnsure]);

  const reroute = useCallback<OrderActions['reroute']>(
    (ticket, to) => {
      if (commands === null || known.current.id === null) return;
      const orderId = known.current.id;
      setSending(true);
      tail.current = tail.current.then(async () => {
        try {
          const outcome = await commands.rerouteKitchen(
            orderId,
            ticket.stationId,
            ticket.lineIds,
            to,
          );
          if (outcome.ok) {
            const left = failuresRef.current.filter((f) => f.stationId !== ticket.stationId);
            setFailures(left);
            sentRef.current = [...sentRef.current, ticket.stationName];
            reroutedRef.current = [
              ...reroutedRef.current,
              { station: ticket.stationName, printer: to.name },
            ];
            failedRef.current = left.length > 0;
            setSendNote({
              tone: 'ok',
              text: S.pos.ticket.rerouted(ticket.stationName, to.name),
            });
            // Nothing is left unsent by a printer that did not answer: the table is done.
            if (left.length === 0 && unsureRef.current.length === 0) {
              onSentRef.current?.(sentRef.current, reroutedRef.current);
            }
          } else if (outcome.reason === 'timeout') {
            // The ticket may be on paper at that printer: ask about that printer, and offer no
            // second reroute (it would be a double). "Sí, salió" marks the lines sent;
            // "Reimprimir" prints the copy at that printer.
            const left = failuresRef.current.filter((f) => f.stationId !== ticket.stationId);
            setFailures(left);
            failedRef.current = left.length > 0;
            setSendNote(null);
            setUnsure([...unsureRef.current, { ...ticket, printer: to }]);
          } else {
            setSendNote(
              stationsNote(
                true,
                [
                  {
                    stationId: ticket.stationId,
                    stationName: ticket.stationName,
                    reason: outcome.reason,
                  },
                ],
                offlineNow(),
              ),
            );
          }
        } catch (failure) {
          setSendNote({ tone: 'bad', text: messageOf(failure) });
        } finally {
          setSending(false);
        }
      });
    },
    [commands, setFailures, setUnsure],
  );

  const reprintKitchen = useCallback<OrderActions['reprintKitchen']>(
    (stationId, stationName, sentEventId) => {
      if (commands === null || known.current.id === null) return;
      const orderId = known.current.id;
      setSending(true);
      // #1129: the entries of the other stations stay up while this copy prints.
      setSendNote((prev) => (prev?.items === undefined ? null : prev));
      tail.current = tail.current.then(async () => {
        try {
          const outcome = await commands.reprintKitchen(orderId, stationId, sentEventId);
          // TM-1568: with no network the printer is out of reach: said so, not "Revisa la impresora".
          const cutOff = !outcome.ok && printerCutOff(outcome.reason);
          setSendNote((prev) => {
            // TM-2272: a copy of an older round never answers for the station's unprinted send.
            const rest = (prev?.items ?? []).filter(
              (i) => sentEventId !== undefined || i.stationId !== stationId,
            );
            const said = outcome.ok
              ? S.pos.ticket.reprinted(stationName)
              : cutOff
                ? S.pos.ticket.reprintOffline(stationName)
                : S.pos.ticket.reprintFailed(stationName, printFailureText(outcome.reason));
            if (prev?.items === undefined || (outcome.ok && rest.length === 0)) {
              if (outcome.ok) return { tone: 'ok', text: said };
              return { tone: cutOff ? 'warn' : 'bad', text: said };
            }
            // Other stations are still unprinted: keep their entries, and what this copy did.
            // TM-1568: a printer fault of its own under the yellow offline note turns it red.
            const tone = outcome.ok || cutOff ? prev.tone : 'bad';
            return { ...prev, tone, items: outcome.ok ? rest : prev.items, lead: said };
          });
        } catch (failure) {
          setSendNote({ tone: 'bad', text: messageOf(failure) });
        } finally {
          setSending(false);
        }
      });
    },
    [commands],
  );

  const reprintVoid = useCallback<OrderActions['reprintVoid']>(
    (stationId, stationName) => {
      if (commands === null || known.current.id === null) return;
      const orderId = known.current.id;
      setSending(true);
      setSendNote(null);
      tail.current = tail.current.then(async () => {
        try {
          const outcome = await commands.reprintVoid(orderId, stationId);
          setSendNote(
            outcome.ok
              ? { tone: 'ok', text: S.pos.ticket.reprintedVoid(stationName) }
              : printerCutOff(outcome.reason)
                ? { tone: 'warn', text: S.pos.ticket.voidOffline(stationName) }
                : {
                    tone: 'bad',
                    text: S.pos.ticket.voidTicketFailed(
                      stationName,
                      printFailureText(outcome.reason),
                    ),
                  },
          );
        } catch (failure) {
          setSendNote({ tone: 'bad', text: messageOf(failure) });
        } finally {
          setSending(false);
        }
      });
    },
    [commands],
  );

  const printBill = useCallback<OrderActions['printBill']>(
    (check) => {
      if (commands === null || known.current.id === null) return;
      const orderId = known.current.id;
      setSending(true);
      setSendNote(null);
      tail.current = tail.current.then(async () => {
        try {
          const outcome = await commands.printBill(orderId, check?.id);
          // #1131: the bill is on the screen anyway; with no paper it still counts as asked.
          // Not on a `timeout`: the bill may have come out, and one more event would make the
          // retry look like a new bill to a driver that skips ids it already printed.
          if (!outcome.ok && outcome.reason !== 'timeout') {
            await commands.billShown(orderId, check?.id).catch(() => undefined);
          }
          setSendNote(
            outcome.ok
              ? {
                  tone: 'ok',
                  text:
                    check === undefined
                      ? S.pos.ticket.billPrinted
                      : seatPrinted(known.current.order, check),
                }
              : printerCutOff(outcome.reason)
                ? { tone: 'warn', text: S.pos.ticket.billOffline }
                : {
                    tone: 'bad',
                    text: S.pos.ticket.billNotPrinted(printFailureText(outcome.reason)),
                  },
          );
        } catch (failure) {
          setSendNote({ tone: 'bad', text: messageOf(failure) });
        } finally {
          setSending(false);
        }
      });
    },
    [commands],
  );

  const voidSent = useCallback<OrderActions['voidSent']>(
    (line, input) => {
      const orderId = known.current.id;
      if (commands === null || orderId === null) {
        input.authorizer?.keys.proofKey.fill(0);
        return Promise.reject(new PosError('not_found', 'no order to void on'));
      }
      // Behind any change still being saved, like every other change.
      // TM-2330: "Y marcar agotado" on: the same PIN also marks the dish agotado.
      const run = tail.current.then((): Promise<{ order: Order; marked: boolean | null }> =>
        input.markSoldOut === true
          ? commands.voidDishSoldOut(orderId, line.id, input)
          : commands.voidDish(orderId, line.id, input).then((order) => ({ order, marked: null })),
      );
      tail.current = run.catch(() => undefined);
      return run.then(({ order: saved, marked }) => {
        known.current = { id: saved.id, order: saved };
        setSaid(voidedSaid(line.name, input.qty, marked));
        // The void stands; a cancellation ticket that did not come out is said where sends are.
        const failed = failedVoidStations(saved, [line.id])
          .map((stationId) => stations.find((s) => s.id === stationId)?.name)
          .filter((name): name is string => name !== undefined);
        const [first] = failed;
        if (first !== undefined) {
          setSendNote({
            tone: 'bad',
            text: S.pos.ticket.voidTicketFailed(first, printFailureText(lastFailure(saved))),
          });
        }
      });
    },
    [commands, stations],
  );

  const moveLine = useCallback<OrderActions['moveLine']>(
    (line, checkId) => {
      queue((cmd, now) =>
        now === null
          ? null
          : cmd.moveLine(now.id, line.id, checkId).then((saved) => {
              const name = checkShortName(saved, checkId);
              if (name !== null) setSaid(S.pos.split.moved(line.name, name));
              return saved;
            }),
      );
    },
    [queue],
  );

  const remakeSent = useCallback<OrderActions['remakeSent']>(
    (line, input) => {
      const orderId = known.current.id;
      if (commands === null || orderId === null) {
        return Promise.reject(new PosError('not_found', 'no order to remake on'));
      }
      const run = tail.current.then(() => commands.remakeDish(orderId, line.id, input));
      tail.current = run.catch(() => undefined);
      return run.then(({ order: saved, outcome }) => {
        known.current = { id: saved.id, order: saved };
        setSaid(remakeToast(line, input, stationsRef.current));
        // The remake stands; a ticket that did not come out is said where sends are.
        if (outcome !== null && !outcome.ok && outcome.reason !== 'no_printer') {
          const text = S.pos.remake.printFailed(printFailureText(outcome.reason));
          setSendNote({ tone: 'bad', text });
          return text;
        }
        return null;
      });
    },
    [commands],
  );

  // One change of an order that exists, behind any change still being saved (#169).
  const onKnownOrder = useCallback(
    (
      run: (cmd: NonNullable<typeof commands>, orderId: string) => Promise<Order>,
      said: string,
      keys?: PinKeys,
    ) => {
      const orderId = known.current.id;
      if (commands === null || orderId === null) {
        keys?.proofKey.fill(0);
        return Promise.reject(new PosError('not_found', 'no order'));
      }
      const done = tail.current.then(() => run(commands, orderId));
      tail.current = done.catch(() => undefined);
      return done.then((saved) => {
        known.current = { id: saved.id, order: saved };
        // TM-2117: a refusal's banner goes once a change went through ("Descuento quitado.").
        setError(null);
        setSaid(said);
      });
    },
    [commands],
  );

  const changeExtrasSent = useCallback<OrderActions['changeExtrasSent']>(
    (line, input) => {
      const orderId = known.current.id;
      if (commands === null || orderId === null) {
        return Promise.reject(new PosError('not_found', 'no order to change'));
      }
      const run = tail.current.then(() => commands.changeExtras(orderId, line.id, input));
      tail.current = run.catch(() => undefined);
      return run.then(({ order: saved, outcome }) => {
        known.current = { id: saved.id, order: saved };
        setSaid(S.pos.changeExtras.sentToast);
        // The change stands; a ticket that did not come out is said where sends are.
        if (outcome !== null && !outcome.ok && outcome.reason !== 'no_printer') {
          setSendNote({
            tone: 'bad',
            text: S.pos.changeExtras.printFailed(printFailureText(outcome.reason)),
          });
        }
      });
    },
    [commands],
  );

  const discountLine = useCallback<OrderActions['discountLine']>(
    (line, input) =>
      onKnownOrder(
        (cmd, orderId) => cmd.discountLine(orderId, line.id, input),
        S.pos.discount.appliedToast(S.pos.discount.buttonLine(line.name)),
        input.authorizer?.keys,
      ),
    [onKnownOrder],
  );
  const discountLines = useCallback<OrderActions['discountLines']>(
    (lines, input) => {
      const D = S.pos.discount;
      let skipped: readonly { lineId: string; code: string }[] = [];
      return onKnownOrder(
        async (cmd, orderId) => {
          const done = await cmd.discountLines(
            orderId,
            lines.map((l) => l.id),
            input,
          );
          skipped = done.skipped;
          return done.order;
        },
        D.appliedToast(D.linesToast(lines.length)),
        input.authorizer?.keys,
      ).then(() => {
        if (skipped.length === 0) return;
        // "No se aplicó a: Taco al pastor (ya es cortesía)."
        const names = skipped.map((s) =>
          D.skippedWhy(
            lines.find((l) => l.id === s.lineId)?.name ?? '',
            D.skipReasons[s.code] ?? D.skipOther,
          ),
        );
        setError(D.skipped(names.join(', ')));
      });
    },
    [onKnownOrder],
  );
  const discountOrder = useCallback<OrderActions['discountOrder']>(
    (input) =>
      onKnownOrder(
        (cmd, orderId) => cmd.discountOrder(orderId, input),
        S.pos.discount.appliedToast(S.pos.discount.orderTitle),
        input.authorizer?.keys,
      ),
    [onKnownOrder],
  );
  const removeDiscount = useCallback<OrderActions['removeDiscount']>(
    (line) =>
      onKnownOrder(
        (cmd, orderId) =>
          line === null
            ? cmd.removeOrderDiscount(orderId)
            : cmd.removeLineDiscount(orderId, line.id),
        S.pos.discount.removedToast,
      ).catch((failure: unknown) => {
        setError(messageOf(failure));
      }),
    [onKnownOrder],
  );

  const clearError = useCallback(() => {
    setError(null);
    setSendNote(null);
  }, []);

  return {
    error,
    clearError,
    said,
    add,
    step,
    setQty,
    undoOne,
    changeNote,
    repeat,
    undoRows,
    replace,
    swap,
    drop,
    remove,
    send,
    hold,
    sending,
    saving: savingCount > 0,
    printingAt,
    unsure,
    confirmUnsure,
    reprintUnsure,
    dismissUnsure,
    failures: offered,
    reroute,
    sendNote,
    reprintKitchen,
    reprintVoid,
    printBill,
    voidSent,
    remakeSent,
    changeExtrasSent,
    moveLine,
    discountLine,
    discountLines,
    discountOrder,
    removeDiscount,
  };
}
