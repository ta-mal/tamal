import type { Order, OrderLine, Station } from '@tamal/api-client';
import { courtesyUnitsOf, heldAtCap } from '@tamal/money';
import {
  Fragment,
  memo,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { canCloseAtZero } from '../../../local/closeAtZero';
import { movesOf } from '../../../local/kitchenRecall';
import { useKitchenStaff } from '../../../local/useKitchen';
import { formatCentavos, S } from '../../../strings';
import { Icon } from '../../../ui/Icon';
import { amountLeft, amountText, isSent } from '../orders';
import { sendToLine } from '../stationNames';
import type { SendNote } from '../useOrderActions';
import { checkedAllergies, dishAllergy } from './allergy';
import { lineCheckTag, moveTargets } from './checkNames';
import { modifierText } from './modifierText';
import { cutMiddle, ROW_NAME_MAX } from './nameCut';
import './activeCheck.css';
import { clockOf } from './clock';
import { tagOf } from './discount';
import {
  isWeightLine,
  kilosText,
  pieces,
  steppable,
  type TicketRow,
  unsentRows,
  wholeQty,
} from './lines';
import type { Origins } from '../../../local/lineOrigins';
import { dishOriginText, roundOriginText } from './origins';
import { payTarget } from './payTarget';
import { StaleBill } from './StaleBill';
import { type RoundCopy, RoundHead } from './RoundHead';
import { QuantityPad } from './QuantityPad';
import { SoldOutSentRow } from './SoldOutSentRow';
import { inRoundOrder, latestRound, roundsOf } from './rounds';
import { roundWho } from './senders';
import { useRevealNewest } from './useRevealNewest';
import { allowedName } from './voidTrail';

/**
 * What Cobrar charges (#1164): the whole due, or, on a split table, the amount of the part the
 * pay sheet opens on, with that part's name beside it (hidden on the phone's narrow button).
 */
function PayAmount({ order, origins }: { order: Order; origins: Origins | null }) {
  const target = payTarget(order, origins);
  return (
    <>
      {target.part !== null && <small className="pos-pay-part">{target.part}</small>}
      <span>{formatCentavos(target.due)}</span>
    </>
  );
}

export interface TicketHandlers {
  onStep: (rowKey: string, by: 1 | -1) => void;
  /** TM-2344: the number on an unsent line's stepper opens a pad and sets the count in one go. */
  onSetQty?: (rowKey: string, qty: number) => void;
  onEdit: (rowKey: string) => void;
  onRemove: (rowKey: string) => void;
}

/** What a dish's discount button and its "quitar" do (#169). */
export interface DiscountHandlers {
  /** Opens the discount sheet on a dish (`line`) or on the whole order (`null`). */
  onDiscount: (line: OrderLine | null) => void;
  /** Takes a dish's discount (`line`) or the order's (`null`) off. */
  onRemoveDiscount: (line: OrderLine | null) => void;
}

/**
 * The foot's discount row. TM-2277: "Descuento 20 % comida" when all of it is a whole-bill
 * percent for one group (no dish has its own); else "Descuento", which may add up several.
 */
function footLabel(order: Order): string {
  const D = S.pos.discount;
  const whole = order.discount;
  const ownToo = (order.lines ?? []).some((l) => l.discount != null && l.void == null);
  if (whole?.kind !== 'percent' || whole.scope == null || whole.percent == null || ownToo) {
    return D.row;
  }
  return D.rowScoped(scopedTag(whole, D.percentTag(String(Number(whole.percent)))));
}

/** TM-2277: a whole-bill percent for one group of dishes says it: "20 % comida". */
function scopedTag(discount: NonNullable<OrderLine['discount']>, tag: string): string {
  return discount.scope == null ? tag : `${tag} ${S.pos.discount.scopeTag[discount.scope]}`;
}

/** The discount or courtesy of a dish or the order: "10 %", why, who gave it, who allowed it. */
function discountWords(
  discount: NonNullable<OrderLine['discount']>,
  names: Readonly<Record<string, string>>,
  reasons: Readonly<Record<string, string>>,
  /** #1744: a courtesy on this many of the dish's units ("1 cortesía"); null for all of it. */
  units: number | null = null,
): string {
  const D = S.pos.discount;
  const tag = tagOf(
    discount,
    {
      percent: D.percentTag,
      amount: D.amountTag,
      courtesy: D.courtesyTag,
      courtesyUnits: D.courtesyUnitsTag,
    },
    formatCentavos,
    units,
  );
  return D.orderTrail(
    scopedTag(discount, tag),
    reasons[discount.reason_code] ?? discount.reason_code,
    names[discount.by] ?? '',
    discount.authorized_by == null ? '' : (names[discount.authorized_by] ?? ''),
  );
}

const TABLET = '(min-width: 721px)';
/** A list window under this many px (about four lines and a row of buttons) is a short one. */
const SHORT_LIST = 300;

/** True on a tablet (721 px and wider), where only the selected line shows its buttons (#1191). */
export function useTablet(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(TABLET);
      query.addEventListener('change', onChange);
      return () => {
        query.removeEventListener('change', onChange);
      };
    },
    () => window.matchMedia(TABLET).matches,
    () => false,
  );
}

/** The quantity, the name and the price of a line, then what was chosen for it. */
function LineBody({
  line,
  weight,
  discountNote,
  allergyChecked = false,
  pick: pickOnTablet,
  origin = null,
  check = null,
  offMenu = false,
}: {
  line: OrderLine;
  weight: boolean;
  /** #1930: a dish the menu does not have ("Fuera de menú"): the name is the waiter's. */
  offMenu?: boolean;
  discountNote?: string | null;
  /** #1621: after a join, "De Mesa 2" or "Compartido". */
  origin?: string | null;
  /** #1737: after a split by dish, the check the dish is on ("Cuenta 2"). */
  check?: string | null;
  /** #1547: the kitchen tapped "Revisado" on this dish's allergy. */
  allergyChecked?: boolean;
  /** Tablet (#1191): a tap on the line selects it; only the selected line shows its buttons. */
  pick?: { selected: boolean; onPick: () => void };
}) {
  const modifiers = line.modifiers ?? [];
  const subs = modifiers.map(modifierText);
  // TODO: #2014 group a seated order's lines by seat ("Asiento 5" header), here and on Cuenta.
  if (line.seat != null) subs.push(S.pos.item.seatN(line.seat));
  // #1306: a phone's open sheet also shows only the selected line's buttons, so four lines fit.
  const pick = pickOnTablet;
  const byWeight = weight;
  // #1775: "Otra" reads what its note says ("Alergia: Fresa"), and the note is not repeated.
  const own = line.allergy == null ? null : dishAllergy(line, null);
  return (
    <span
      className="pos-tline-main"
      {...(pick === undefined
        ? {}
        : {
            role: 'button',
            tabIndex: 0,
            'aria-expanded': pick.selected,
            onClick: pick.onPick,
            onKeyDown: (event: React.KeyboardEvent) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                pick.onPick();
              }
            },
          })}
    >
      <span className="pos-tline-qty">
        {byWeight ? kilosText(line.qty) : line.qty}
        <span aria-hidden="true"> {S.pos.ticket.times}</span>
      </span>
      {/* TM-2207: a tablet's row draws a name too long for two rows cut in the middle (CSS, from
          `data-cut`); the full name stays here for a screen reader and the phone's sheet. */}
      <span className="pos-tline-name" data-cut={cutMiddle(line.name, ROW_NAME_MAX) ?? undefined}>
        {line.name}
      </span>
      {/* What was asked for, at the menu's price (with IVA); discounts are said in the total. */}
      <span className="pos-tline-amount">{formatCentavos(line.amounts.gross)}</span>
      {offMenu && (
        <span className="pos-tline-sub is-off-menu" data-testid="line-off-menu">
          {S.pos.item.offMenuTag}
        </span>
      )}
      {subs.length > 0 && <span className="pos-tline-sub">{subs.join(', ')}</span>}
      {check !== null && (
        <span className="pos-tline-sub is-check" data-testid="line-check">
          {check}
        </span>
      )}
      {origin !== null && (
        <span className="pos-tline-sub is-origin" data-testid="line-origin">
          {origin}
        </span>
      )}
      {own !== null && (
        <span className="pos-tline-sub is-allergy" data-testid="line-allergy">
          <b>{S.pos.allergy.line(own.text)}</b>
          {allergyChecked && (
            <span className="pos-allergy-checked" data-testid="allergy-checked">
              <Icon name="check" />
              {S.pos.allergy.checked}
            </span>
          )}
        </span>
      )}
      {line.note != null && line.note !== '' && own?.noteShown !== true && (
        <span className="pos-tline-sub is-note">“{line.note}”</span>
      )}
      {discountNote != null && (
        <span className="pos-tline-sub is-discount" data-testid="line-discount">
          {S.pos.discount.row} {discountNote}
          {line.amounts.discount > 0 && <b> −{formatCentavos(line.amounts.discount)}</b>}
        </span>
      )}
    </span>
  );
}

/** The "Descuento" or "Quitar" button of a dish (#169). */
function DiscountButton({
  line,
  onDiscount,
  onRemoveDiscount,
}: { line: OrderLine } & DiscountHandlers) {
  return line.discount == null ? (
    <button
      type="button"
      className="pos-disc-btn"
      aria-label={S.pos.discount.buttonLine(line.name)}
      onClick={() => {
        onDiscount(line);
      }}
    >
      {S.pos.discount.button}
    </button>
  ) : (
    <button
      type="button"
      className="pos-disc-btn is-remove"
      aria-label={S.pos.discount.removeLine(line.name)}
      onClick={() => {
        onRemoveDiscount(line);
      }}
    >
      {S.pos.discount.remove}
    </button>
  );
}

/** #1737: "Pasar a Cuenta 2" on a line of a split by dish (the checks are `moveTargets`). */
type MoveHandler = (line: OrderLine, checkId: string) => void;

/**
 * #1737: one button per other check of the split by dish, "Pasar a Cuenta 2": with the tap that
 * selects the line, 2 taps. Hidden on a line not selected, like the line's other buttons.
 */
function MoveRow({
  order,
  line,
  origins,
  onMove,
}: {
  order: Order | null;
  line: OrderLine;
  origins: Origins | null;
  onMove: MoveHandler | undefined;
}) {
  const targets = order === null || onMove === undefined ? [] : moveTargets(order, line, origins);
  if (targets.length === 0 || onMove === undefined) return null;
  return (
    <div className="pos-tline-move">
      {targets.map((target) => (
        <button
          key={target.id}
          type="button"
          className="btn btn-outline pos-move-btn"
          data-testid="line-move"
          aria-label={`${S.pos.split.moveTo(target.name)}: ${line.name}`}
          onClick={() => {
            onMove(line, target.id);
          }}
        >
          {S.pos.split.moveTo(target.name)}
        </button>
      ))}
    </div>
  );
}

type RowProps = {
  row: TicketRow;
  /** #1737: the order, for the line's check and its "Pasar a" (null: no order yet). */
  order: Order | null;
  origins: Origins | null;
  onMove: MoveHandler | undefined;
  discountNote: string | null;
  /** #1930: the dish is the menu's "Fuera de menú" item. */
  offMenu: boolean;
  /** #1621: after a join, "Compartido" (a dish asked for after it). */
  origin: string | null;
  /** The circle of "send only some" (design 5.3): null when there is only one line to send. */
  hold: { held: boolean; onToggle: (rowKey: string) => void } | null;
  /** #1623: the dish ran out; the line waits by itself and "Cambiar" swaps it. Null: on the menu. */
  out: { onSwap: ((rowKey: string) => void) | undefined } | null;
  selected: boolean;
  onPick: (rowKey: string) => void;
} & TicketHandlers &
  DiscountHandlers;

/** A line not sent yet: how many, with one more and one less, change, and take off. */
const UnsentRow = memo(function UnsentRow({
  row,
  order,
  origins,
  onMove,
  discountNote,
  offMenu,
  origin,
  hold,
  out,
  selected,
  onPick,
  onStep,
  onSetQty,
  onEdit,
  onRemove,
  onDiscount,
  onRemoveDiscount,
}: RowProps) {
  const { key, line } = row;
  const [padOpen, setPadOpen] = useState(false);
  const count = steppable(row) ? wholeQty(line.qty) : null;
  return (
    <li
      className={`pos-tline${hold?.held === true ? ' is-held' : ''}${out !== null ? ' is-out' : ''}${selected ? ' is-selected' : ''}`}
      data-line-key={key}
    >
      {hold !== null && out === null && (
        <button
          type="button"
          role="checkbox"
          aria-checked={!hold.held}
          className="pos-hold"
          data-testid="hold-line"
          aria-label={S.pos.ticket.sendLine(line.name)}
          onClick={() => {
            hold.onToggle(key);
          }}
        >
          {!hold.held && <Icon name="check" />}
          <span className="pos-hold-word" aria-hidden="true">
            {hold.held ? S.pos.ticket.holdWordWait : S.pos.ticket.holdWordSend}
          </span>
        </button>
      )}
      <LineBody
        line={line}
        weight={row.weight}
        discountNote={discountNote}
        offMenu={offMenu}
        origin={origin}
        check={onMove === undefined || order === null ? null : lineCheckTag(order, line, origins)}
        pick={{
          selected,
          onPick: () => {
            onPick(key);
          },
        }}
      />
      {/* #1714: a held dish says so on its line, kept with the order until someone sends it. */}
      {hold?.held === true && out === null && (
        <span className="pos-pill is-waiting" data-testid="line-waiting">
          {S.pos.ticket.waitingChip}
        </span>
      )}
      {out !== null && (
        <div className="pos-tline-out" data-testid="line-sold-out">
          <span className="pos-pill is-out">{S.pos.ticket.soldOutChip}</span>
          {out.onSwap !== undefined && count !== null && (
            <button
              type="button"
              className="btn btn-outline pos-swap"
              data-testid="swap-line"
              aria-label={S.pos.ticket.swapSpoken(line.name)}
              onClick={() => {
                out.onSwap?.(key);
              }}
            >
              {S.pos.ticket.swap}
            </button>
          )}
        </div>
      )}
      <div className="pos-tline-controls">
        {count !== null && (
          <span className="pos-stepper" role="group" aria-label={line.name}>
            <button
              type="button"
              className="pos-step"
              aria-label={S.pos.ticket.oneLess(line.name)}
              disabled={count <= 1}
              onClick={() => {
                onStep(key, -1);
              }}
            >
              <Icon name="minus" />
            </button>
            {onSetQty === undefined ? (
              <span className="pos-stepper-value" aria-hidden="true">
                {count}
              </span>
            ) : (
              <button
                type="button"
                className="pos-stepper-value pos-stepper-type"
                aria-label={S.pos.ticket.typeQty(line.name)}
                onClick={() => {
                  setPadOpen(true);
                }}
              >
                {count}
              </button>
            )}
            <button
              type="button"
              className="pos-step"
              aria-label={S.pos.ticket.oneMore(line.name)}
              onClick={() => {
                onStep(key, 1);
              }}
            >
              <Icon name="plus" />
            </button>
          </span>
        )}
        {padOpen && onSetQty !== undefined && (
          <QuantityPad
            onOk={(qty) => {
              setPadOpen(false);
              onSetQty(key, qty);
            }}
            onClose={() => {
              setPadOpen(false);
            }}
          />
        )}
        <span className="pos-tline-actions">
          <DiscountButton line={line} onDiscount={onDiscount} onRemoveDiscount={onRemoveDiscount} />
          {out === null && (
            <button
              type="button"
              className="pos-edit"
              aria-label={S.pos.ticket.editSpoken(line.name)}
              onClick={() => {
                onEdit(key);
              }}
            >
              <Icon name="edit" />
              {S.pos.ticket.edit}
            </button>
          )}
          <button
            type="button"
            className="pos-step"
            aria-label={S.pos.ticket.remove(line.name)}
            onClick={() => {
              onRemove(key);
            }}
          >
            <Icon name="trash" />
          </button>
        </span>
      </div>
      <MoveRow order={order} line={line} origins={origins} onMove={onMove} />
    </li>
  );
});

interface TicketProps extends TicketHandlers, DiscountHandlers {
  /** Null until the first dish opens it. */
  order: Order | null;
  rows: readonly TicketRow[];
  /** "¿Cuántas personas?" (#1134): the optional guests chips, until the first send. */
  guestChips?: ReactNode;
  /** #1201: the seat strip under the header, when the location turned seats on. */
  seatStrip?: ReactNode;
  /**
   * #1320: the payments (Efectivo $100.00, Revertir), at the top of the lines on a phone, where
   * a split's parts already take the strip over the menu. The screen renders it here or in the
   * strips over the menu, never both.
   */
  paymentsInSheet?: ReactNode;
  /** #1621: where each dish came from, after a join of another table (null: no labels). */
  origins?: Origins | null;
  /** The last refusal, in words. */
  error: string | null;
  onDismissError: () => void;
  /** Opens the payment sheet; left out for a person without `pos.pay`, so there is no button. */
  onPay?: (() => void) | undefined;
  /**
   * #1854: "Cerrar cuenta · $0.00" in Cobrar's place on a bill its discounts or courtesies leave
   * at $0.00 (`canCloseAtZero`), once nothing waits to be sent. Left out like `onPay`.
   */
  onCloseAtZero?: (() => void) | undefined;
  sending: boolean;
  /** D11: the station whose ticket is at the printer; the Enviar button names it. */
  printingAt?: string | null | undefined;
  /** TM-1451: the stations Enviar goes to (without the held dishes) and those with no printer here. */
  sendTo?: { names: readonly string[]; noPrinter: readonly string[] } | null | undefined;
  /** What the last "enviar" did: where it went, or which printer did not answer. */
  sendNote: SendNote | null;
  /** TM-1895: what waits to go up (no internet, or unsent changes): said in place of "Todo enviado". */
  pending?: string | null | undefined;
  /** #1038: under the note, the buttons that send a failed ticket to another printer. */
  offer?: ReactNode;
  onSend: () => void;
  /**
   * #1725: sent dishes one of whose parts a station still owes (a combo's drink whose ticket at
   * Barra timed out): Enviar stays for them. Left out: none.
   */
  owed?: number;
  /** The rows the waiter holds back from this send (design 5.3, "send only some"). */
  held?: ReadonlySet<string>;
  onToggleHold?: (rowKey: string) => void;
  /** #1623: the unsent rows whose dish ran out: they wait by themselves, Enviar leaves them. */
  soldOut?: ReadonlySet<string>;
  /** #1916: the sent lines the kitchen marked done and nobody served yet ("Listo para llevar"). */
  readyLines?: ReadonlySet<string>;
  /** #1623: "Cambiar" on a sold-out row: the menu opens to pick the dish that takes its place. */
  onSwap?: ((rowKey: string) => void) | undefined;
  /** #1903: the ids of the sent lines whose dish ran out before the kitchen finished them. */
  soldOutSent?: ReadonlySet<string> | undefined;
  /** #1903 "Cambiar" on such a line: the menu opens for the dish that replaces it. */
  onSwapSent?: ((line: OrderLine) => void) | undefined;
  /** #1903 "Quitar" on such a line: the void, by its own rules. */
  onDropSent?: ((line: OrderLine) => void) | undefined;
  /** The location's time zone: "Enviado 13:42" reads as on the printed ticket (#1038). */
  timeZone?: string | null;
  /** #174: prints the bill before payment. */
  onBill?: () => void;
  /**
   * #1190: on a tablet the split button sits in the foot, beside the discount of the whole check,
   * so the strip above the menu holds only the parts. The phone keeps it in its strip.
   */
  onSplit?: () => void;
  splitWords?: string;
  /**
   * #1994 "Se fue sin pagar": with the whole check's buttons (design 08 section 5.6, the foot's
   * menu with "Descuento a la cuenta"). Left out: no button.
   */
  onWalkOut?: (() => void) | undefined;
  /** #166: the stations that got a ticket; each can print a copy of its last one. */
  reprints?: readonly { stationId: string; stationName: string }[];
  /** #1811: the location's stations, to name where the kitchen moved a sent dish. */
  stations?: readonly Pick<Station, 'id' | 'name'>[];
  onReprint?: (stationId: string, stationName: string, sentEventId?: string) => void;
  /** TM-2272: the tickets a round drew (design 5.8); each copies from its header's ⋯ menu. */
  roundReprints?: (lineIds: readonly string[]) => readonly RoundCopy[];
  /** #1036: the stations with a cancelled dish; each can print a copy of its last cancellation. */
  voidReprints?: readonly { stationId: string; stationName: string }[];
  onReprintVoid?: (stationId: string, stationName: string) => void;
  /** A line the kitchen has, to void (#168). */
  onVoid: (line: OrderLine) => void;
  /** #1597 "Rehacer": a sent dish goes to the kitchen again. Left out: no button. */
  onRemake?: (line: OrderLine) => void;
  /**
   * #1831 "Cambiar extras": a sent dish whose extras the guest changed. Called only for a line
   * `canChangeExtras` accepts (a dish with extras on the menu, no discount). Left out: no button.
   */
  onChangeExtras?: (line: OrderLine) => void;
  canChangeExtras?: (line: OrderLine) => boolean;
  /**
   * #1737: after a split by dish, each line names its check and "Pasar a Cuenta 2" moves it.
   * Left out: no tag and no button.
   */
  onMove?: MoveHandler;
  /** #1241 "Repetir": the lines of a sent round, to copy as unsent. Left out: no button. */
  onRepeat?: (lineIds: readonly string[]) => void;
  /** Lines voided after they were sent: shown crossed out, with who, why and when. */
  voided: readonly OrderLine[];
  /** The ids of the dishes sold by weight: a voided "2" of one of them is 2 kg. */
  weightItems?: ReadonlySet<string> | undefined;
  /** #1930: ids of the menu's off-menu items: their lines carry "Fuera de menú". */
  offMenuItems?: ReadonlySet<string> | undefined;
  names: Readonly<Record<string, string>>;
  reasons: Readonly<Record<string, string>>;
  /** The labels of the discount reasons (#169). */
  discountReasons: Readonly<Record<string, string>>;
  /**
   * TM-2111: "Pedir PIN para ampliar", shown when the whole-bill percent is held at the pesos a
   * manager allowed; asks for the PIN again at what it is worth now.
   */
  onWidenDiscount?: () => void;
}

/**
 * The ticket: the lines of the order, the amount owed and what to do with each line not sent.
 * The amounts are the order's own (`order.totals`); nothing is added up here.
 */
export function Ticket({
  order,
  rows,
  guestChips,
  seatStrip,
  paymentsInSheet,
  origins = null,
  error,
  onDismissError,
  onPay,
  onCloseAtZero,
  sending,
  printingAt,
  sendTo,
  sendNote,
  pending = null,
  offer,
  onSend,
  owed = 0,
  held,
  onToggleHold,
  soldOut,
  readyLines,
  onSwap,
  soldOutSent,
  onSwapSent,
  onDropSent,
  timeZone = null,
  onBill,
  onSplit,
  splitWords,
  onWalkOut,
  reprints = [],
  stations = [],
  onReprint,
  roundReprints,
  voidReprints = [],
  onReprintVoid,
  onVoid,
  onRemake,
  onChangeExtras,
  canChangeExtras,
  onMove,
  onRepeat,
  voided,
  weightItems,
  offMenuItems,
  names,
  reasons,
  discountReasons,
  onDiscount,
  onRemoveDiscount,
  onWidenDiscount,
  ...handlers
}: TicketProps) {
  const scrollRef = useRevealNewest<HTMLDivElement>(rows);
  // #1571: whose "Revisado" counts (the staff list's `pos.kitchen` holders).
  const kitchen = useKitchenStaff();
  // #1191: the line whose buttons show on a tablet: the one tapped, else the newest. A dish that
  // lands makes itself the selected one.
  const [picked, setPicked] = useState<string | null>(null);
  const [rowCount, setRowCount] = useState(rows.length);
  if (rows.length !== rowCount) {
    setRowCount(rows.length);
    if (rows.length > rowCount) setPicked(null);
  }
  // #1144: on a phone the ticket is a bar that opens the order as a sheet (design section 7).
  const [open, setOpen] = useState(false);
  const [showVoided, setShowVoided] = useState(false);
  // Another table's order starts with its voids closed.
  const orderId = order?.id;
  useEffect(() => {
    setShowVoided(false);
  }, [orderId]);
  if (open && rows.length === 0) setOpen(false);
  const barRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!open) {
      // Closed after being open: the focus goes back to the bar that opened it.
      if (wasOpen.current) barRef.current?.focus();
      wasOpen.current = false;
      return;
    }
    wasOpen.current = true;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      // A dialog over the sheet (PIN pad, pay, split) takes the Escape for itself.
      if (event.key === 'Escape' && document.querySelector('dialog[open]') === null) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const last = rows[rows.length - 1]?.key ?? null;
  const selectedKey = picked !== null && rows.some((row) => row.key === picked) ? picked : last;
  const selectedSent = rows.some((row) => row.key === selectedKey && isSent(row.line));
  const tablet = useTablet();
  // TM-1968: on a tablet, several stations that did not print (each one sent, with a shared
  // reason) are one row with one "Reimprimir"; tickets that were never sent keep their rows.
  const noteItems = sendNote?.items ?? [];
  const oneRow =
    tablet &&
    noteItems.length >= 2 &&
    noteItems.every((item) => item.why === undefined && item.reprint);
  // The selected line opens its buttons: bring all of it into the lines' box (only the box moves).
  useLayoutEffect(() => {
    const list = scrollRef.current;
    // A tablet, or a phone's open sheet (#1306): only the selected line shows its buttons. The
    // phone's bar has no list on screen, so nothing opens there.
    if (list === null || selectedKey === null || !(window.matchMedia(TABLET).matches || open)) {
      return;
    }
    const li = [...list.querySelectorAll<HTMLElement>('[data-line-key]')].find(
      (el) => el.dataset.lineKey === selectedKey,
    );
    if (li === undefined) return;
    const box = list.getBoundingClientRect();
    const at = li.getBoundingClientRect();
    if (at.bottom > box.bottom) list.scrollTop += at.bottom - box.bottom;
    if (at.top < box.top) list.scrollTop -= box.top - at.top;
    // The newest line is the list's end: the buttons that end it (#1303) come into view with it,
    // when the window is tall enough to hold them and still show lines. In a short one (a 1024 x
    // 768 tablet with the seats' strip and a notice, #1303 round 8: two lines) they stay under the
    // fold: the lines come first, a scroll reaches the whole-check buttons.
    if (tablet && selectedKey === last && list.clientHeight >= SHORT_LIST) {
      list.scrollTop = list.scrollHeight;
    }
  }, [scrollRef, selectedKey, selectedSent, last, tablet, open]);
  const rounds = roundsOf(rows);
  const latest = latestRound(rounds);
  // TM-1935: the name under each sent dish of a round with lines of more than one person.
  const whoByLine = new Map<string, string>();
  for (const round of rounds.values()) {
    for (const [id, name] of roundWho(rows, round.lineIds, names).byLine) whoByLine.set(id, name);
  }
  // How many dishes a round holds: what its "Repetir" brings back, and what its header says.
  const roundPieces = (round: { lineIds: readonly string[] }): number =>
    pieces(rows.filter((row) => round.lineIds.includes(row.line.id)));
  const unsentList = unsentRows(rows);
  // #1725: plus the combo parts a station still owes (`owed`): they go with a plain Enviar.
  const unsent = pieces(unsentList) + owed;
  // #1714: the hold is the line's own (`held`), so a held dish keeps its circle and its chip
  // even when it is the only one left unsent; a single dish nobody held gets no circle.
  const anyHeld = unsentList.some((row) => held?.has(row.key) === true);
  const toggle = unsentList.length > 1 || anyHeld ? onToggleHold : undefined;
  // #1623: a sold-out row always stays; the others stay only when the waiter held them.
  const outList = unsentList.filter((row) => soldOut?.has(row.key) === true);
  const heldList = unsentList.filter(
    (row) => soldOut?.has(row.key) === true || held?.has(row.key) === true,
  );
  const staying = pieces(heldList);
  const outPieces = pieces(outList);
  // The dishes "En espera" (#1714): a plain Enviar leaves them; alone, they are what it sends.
  const manualStaying = staying - outPieces;
  const ready = unsent - staying;
  // The phone's bar: what waits to go; with nothing waiting and a ticket that did not come out
  // (the chips above are only station names), what happened, in words (TM-1451).
  // #1626: a sold-out dish never goes, so it is not counted as waiting; alone, it says so.
  // #1714: dishes "En espera" say so, not "sin enviar".
  const barWhat =
    ready > 0
      ? S.pos.ticket.barUnsent(ready)
      : manualStaying > 0
        ? S.pos.waiting(manualStaying)
        : outPieces > 0
          ? S.pos.ticket.barSoldOut(outPieces)
          : (sendNote?.brief ?? S.pos.ticket.pieces(pieces(rows)));
  // A phone's open sheet closes, so the menu behind it is what the waiter taps next.
  const swapAndClose =
    onSwap === undefined
      ? undefined
      : (rowKey: string) => {
          setOpen(false);
          onSwap(rowKey);
        };
  const noteOf = (line: OrderLine): string | null =>
    line.discount == null
      ? null
      : discountWords(line.discount, names, discountReasons, courtesyUnitsOf(line));
  // #1547: the sent dishes whose allergy the kitchen checked ("Revisado por cocina").
  const allergyChecked =
    order === null ? new Map<string, string>() : checkedAllergies(order, kitchen);
  // #1811: the sent dishes the kitchen moved to another station ("Enviado 17:14 · En Barra").
  const movedTo = new Map<string, string>();
  if (order !== null) {
    for (const [lineId, move] of movesOf(order, kitchen)) {
      const name = stations.find((s) => s.id === move.stationId)?.name;
      if (name !== undefined) movedTo.set(lineId, name);
    }
  }
  const orderDiscount = order?.discount ?? null;
  // TM-2111: a whole-bill percent a manager allowed is held at its pesos once dishes are added;
  // the foot says so and asks again in one tap.
  const capHeld = order !== null && order.status === 'open' ? heldAtCap(order) : null;
  // #1303: on a tablet the whole-check buttons (Descuento a la cuenta, Dividir cuenta) end the
  // list of lines, where a receipt has them, and cost the foot no row; #1306: so they do in a
  // phone's open sheet (the bar has no list, and its foot hides them).
  const inList = tablet || open;
  // TM-1895: with no internet, or changes still waiting to go up, only this tablet holds the
  // order: it says so, never "Todo enviado".
  const allSent = (Tag: 'p' | 'span') =>
    pending != null ? (
      <Tag className="pos-all-sent is-pending" data-testid="all-sent-pending">
        <Icon name="clock" />
        {pending}
      </Tag>
    ) : (
      <Tag className="pos-all-sent">
        <Icon name="check" />
        {S.pos.ticket.allSent}
      </Tag>
    );
  const wholeCheck = rows.length > 0 && order !== null && order.status === 'open' && (
    <div className={`pos-order-discount${inList ? ' is-tail' : ''}`}>
      {orderDiscount === null ? (
        <button
          type="button"
          className="pos-disc-btn"
          onClick={() => {
            onDiscount(null);
          }}
        >
          {S.pos.discount.orderButton}
        </button>
      ) : (
        <>
          <span data-testid="order-discount-note">
            {S.pos.discount.orderTitle}: {discountWords(orderDiscount, names, discountReasons)}
          </span>
          <button
            type="button"
            className="pos-disc-btn is-remove"
            aria-label={S.pos.discount.orderRemove}
            onClick={() => {
              onRemoveDiscount(null);
            }}
          >
            {S.pos.discount.remove}
          </button>
        </>
      )}
      {onSplit !== undefined && splitWords !== undefined && (
        <button
          type="button"
          className="pos-disc-btn pos-split-foot"
          onClick={() => {
            // The parts show in the strip above the menu: the sheet gets out of the way.
            setOpen(false);
            onSplit();
          }}
        >
          {splitWords}
        </button>
      )}
      {onWalkOut !== undefined && (
        <button
          type="button"
          className="pos-disc-btn"
          data-testid="walkout-open"
          onClick={() => {
            setOpen(false);
            onWalkOut();
          }}
        >
          {S.pos.walkoutSheet.open}
        </button>
      )}
    </div>
  );
  // Reprint sits with the notes, not in the action rows: this part scrolls when the screen is
  // short, so the copy never pushes Cobrar off screen (#960, #977). Several copies share one
  // "Reimprimir" button that opens them (#1430), so they never take the lines' room.
  const kitchenCopies =
    onReprint === undefined
      ? []
      : reprints.filter(
          (t) => !(sendNote?.items ?? []).some((i) => i.reprint && i.stationId === t.stationId),
        );
  const voidCopies = onReprintVoid === undefined ? [] : voidReprints;
  const reprintButtons = [
    ...kitchenCopies.map((t) => (
      <button
        key={`k-${t.stationId}`}
        type="button"
        className="btn btn-outline btn-block pos-reprint-button"
        data-testid="reprint-kitchen"
        disabled={sending}
        onClick={() => {
          onReprint?.(t.stationId, t.stationName);
        }}
      >
        <Icon name="receipt" />
        {reprints.length > 1 ? S.pos.ticket.reprintStation(t.stationName) : S.pos.ticket.reprint}
      </button>
    )),
    ...voidCopies.map((t) => (
      <button
        key={`v-${t.stationId}`}
        type="button"
        className="btn btn-outline btn-block pos-reprint-button"
        data-testid="reprint-void"
        disabled={sending}
        onClick={() => {
          onReprintVoid?.(t.stationId, t.stationName);
        }}
      >
        <Icon name="receipt" />
        {voidReprints.length > 1
          ? S.pos.ticket.reprintVoidStation(t.stationName)
          : S.pos.ticket.reprintVoid}
      </button>
    )),
  ];
  return (
    <section className={`pos-ticket${open ? ' is-open' : ''}`} aria-label={S.pos.ticket.label}>
      {open && (
        <div
          className="pos-ticket-scrim"
          aria-hidden="true"
          onClick={() => {
            setOpen(false);
          }}
        />
      )}
      <header className="pos-ticket-head">
        {/* The guests chips take the title's row until the first send: no height of their own. */}
        <h2 className={guestChips === undefined ? undefined : 'pos-sr'}>{S.pos.ticket.label}</h2>
        {guestChips ?? (rows.length > 0 && <span>{S.pos.ticket.pieces(pieces(rows))}</span>)}
        {/* #1430: the voided dishes are one tap in the head, never a block under the lines. */}
        {voided.length > 0 && (
          <button
            type="button"
            className="pos-voided-toggle"
            data-testid="voided-toggle"
            aria-expanded={showVoided}
            onClick={() => {
              setShowVoided(!showVoided);
            }}
          >
            {S.pos.ticket.voidedCount(voided.length)}
            <span aria-hidden="true">{showVoided ? ' ▴' : ' ▾'}</span>
          </button>
        )}
        {/* #1241: "Repetir" for the round that went out last, one tap from the head. */}
        {latest !== undefined && onRepeat !== undefined && (
          <button
            type="button"
            className="btn btn-outline pos-head-repeat"
            aria-label={S.pos.ticket.repeatLastSpoken(
              clockOf(latest.at, timeZone),
              roundPieces(latest),
            )}
            onClick={() => {
              onRepeat(latest.lineIds);
            }}
          >
            {S.pos.ticket.repeatLastButton}
          </button>
        )}
        <button
          type="button"
          ref={closeRef}
          className="pos-ticket-close"
          onClick={() => {
            setOpen(false);
          }}
        >
          <Icon name="close" />
          <span className="pos-sr">{S.pos.ticket.closeOrder}</span>
        </button>
      </header>

      {seatStrip}

      {error !== null && (
        <p className="pos-ticket-error" role="alert">
          <span>{error}</span>
          <button type="button" className="pos-sheet-close" onClick={onDismissError}>
            <Icon name="close" />
            <span className="pos-sr">{S.pos.floor.close}</span>
          </button>
        </p>
      )}

      <div className="pos-ticket-scroll" ref={scrollRef}>
        {paymentsInSheet !== undefined && (
          <div className="pos-payments-in-sheet">{paymentsInSheet}</div>
        )}
        {rows.length === 0 ? (
          <div className="pos-empty">
            <b>{S.pos.ticket.emptyTitle}</b>
            <span>{S.pos.ticket.emptyBody}</span>
          </div>
        ) : (
          <ul className="pos-tlines">
            {inRoundOrder(rows, rounds).map((row) => {
              const round = rounds.get(row.key);
              // TM-1935: who rang the round, the line's own name when a round holds several.
              const who = round === undefined ? null : roundWho(rows, round.lineIds, names);
              const lineWho = whoByLine.get(row.line.id);
              return isSent(row.line) ? (
                <Fragment key={row.key}>
                  {round !== undefined &&
                    (round !== latest || rounds.size > 1) &&
                    onRepeat !== undefined && (
                      <RoundHead
                        time={clockOf(round.at, timeZone)}
                        origin={roundOriginText(origins, round.lineIds)}
                        who={who?.header ?? null}
                        count={roundPieces(round)}
                        onRepeat={() => {
                          onRepeat(round.lineIds);
                        }}
                        copies={roundReprints?.(round.lineIds) ?? []}
                        busy={sending}
                        {...(onReprint === undefined
                          ? {}
                          : {
                              onReprint: (copy: RoundCopy) => {
                                onReprint(copy.stationId, copy.stationName, copy.sentEventId);
                              },
                            })}
                      />
                    )}
                  <li
                    className={`pos-tline is-sent${selectedKey === row.key ? ' is-selected' : ''}`}
                    data-line-key={row.key}
                  >
                    <LineBody
                      line={row.line}
                      weight={row.weight}
                      discountNote={noteOf(row.line)}
                      offMenu={offMenuItems?.has(row.line.menu_item_id) === true}
                      origin={dishOriginText(origins, row.line.id)}
                      check={
                        onMove === undefined || order === null
                          ? null
                          : lineCheckTag(order, row.line, origins)
                      }
                      allergyChecked={allergyChecked.has(row.line.id)}
                      pick={{
                        selected: selectedKey === row.key,
                        onPick: () => {
                          setPicked(row.key);
                        },
                      }}
                    />
                    <span
                      className={`pos-sent-mark${lineWho === undefined ? '' : ' has-who'}${
                        movedTo.has(row.line.id) ? ' has-moved' : ''
                      }`}
                      data-testid={lineWho === undefined ? undefined : 'line-who'}
                    >
                      <Icon name="check" />
                      {lineWho === undefined
                        ? S.pos.ticket.sentAt(clockOf(row.line.sent_at, timeZone))
                        : S.pos.ticket.sentBy(clockOf(row.line.sent_at, timeZone), lineWho)}
                      {movedTo.has(row.line.id) && (
                        <span className="pos-moved-to" data-testid="moved-to">
                          {S.pos.ticket.movedTo(movedTo.get(row.line.id) ?? '')}
                        </span>
                      )}
                      {readyLines?.has(row.line.id) === true && (
                        <span className="pos-line-ready" data-testid="line-ready">
                          {S.pos.ticket.lineReady}
                        </span>
                      )}
                    </span>
                    <span className="pos-tline-actions is-sent-actions">
                      {onRemake !== undefined && (
                        <button
                          type="button"
                          className="pos-remake-btn"
                          aria-label={S.pos.remake.buttonLine(row.line.name)}
                          onClick={() => {
                            onRemake(row.line);
                          }}
                        >
                          {S.pos.remake.button}
                        </button>
                      )}
                      {onChangeExtras !== undefined && canChangeExtras?.(row.line) === true && (
                        <button
                          type="button"
                          className="pos-remake-btn"
                          aria-label={S.pos.changeExtras.buttonLine(row.line.name)}
                          onClick={() => {
                            onChangeExtras(row.line);
                          }}
                        >
                          {S.pos.changeExtras.button}
                        </button>
                      )}
                      <DiscountButton
                        line={row.line}
                        onDiscount={onDiscount}
                        onRemoveDiscount={onRemoveDiscount}
                      />
                      <button
                        type="button"
                        className="pos-void-btn"
                        aria-label={S.pos.ticket.void(row.line.name)}
                        onClick={() => {
                          onVoid(row.line);
                        }}
                      >
                        {S.pos.ticket.voidButton}
                      </button>
                    </span>
                    <MoveRow order={order} line={row.line} origins={origins} onMove={onMove} />
                    {soldOutSent?.has(row.line.id) === true && (
                      <SoldOutSentRow line={row.line} onSwap={onSwapSent} onDrop={onDropSent} />
                    )}
                  </li>
                </Fragment>
              ) : (
                <UnsentRow
                  key={row.key}
                  row={row}
                  order={order}
                  origins={origins}
                  onMove={onMove}
                  discountNote={noteOf(row.line)}
                  offMenu={offMenuItems?.has(row.line.menu_item_id) === true}
                  origin={dishOriginText(origins, row.line.id)}
                  hold={
                    toggle === undefined
                      ? null
                      : { held: held?.has(row.key) === true, onToggle: toggle }
                  }
                  out={soldOut?.has(row.key) === true ? { onSwap: swapAndClose } : null}
                  selected={selectedKey === row.key}
                  onPick={setPicked}
                  onDiscount={onDiscount}
                  onRemoveDiscount={onRemoveDiscount}
                  {...handlers}
                />
              );
            })}
          </ul>
        )}

        {voided.length > 0 && showVoided && (
          <>
            <div className="pos-voided">
              <h3 className="pos-voided-title">{S.pos.ticket.voided}</h3>
              <ul className="pos-tlines" aria-label={S.pos.ticket.voided}>
                {voided.map((line) => (
                  <li key={line.id} className="pos-tline is-voided" data-void-line={line.id}>
                    <LineBody
                      line={line}
                      weight={isWeightLine(line, weightItems)}
                      offMenu={offMenuItems?.has(line.menu_item_id) === true}
                    />
                    <span className="pos-sent-mark">{S.pos.ticket.voidedMark}</span>
                    <small className="pos-void-trail">
                      {S.pos.ticket.voidedBy(
                        names[line.void?.by ?? ''] ?? '',
                        allowedName(line.void?.authorized_by, names),
                        clockOf(line.void?.at, timeZone),
                      )}
                    </small>
                    <small className="pos-void-trail">
                      {S.pos.ticket.voidedWhy(
                        reasons[line.void?.reason_code ?? ''] ?? line.void?.reason_code ?? '',
                        line.void?.was_prepared === true,
                      )}
                    </small>
                    {line.void?.note != null && line.void.note !== '' && (
                      <small className="pos-void-trail" data-void-note>
                        {S.pos.ticket.voidedNote(line.void.note)}
                      </small>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
        {inList && wholeCheck}
      </div>

      <footer className="pos-ticket-foot">
        <div className="pos-ticket-sums">
          {sendNote?.items === undefined && sendNote !== null && (
            <p
              className={`pos-send-note is-${sendNote.tone}`}
              role={sendNote.tone === 'ok' ? 'status' : 'alert'}
            >
              {sendNote.text}
            </p>
          )}
          {/* #1129: tickets that did not come out, one short entry per station. */}
          {sendNote?.items !== undefined && (
            <div className={`pos-send-note is-${sendNote.tone}`} role="alert">
              {sendNote.lead !== undefined && <p className="pos-send-lead">{sendNote.lead}</p>}
              <ul className="pos-send-list">
                {oneRow && (
                  <li className="pos-send-item is-all">
                    <strong>
                      {S.pos.ticket.unprintedAll(
                        sendNote.items.map((item) => item.stationName).join(', '),
                      )}
                    </strong>
                    {onReprint !== undefined && (
                      <button
                        type="button"
                        className="btn btn-outline pos-send-reprint"
                        data-testid="reprint-kitchen"
                        aria-label={S.pos.ticket.reprintStation(
                          sendNote.items
                            .filter((item) => item.reprint)
                            .map((item) => item.stationName)
                            .join(', '),
                        )}
                        disabled={sending}
                        onClick={() => {
                          for (const item of sendNote.items ?? []) {
                            if (item.reprint) onReprint(item.stationId, item.stationName);
                          }
                        }}
                      >
                        {S.pos.ticket.reprintCopy}
                      </button>
                    )}
                  </li>
                )}
                {(oneRow ? [] : sendNote.items).map((item) => (
                  <li key={item.stationId} className="pos-send-item">
                    <strong data-station={item.stationName}>{item.title}</strong>
                    {item.why !== undefined && <span>{item.why}</span>}
                    {item.reprint && onReprint !== undefined && (
                      <button
                        type="button"
                        className="btn btn-outline pos-send-reprint"
                        data-testid="reprint-kitchen"
                        aria-label={S.pos.ticket.reprintStation(item.stationName)}
                        disabled={sending}
                        onClick={() => {
                          onReprint(item.stationId, item.stationName);
                        }}
                      >
                        {S.pos.ticket.reprintCopy}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {sendNote.tail !== undefined && <p className="pos-send-tail">{sendNote.tail}</p>}
            </div>
          )}
          {offer}
          {reprintButtons.length > 1 ? (
            <details className="pos-reprint-menu">
              <summary
                className="btn btn-outline btn-block pos-reprint-summary"
                data-testid="reprint-menu"
              >
                <Icon name="receipt" />
                {S.pos.ticket.reprintMenu}
              </summary>
              {reprintButtons}
            </details>
          ) : (
            reprintButtons
          )}
          {!inList && wholeCheck}
          {order !== null && order.totals.discount > 0 && (
            <dl className="pos-paid-lines pos-discount-lines">
              <div>
                <dt>{S.pos.discount.subtotal}</dt>
                <dd data-testid="order-gross">{formatCentavos(order.totals.gross)}</dd>
              </div>
              <div>
                <dt>{footLabel(order)}</dt>
                <dd data-testid="order-discount">−{formatCentavos(order.totals.discount)}</dd>
              </div>
              {capHeld !== null && (
                <div className="pos-discount-cap" data-testid="discount-cap">
                  <dt>{S.pos.discount.capFoot(formatCentavos(capHeld.cap))}</dt>
                  {onWidenDiscount !== undefined && (
                    <dd>
                      <button
                        type="button"
                        className="pos-disc-btn"
                        onClick={() => {
                          onWidenDiscount();
                        }}
                      >
                        {S.pos.discount.widen}
                      </button>
                    </dd>
                  )}
                </div>
              )}
            </dl>
          )}
        </div>
        {/* The total and what was paid never give way: only the notes above them scroll. */}
        <StaleBill order={order} onReshow={onBill} disabled={sending} />
        <div className="pos-ticket-totals">
          <p className="pos-ticket-total">
            <span>{S.pos.order.total}</span>
            <b data-testid="order-total">{formatCentavos(order?.totals.total ?? 0)}</b>
          </p>
          <small>
            {S.pos.ticket.taxIncluded}
            {/* #1303: on a tablet "Todo enviado" shares the total's row, not a row of its own. */}
            {tablet && rows.length > 0 && unsent === 0 && allSent('span')}
          </small>
          {order !== null && order.totals.paid > 0 && (
            <dl className="pos-paid-lines">
              <div>
                <dt>{S.pos.pay.paid}</dt>
                <dd data-testid="order-paid">{formatCentavos(order.totals.paid)}</dd>
              </div>
              {order.totals.tip > 0 && (
                <div>
                  <dt>{S.pos.pay.tipLabel}</dt>
                  <dd data-testid="order-tip">{formatCentavos(order.totals.tip)}</dd>
                </div>
              )}
              <div>
                <dt>{S.pos.pay.dueLabel}</dt>
                <dd data-testid="order-due">
                  {formatCentavos(amountLeft(order) ?? order.totals.due)}
                </dd>
              </div>
            </dl>
          )}
        </div>
        {/* The buttons sit under the sums and nothing above them can move them: the foot is
            anchored to the bottom of the ticket, and Cobrar is its last row (#953). */}
        {/* #1306: on a phone an empty order says so and shows its total ($0.00) in the bar's
            place; there is nothing to open, so it is not a button. */}
        {rows.length === 0 && (
          <p className="pos-ticket-bar is-empty" data-testid="order-bar-empty">
            <span>{S.pos.ticket.barEmpty}</span>
            <b data-testid="order-bar-amount">{formatCentavos(order?.totals.total ?? 0)}</b>
          </p>
        )}
        {rows.length > 0 && (
          <button
            type="button"
            ref={barRef}
            className="pos-ticket-bar"
            aria-expanded={open}
            aria-label={S.pos.ticket.seeOrder(
              barWhat,
              order === null ? formatCentavos(0) : amountText(order),
            )}
            onClick={() => {
              setOpen(true);
            }}
          >
            <span>{barWhat}</span>
            <b data-testid="order-bar-amount">
              {order === null ? formatCentavos(0) : amountText(order)}
            </b>
            <Icon name="chevronUp" />
          </button>
        )}
        <div className="pos-ticket-actions">
          {outPieces > 0 && (
            <p className="pos-sold-out-hint" data-testid="sold-out-hint">
              {S.pos.ticket.soldOutHint(outPieces)}
            </p>
          )}
          {rows.length > 0 &&
            (unsent > 0 ? (
              <button
                type="button"
                className="btn btn-primary btn-pos btn-block pos-send"
                disabled={sending || (ready <= 0 && manualStaying <= 0)}
                onClick={() => {
                  // The sent notice and a send problem show over the bar, not under the sheet.
                  setOpen(false);
                  onSend();
                }}
              >
                <span className="pos-send-main">
                  <Icon name="send" />
                  {sending
                    ? printingAt != null
                      ? S.pos.ticket.printingAt(printingAt)
                      : S.pos.ticket.sending
                    : ready <= 0 && manualStaying > 0
                      ? S.pos.ticket.sendWaiting(manualStaying)
                      : manualStaying > 0
                        ? S.pos.ticket.sendSome(ready, manualStaying)
                        : S.pos.ticket.send(ready)}
                </span>
                {/* TM-1451: where Enviar goes, and a station with no printer here, before the
                    tap; a second line of the button, so no screen gets taller. */}
                {!sending && sendTo != null && sendTo.names.length > 0 && (
                  <>
                    {' '}
                    <small className="pos-send-target" data-testid="send-target">
                      {sendToLine(sendTo)}
                    </small>
                  </>
                )}
              </button>
            ) : (
              !tablet && allSent('p')
            ))}
          {/* #1324: a waiter's phone has the room in this row for "Repetir última", so it is one
              tap with the bar collapsed (the head's copy sits in the sheet). A cashier's row is
              Cobrar's: there it stays in the sheet. */}
          {!tablet &&
            !open &&
            onPay === undefined &&
            unsent === 0 &&
            latest !== undefined &&
            onRepeat !== undefined && (
              <button
                type="button"
                className="btn btn-outline btn-pos pos-foot-repeat"
                aria-label={S.pos.ticket.repeatLastSpoken(
                  clockOf(latest.at, timeZone),
                  roundPieces(latest),
                )}
                onClick={() => {
                  onRepeat(latest.lineIds);
                }}
              >
                {S.pos.ticket.repeatLastButton}
              </button>
            )}
          {onBill !== undefined && order !== null && order.totals.due > 0 && rows.length > 0 && (
            <button
              type="button"
              className="btn btn-outline btn-pos btn-block pos-bill-button"
              disabled={sending}
              onClick={onBill}
            >
              <Icon name="receipt" />
              {S.pos.ticket.bill}
            </button>
          )}
          {onPay !== undefined && order !== null && order.totals.due > 0 && rows.length > 0 && (
            <button
              type="button"
              // Sending is the next step while dishes wait; paying is, once all went.
              className={`btn ${unsent > 0 ? 'btn-outline' : 'btn-primary'} btn-pos pos-pay-button`}
              onClick={onPay}
            >
              <Icon name="cash" />
              {S.pos.pay.button}
              <PayAmount order={order} origins={origins} />
            </button>
          )}
          {onCloseAtZero !== undefined &&
            order !== null &&
            rows.length > 0 &&
            unsent === 0 &&
            canCloseAtZero(order) && (
              <button
                type="button"
                className="btn btn-primary btn-pos pos-pay-button"
                data-testid="close-at-zero"
                disabled={sending}
                onClick={onCloseAtZero}
              >
                <Icon name="cash" />
                {S.pos.ticket.closeAtZero(formatCentavos(order.totals.total))}
              </button>
            )}
        </div>
      </footer>
    </section>
  );
}
