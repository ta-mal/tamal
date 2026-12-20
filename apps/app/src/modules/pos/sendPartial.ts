/** A station whose dishes were saved as sent although no ticket came out. */
export interface UnprintedStation {
  stationId: string;
  stationName: string;
  reason: string;
  lineIds: string[];
}

/** What a failed `sendOrder` had already done at the other stations before the save failed. */
export interface PartialSend {
  /** The stations whose ticket came out and was saved. */
  sent: string[];
  /** The stations whose printer failed (`timeout`: it may be on paper); their lines are unsent. */
  failed: UnprintedStation[];
  /** The stations saved as sent without a ticket. */
  unprinted: UnprintedStation[];
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);

/**
 * #1148: `sendOrder` saves station by station, so when one save fails the error carries what the
 * other stations already did (`partial`). Whoever shows the error must still tell the kitchen
 * about the stations sent without a ticket and ask about the tickets that may have come out.
 */
export function partialSend(failure: unknown): PartialSend {
  const partial = (failure as { partial?: Record<string, unknown> } | null)?.partial;
  return {
    sent: list(partial?.sent)
      .map((s) => (s as { stationName?: unknown } | null)?.stationName)
      .filter((name): name is string => typeof name === 'string'),
    failed: list(partial?.failed) as UnprintedStation[],
    unprinted: list(partial?.unprinted) as UnprintedStation[],
  };
}
