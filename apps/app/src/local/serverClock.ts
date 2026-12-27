/**
 * How far the tablet's clock is from the server's, as the last pull answer said
 * (`server_time`). A hold that the server writes ("pay by QR until 12:10") is read on the
 * server's clock, so a tablet running fast does not close a table under a guest who is still on
 * the payment page (#908). Zero until an answer arrives (a tablet that never synced has nothing
 * better than its own clock).
 */
let offsetMs = 0;
const MAX_OFFSET_MS = 3 * 3_600_000;
/** The last offset over the limit that no answer has confirmed yet. */
let doubtful: number | null = null;

/** Remembers the server's time from an answer that just arrived. */
export function noteServerTime(serverTime: string, tabletNowMs: number = Date.now()): void {
  const server = Date.parse(serverTime);
  if (Number.isNaN(server)) return;
  const offset = server - tabletNowMs;
  // An answer hours away from the tablet's own clock is taken only when the answer before it
  // said the same (within the limit): one wrong `server_time` moves nothing, while a tablet whose
  // clock really is hours off (wrong time zone) still reads holds on the server's clock.
  if (Math.abs(offset) > MAX_OFFSET_MS) {
    const agreed = doubtful !== null && Math.abs(offset - doubtful) <= MAX_OFFSET_MS;
    doubtful = offset;
    if (!agreed) return;
  }
  doubtful = null;
  offsetMs = offset;
}

/** The tablet's reading of the clock, put on the server's clock. */
export function onServerClock(tabletMs: number): number {
  return tabletMs + offsetMs;
}

/**
 * #1649: a time the cashier read off the real clock (the server's), as this tablet's own clock
 * reads it: what `pickup_at` carries (the server puts it back on its own from the push's clocks).
 */
export function toTabletClock(serverMs: number): number {
  return serverMs - (onServerClock(0) - 0);
}

export function resetServerClock(): void {
  offsetMs = 0;
  doubtful = null;
}
