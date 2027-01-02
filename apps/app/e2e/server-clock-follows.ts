import type { Page } from './base';

/** The server's clock as the tablet hears it, moved by the test. */
export interface HeardClock {
  /** From the next answer on, the server's clock reads `ms` later than it is (negative: earlier). */
  move: (ms: number) => void;
  /** How many answers carried the clock as it was last moved. */
  answered: () => number;
}

/**
 * TM-2153: the tablet measures its gap to the server on the times the server sends (`server_time`
 * of every pull, `generated_at` of a snapshot) and stamps what it saves on the server's clock.
 * This moves those times, and only those: the mock's own clock (the PIN session's first token,
 * what it files) stays the real one.
 */
export async function serverClockHeard(page: Page): Promise<HeardClock> {
  let ahead = 0;
  let answered = 0;
  const moved = (iso: string) => new Date(Date.parse(iso) + ahead).toISOString();
  await page.route(/\/v1\/pos\/(sync\/pull|snapshot)(\?|$)/, async (route) => {
    const response = await route.fetch();
    if (!response.ok()) {
      await route.fulfill({ response });
      return;
    }
    const body = (await response.json()) as { server_time?: string; generated_at?: string };
    if (body.server_time !== undefined) body.server_time = moved(body.server_time);
    if (body.generated_at !== undefined) body.generated_at = moved(body.generated_at);
    await route.fulfill({ response, json: body });
    answered += 1;
  });
  return {
    move: (ms) => {
      ahead = ms;
      answered = 0;
    },
    answered: () => answered,
  };
}

/**
 * TM-2153: resolves once a newly paired tablet has heard the server's clock: its first pull of
 * changes leaves only after the snapshot's `generated_at` was taken. Start it before
 * `pairByLink`, await it before the PIN. A PIN typed before the tablet heard the server is
 * stamped on the tablet's own clock, so a gap the test then makes (the server's answers or the
 * tablet's clock moved by hours) locks the tablet for a new PIN ("La tablet tiene la hora mal"),
 * as it should; a slow runner types the PIN that early.
 */
export function serverClockHeardOnPairing(page: Page): Promise<unknown> {
  return page.waitForRequest(
    (request) => {
      const url = new URL(request.url());
      // the staff refresh asks for one change from the start: it sets no clock
      return url.pathname === '/v1/pos/sync/pull' && url.searchParams.get('limit') !== '1';
    },
    { timeout: 60_000 },
  );
}

/**
 * TM-2153: the floor and Cocina read the time passed on the server's clock (the facts are
 * stamped on it), so a test that moves the tablet's faked clock to let minutes pass moves the
 * server's answers by as much: else the tablet would take the fake minutes for its own clock
 * running ahead and read no time passed. Returns the clock move to use in place of
 * `page.clock.fastForward`. Only for a screen that needs no new PIN afterwards: the mock's own
 * clock does not move, so a PIN typed after the move is stamped ahead of it.
 */
export async function serverClockFollows(page: Page): Promise<(ms: number) => Promise<void>> {
  const heard = await serverClockHeard(page);
  let ahead = 0;
  return async (ms: number) => {
    ahead += ms;
    heard.move(ahead);
    await page.clock.fastForward(ms);
  };
}
