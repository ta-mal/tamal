import type { SendResult } from '../../local/orderStore';

/**
 * TM-2116 (proposed, recommended default "recibe-en-pantalla"): a station with no printer on this
 * tablet whose Cocina screen reaches (`screenReaches`: the setting on, the tablet online, a screen
 * seen by the server less than 2 minutes ago) got the ticket on that screen: it goes with the
 * stations that printed, so the waiter is back on Mesas with "enviado a Cocina" and no banner.
 * Only `no_printer`: a printer that failed (no paper, off, open) keeps its banner and Reimprimir,
 * since it is something to fix. The lines were marked sent either way (#1130); nothing changes in
 * what is saved.
 */
export function reachedOnScreen(
  result: SendResult,
  reaches: (stationId: string) => boolean,
): SendResult {
  const onScreen = result.unprinted.filter(
    (u) => u.reason === 'no_printer' && reaches(u.stationId),
  );
  if (onScreen.length === 0) return result;
  return {
    ...result,
    sent: [
      ...result.sent,
      ...onScreen.map((u) => ({ stationName: u.stationName, lines: u.lineIds.length })),
    ],
    unprinted: result.unprinted.filter((u) => !onScreen.includes(u)),
  };
}
