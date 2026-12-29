import type { Page } from './base';

/**
 * TM-2153: the floor and Cocina read the time passed on the server's clock (the facts are
 * stamped on it), so a test that moves the tablet's faked clock to let minutes pass moves the
 * server's answers (`server_time` of every pull) by as much: else the tablet would take the
 * fake minutes for its own clock running ahead and read no time passed. Returns the clock move
 * to use in place of `page.clock.fastForward`.
 */
export async function serverClockFollows(page: Page): Promise<(ms: number) => Promise<void>> {
  let ahead = 0;
  await page.route('**/v1/pos/sync/pull**', async (route) => {
    const response = await route.fetch();
    if (!response.ok()) {
      await route.fulfill({ response });
      return;
    }
    const body = (await response.json()) as { server_time: string };
    body.server_time = new Date(Date.parse(body.server_time) + ahead).toISOString();
    await route.fulfill({ response, json: body });
  });
  return async (ms: number) => {
    ahead += ms;
    await page.clock.fastForward(ms);
  };
}
