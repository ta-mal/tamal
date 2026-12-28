/**
 * #1798 (proposed, recommended default "seguir-vendiendo"): the words a tablet says while its
 * clock is too far off the server's for the PIN session to get its token. The person keeps
 * selling; Ventas de hoy, Hoy trabajan and the back office wait for the clock.
 */
export const CLOCK_ES = {
  /** On the lock screen, when the clock was put right: the session stamped on the wrong one is done. */
  fixed: 'La hora ya está bien. Escribe tu PIN de nuevo para abrir todas las pantallas.',
  body: 'Corrígela en Ajustes > Fecha y hora. Mientras tanto puedes vender, pero algunas pantallas no abren.',
} as const;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * "La hora de esta tablet está mal (adelantada 30 h)." `offsetMs` is the server's clock less the
 * tablet's: negative when the tablet runs ahead. Whole hours from one hour on, minutes below.
 */
export function clockNoteTitle(offsetMs: number): string {
  const way = offsetMs < 0 ? 'adelantada' : 'atrasada';
  const size = Math.abs(offsetMs);
  const amount =
    size >= HOUR
      ? `${String(Math.round(size / HOUR))} h`
      : `${String(Math.round(size / MINUTE))} min`;
  return `La hora de esta tablet está mal (${way} ${amount}).`;
}
