import type { OrderTarget } from '../modules/pos/useOrderActions';

/**
 * Where a person was on this tablet, kept in memory only (D27, design 3 and 9): after an idle
 * lock the same person's PIN returns to the screen that was open, so a waiter mid-order is back
 * on that order. Nothing is written to disk and nothing leaves the tablet; a lock the person
 * asked for, another person's PIN, "Soy otra persona" and a page reload all start from Mesas.
 */
interface Where {
  /** The place of the navigation on screen (`Destination.key`). */
  destination: string | null;
  /** The office page they are on, or the one "Volver" goes back to (TM-2054). */
  office: string | null;
  /** The order being taken, when one is open on the floor. */
  order: OrderTarget | null;
}

interface Held extends Where {
  staffId: string;
}

let where: Where = { destination: null, office: null, order: null };
let held: Held | null = null;

/**
 * The screens tell where the person is now. The sheets a tap opened an order with (Cobrar,
 * Dividir, #2168's reopen-to-charge) are not part of it: whoever notes it, they are dropped, so a
 * PIN after an idle lock never opens them again on a bill already charged.
 */
export function noteWhere(patch: Partial<Where>): void {
  const order = patch.order;
  const plain =
    order == null
      ? patch
      : { ...patch, order: { ...order, pay: false, split: false, reopenToPay: false } };
  where = { ...where, ...plain };
}

/** The kitchen screen's place (`Destination.key`): a wall display that never idle-locks (TM-1450). */
const KITCHEN_PLACE = 'kitchen.screen';

/** True while the screen showing is Cocina. */
export function onKitchenScreen(): boolean {
  return where.destination === KITCHEN_PLACE;
}

/** The idle lock fires: keep where `staffId` was for their next PIN. */
export function holdFor(staffId: string): void {
  held = { staffId, ...where };
}

/** Forget it: a lock the person asked for, another person, "Soy otra persona". */
export function dropHeld(): void {
  held = null;
}

/** The place `staffId` left on an idle lock, or null when it is not them or nothing is held. */
export function heldDestination(staffId: string): string | null {
  return held?.staffId === staffId ? held.destination : null;
}

/** The office page `staffId` was on, or had left, when the idle lock fired. */
export function heldOffice(staffId: string): string | null {
  return held?.staffId === staffId ? held.office : null;
}

/** The open order held for the person who just came back, handed over once. */
export function claimOrder(staffId: string): OrderTarget | null {
  if (held?.staffId !== staffId) return null;
  const order = held.order;
  held = { ...held, order: null };
  return order;
}
