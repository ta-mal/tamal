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
  /**
   * What the taps on one dish become before they are sent.
   * - 'grouped': one line that counts them ("3 × Cerveza"), as the mock does. The kitchen
   *   ticket then says 3 once.
   * - 'chronological': a line per tap, in the order they were tapped.
   */
  unsentLines: 'grouped' | 'chronological';
  /**
   * A dish whose option groups can all be skipped is added with one tap, and its options are
   * one more tap away ("Extras y nota" on the message that confirms it). `false` opens the
   * sheet of options for every dish that has any. A dish with a required choice always opens
   * its sheet; a dish with no options is always one tap.
   */
  oneTapWhenOptional: boolean;
  /**
   * Which seat a dish is for, in the sheet of a dish.
   * - 'byGuests': offered when the order says how many guests there are (two or more).
   * - 'off': never asked.
   */
  seats: 'byGuests' | 'off';
  /**
   * The steps that come after this screen and are not built yet: sending to the kitchen
   * (#166), voids and discounts (#168, #169), the bill and payment (#172, #173).
   * - 'announced': their buttons are where the mock has them and say "not in this version".
   * - 'hidden': no buttons at all.
   * A ticket that builds a step replaces its `later(...)` call with the real thing.
   */
  laterSteps: 'announced' | 'hidden';
}

export const POS_CHOICES: PosChoices = {
  // The mock offers 1 to 8; a long table fits 12.
  guestChoices: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  freeEmptyOrderOnLeave: true,
  unsentLines: 'grouped',
  oneTapWhenOptional: true,
  seats: 'byGuests',
  laterSteps: 'announced',
};

/** The reason code written on an order cancelled because it was left empty. */
export const EMPTY_ORDER_REASON = 'opened_by_mistake';

/** The longest note a waiter can write on a dish: it has to fit a kitchen ticket. */
export const NOTE_MAX = 80;

/** The most seats offered for a dish, however many guests the order says. */
export const SEATS_MAX = 12;
