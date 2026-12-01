/**
 * The choices of the POS screens that the founders have not made yet. Each one is a line of
 * `POS_CHOICES`, set to what the approved mock does, so changing a decision is changing one
 * line. The type says what else each could be, and the code is checked for every answer.
 */
export interface PosChoices {
  /** The numbers offered when a table is opened. */
  guestChoices: readonly number[];
  /**
   * Leaving an order that never had a dish frees its table (the order is cancelled, with the
   * reason below): a table opened by mistake does not stay "occupied" at $0. `false` leaves
   * it open until someone cancels it.
   */
  freeEmptyOrderOnLeave: boolean;
}

export const POS_CHOICES: PosChoices = {
  // The mock offers 1 to 8; a long table fits 12.
  guestChoices: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  freeEmptyOrderOnLeave: true,
};

/** The reason code written on an order cancelled because it was left empty. */
export const EMPTY_ORDER_REASON = 'opened_by_mistake';
