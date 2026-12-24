import { randomUUID } from 'node:crypto';
import { test } from './base';

/**
 * #1478: a route handler still reading the real answer when the test's steps are done does not
 * fail the test. The tablet pulls every 5 s, so a spec that rewrites the pull (or any answer the
 * screen may ask for again) can end while its handler is between `route.fetch()` and `.json()`;
 * the closing context then disposes that answer. Here the handler keeps reading its answer until
 * the context closing at the end of the test takes it away, so it always throws then: with
 * `test` from '@playwright/test' this test fails with "Response has been disposed".
 */
test('a route still reading its answer when the test ends does not fail the test', async ({
  page,
}) => {
  const id = randomUUID();
  let fetched = (): void => undefined;
  const reading = new Promise<void>((done) => {
    fetched = done;
  });
  await page.route(
    (url) => url.searchParams.get('teardown') === id,
    async (route) => {
      const response = await route.fetch();
      fetched();
      for (;;) {
        await response.body();
        await new Promise((done) => setTimeout(done, 1));
      }
    },
  );
  await page.goto('/v1/health');
  await page.evaluate((url) => void fetch(url), `/v1/health?teardown=${id}`);
  await reading;
});
