/**
 * #1798 (proposed, recommended default "seguir-vendiendo"): the words a tablet says while its
 * clock is too far off the server's for the PIN session to get its token. The person keeps
 * selling; Ventas de hoy, Hoy trabajan and the back office wait for the clock.
 */
export const CLOCK_ES = {
  /** On the lock screen, when the clock was put right: the session stamped on the wrong one is done. */
  fixed: 'La hora ya está bien. Escribe tu PIN de nuevo para abrir todas las pantallas.',
  /** TM-2153: the PIN was typed before the tablet knew its hour was wrong. */
  learned:
    'La tablet tiene la hora mal. Escribe tu PIN de nuevo para guardar tus ventas con la hora correcta.',
  body: 'Corrígela en Ajustes > Fecha y hora. Mientras tanto puedes vender, pero algunas pantallas no abren.',
  /** TM-2153: the PIN was stamped on the server's clock, so every screen opens; only the hour is wrong. */
  bodyStamped: 'Corrígela en Ajustes > Fecha y hora. Tus ventas se guardan con la hora correcta.',
} as const;

/** The server's first-token window (`FIRST_TOKEN_WITHIN`). */
const FIRST_TOKEN_WITHIN_MS = 5 * 60_000;

/**
 * A clock nearer the server's than this is right; farther, it explains a refused first token.
 * 30 s inside the server's window: the gap the tablet measures falls short of the real one by an
 * answer's travel time, and the session's age grows by the token request's, so a tablet a hair
 * under 5 minutes behind would be refused every time yet read as right, and lock after every PIN
 * (skeptic review r4). Near the line it keeps selling; the server still gives it no token.
 */
export const CLOCK_RIGHT_MS = FIRST_TOKEN_WITHIN_MS - 30_000;

/**
 * How the tablet locks when the PIN is asked for again (`PinAgain`). Only when it was waiting on
 * the clock and the clock is right now does it say so and keep the person's place; anything else
 * (a person given up, a session past its 12 hours on a clock still wrong) locks as before, with
 * the server's or the tablet's own words (skeptic review r1).
 */
export function lockAfterPinAgain(
  waitingOnClock: boolean,
  clockGap: number | null,
  messageEs: string,
): { notice: string; keepPlace: boolean } {
  const right = clockGap !== null && Math.abs(clockGap) <= CLOCK_RIGHT_MS;
  return waitingOnClock && right
    ? { notice: CLOCK_ES.fixed, keepPlace: true }
    : { notice: messageEs, keepPlace: false };
}

/**
 * TM-2153: what the yellow note says. While the first token was refused for the clock
 * (`refusedGap`), the old words; otherwise, while the measured gap is beyond `CLOCK_RIGHT_MS`
 * (the sales are stamped right, the hour is still wrong), the new ones. Null: nothing to say.
 */
export function clockNoteOf(
  refusedGap: number | null,
  measuredGap: number | null,
): { offsetMs: number; refused: boolean } | null {
  if (refusedGap !== null) return { offsetMs: refusedGap, refused: true };
  if (measuredGap !== null && Math.abs(measuredGap) > CLOCK_RIGHT_MS) {
    return { offsetMs: measuredGap, refused: false };
  }
  return null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * "La hora de esta tablet está mal (adelantada 30 h)." `offsetMs` is the server's clock less the
 * tablet's: negative when the tablet runs ahead. Whole hours from one hour on, minutes below.
 */
export function clockNoteTitle(offsetMs: number): string {
  const { way, amount } = clockGapWords(offsetMs);
  return `La hora de esta tablet está mal (${way} ${amount}).`;
}

/** "adelantada" / "atrasada" and "27 h" / "12 min" for a gap (server less tablet). */
export function clockGapWords(offsetMs: number): { way: string; amount: string } {
  const size = Math.abs(offsetMs);
  return {
    way: offsetMs < 0 ? 'adelantada' : 'atrasada',
    amount:
      size >= HOUR
        ? `${String(Math.round(size / HOUR))} h`
        : `${String(Math.round(size / MINUTE))} min`,
  };
}
