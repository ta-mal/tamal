import type { Centavos, Location, Order } from '@tamal/api-client';
import { paper } from './strings';

/** The reason code of a `cash_in` that receives a waiter's cash at the table (#1449). */
export const HAND_IN_REASON = 'waiter_hand_in';

/** #1576: the reason code of a `tip_payout`: the cashier paid a waiter her card tips. */
export const TIP_PAYOUT_REASON = 'waiter_card_tips';

/**
 * #1656 (proposed, "retiro-fuerte"): the reason code of a `withdrawal` that takes cash to the
 * safe (Caja's "Retiro a caja fuerte", `tamal_contracts.pos.SAFE_DROP_REASON`). The corte prints
 * such drops apart from bank deposits and other cash outs.
 */
export const SAFE_DROP_REASON = 'safe_drop';

/**
 * #1831 (proposed, "cambiar-extras"): the reason code of the void "Cambiar extras" writes on a sent
 * dish whose extras changed (`tamal_contracts.pos.CHANGE_EXTRAS_REASON`). The corte lists such a
 * void only when the price went down, as "Cambió extras".
 */
export const CHANGE_EXTRAS_REASON = 'cambio_extras';

/**
 * #1502 (proposed, "dar-por-perdido"): the reason codes of a manager's write-off of a closed
 * corte's cash (`write_off`): she no longer works here, or the close listed it by mistake.
 */
export const WRITE_OFF_REASONS = ['write_off_left', 'write_off_mistake'] as const;
export type WriteOffReason = (typeof WRITE_OFF_REASONS)[number];

/**
 * What a ticket needs that is not on the document being printed: whose restaurant this is
 * and what the ids on the document are called. All of it is in the POS snapshot
 * (`PosSnapshot`), so a device can print with no network.
 */
export interface TicketContext {
  /** The name people know the restaurant by, printed at the top of a bill (`Me.tenant.name`). */
  businessName: string;
  /** The location the document belongs to: its name, its time zone, its receipt header. */
  location: Pick<Location, 'name' | 'timezone' | 'receipt'>;
  /** Staff id to first name (`PosStaff.display_name`). An id that is missing prints nothing. */
  staff: Readonly<Record<string, string>>;
  /**
   * Reason code to its words (`PosSettings.void_reasons`, `cash_movement_reasons`). A code
   * that is missing is printed as it is.
   */
  reasons?: Readonly<Record<string, string>>;
  /**
   * Ids of the dishes sold by weight, archived ones included. The server writes "2.000" back
   * as "2", so only the dish says a whole number is kilos. A quantity with decimals is a
   * weight whatever this holds (#749).
   */
  weightItems?: ReadonlySet<string>;
  /**
   * #1930 (proposed, "platillo-libre"): ids of the menu's off-menu items ("Fuera de menú"). A line
   * of one prints with the marker, since its name is what the waiter typed, not the menu's.
   */
  offMenuItems?: ReadonlySet<string>;
  /**
   * D21: card payments of the shift that carry no reference, as the tablet counts them (the
   * server's corte has no such field). The corte prints one line when `count` is above 0.
   */
  cardsNoReference?: { count: number; amount: Centavos };
  /**
   * #1888 (proposed, waiter loop r64): the "Otro" payments of the shift's drawer each delivery
   * app pays, as the tablet counts them (the server's corte has no such field). The corte prints
   * "Apps de reparto" with one row per app when the list has any.
   */
  deliveryApps?: readonly DeliveryAppTotal[];
}

/** #1888: what one delivery app paid in a shift's drawer ("Otro" payments; never cash). */
export interface DeliveryAppTotal {
  app: string;
  count: number;
  amount: Centavos;
}

/** Where the order goes, as a cook or a customer reads it: "Mesa 4", "Para llevar". */
export function destinationOf(order: Pick<Order, 'channel' | 'table_label' | 'name'>): string {
  const label = order.table_label?.trim();
  if (order.channel === 'dine_in') {
    return label === undefined || label === '' ? paper.channel.dine_in : paper.table(label);
  }
  const channel = paper.channel[order.channel];
  // #1246: the name of an order with no table, after its channel ("Para llevar · Ana").
  const said = label === undefined || label === '' ? order.name?.trim() : label;
  return said === undefined || said === '' ? channel : `${channel} · ${said}`;
}

export function staffName(context: TicketContext, id: string | null | undefined): string | null {
  if (id === null || id === undefined) return null;
  return context.staff[id] ?? null;
}

export function reasonLabel(context: TicketContext, code: string): string {
  // #1449: the cashier's "Recibir" has a reason of its own, whatever the restaurant's list says
  if (code === HAND_IN_REASON) return context.reasons?.[code] ?? paper.shift.handInReason;
  // #1576: and so does a payout of a waiter's card tips
  if (code === TIP_PAYOUT_REASON) return context.reasons?.[code] ?? paper.shift.tipPayoutReason;
  // #1656: and so does a drop to the safe
  if (code === SAFE_DROP_REASON) return context.reasons?.[code] ?? paper.shift.safeDropReason;
  // #1831: and so does a change of extras on a sent dish
  if (code === CHANGE_EXTRAS_REASON) {
    return context.reasons?.[code] ?? paper.shift.changeExtrasReason;
  }
  // #1502: and so does a write-off
  if ((WRITE_OFF_REASONS as readonly string[]).includes(code)) {
    return context.reasons?.[code] ?? paper.shift.writeOffReason[code as WriteOffReason];
  }
  // #1686: a code a device sent ("constructor") is never read off the object's prototype
  const reasons = context.reasons;
  return (
    (reasons !== undefined && Object.hasOwn(reasons, code) ? reasons[code] : undefined) ?? code
  );
}
