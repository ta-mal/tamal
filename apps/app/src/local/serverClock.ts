/**
 * How far the tablet's clock is from the server's, as the last pull answer said
 * (`server_time`). A hold that the server writes ("pay by QR until 12:10") is read on the
 * server's clock, so a tablet running fast does not close a table under a guest who is still on
 * the payment page (#908). Zero until an answer arrives (a tablet that never synced has nothing
 * better than its own clock).
 */
let offsetMs = 0;

/** Remembers the server's time from an answer that just arrived. */
export function noteServerTime(serverTime: string, tabletNowMs: number = Date.now()): void {
  const server = Date.parse(serverTime);
  // TODO: #935 ignore an offset of more than a few hours (a wrong `server_time`).
  if (!Number.isNaN(server)) offsetMs = server - tabletNowMs;
}

/** The tablet's reading of the clock, put on the server's clock. */
export function onServerClock(tabletMs: number): number {
  return tabletMs + offsetMs;
}

export function resetServerClock(): void {
  offsetMs = 0;
}
