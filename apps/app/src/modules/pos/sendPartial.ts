/** A station whose dishes were saved as sent although no ticket came out. */
export interface UnprintedStation {
  stationId: string;
  stationName: string;
  reason: string;
  lineIds: string[];
}

/**
 * #1148: `sendOrder` saves station by station, so when one save fails the error carries what the
 * other stations already saved (`partial`). The stations listed there were sent without a
 * ticket: whoever shows the error must still tell the kitchen about them.
 */
export function partialUnprinted(failure: unknown): UnprintedStation[] {
  const partial = (failure as { partial?: { unprinted?: unknown } } | null)?.partial;
  return Array.isArray(partial?.unprinted) ? (partial.unprinted as UnprintedStation[]) : [];
}
