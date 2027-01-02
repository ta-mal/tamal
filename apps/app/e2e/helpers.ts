import { randomUUID } from 'node:crypto';
import { expect, type Locator, type Page } from '@playwright/test';

/** The mock's fixed pairing tokens (apps/mock-api/README.md). Never valid on a real server. */
export const DEMO = {
  pairs: 'tamal_pair_demo-always-pairs__________________________',
  expired: 'tamal_pair_demo-always-expired________________________',
  used: 'tamal_pair_demo-always-used___________________________',
  taken: 'tamal_pair_demo-always-taken__________________________',
};
export const DEMO_QR = `https://tamal.app/p#${DEMO.pairs}`;

/**
 * The sync chip once a cycle is over: "Al día", "Sin internet…", or, with sales waiting that the
 * push could not hand over (`keepSalesOnTablet`), "No se pudo sincronizar" (TM-1563: "Al día"
 * only with nothing waiting).
 */
export function syncSettled(page: Page): Locator {
  return page
    .getByText('Al día', { exact: true })
    .or(page.getByText(/^Sin internet/))
    .or(page.getByText('No se pudo sincronizar', { exact: true }))
    .first();
}

/**
 * Waits until the sync chip of a tablet that keeps its sales (`keepSalesOnTablet`) has settled on
 * "No se pudo sincronizar", after a sale (#1581). On a phone "Al día" fits beside "Con internet",
 * but "Sincronizando…" and "No se pudo sincronizar" take a second row: as the first push after a
 * sale runs and fails, the floor moves down by a row of chips. A tap on a table that spans that
 * move gets focus but no click (main CI run 51918529394: the "…" of a table never opened its
 * sheet). `syncSettled` is not enough here: "Al día" stays up for a second into the cycle.
 */
export async function keptSalesSettled(page: Page): Promise<void> {
  await expect(page.getByText('No se pudo sincronizar', { exact: true })).toBeVisible();
}

/**
 * Keeps what this test's tablet sells on the tablet: its push gets a server failure, so the
 * orders wait in its outbox and the sync engine goes on pulling (#143). Every browser's tests
 * share one mock with no reset, and an order that reached it would take its table for every
 * later test. Only a test that checks what reaches the server lets the push through, on a table
 * no other test uses.
 *
 * The page's own `fetch` answers the push, so the request never leaves the page. `page.route`
 * (and `context.route`) cannot hold it: Firefox sends a request that starts while the test's
 * context is closing straight to the server, past every route (#759). Call it before the page
 * loads the app. A test that later cuts the network with a route still gets this 500 for the
 * push, not a network failure: the page answers it before any route sees it.
 *
 * The failure says `Retry-After: 0` (#1724). Without it the sync engine waits longer after each
 * failed push (2 s, 4 s, 8 s... up to 2 minutes): a test that waits for what the tablet pushes
 * next (a correction, a payment) would wait on that pause, and the pause it hits depends on how
 * many pushes failed before, so on how fast the runner is. With it the tablet tries again at
 * every poll (5 s), as it does with nothing failing.
 */
export async function keepSalesOnTablet(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url, window.location.href).pathname !== '/v1/pos/sync/push') {
        return send(input, init);
      }
      // A failure of the server's own, not `unavailable` (503): that one reads as no network,
      // which ends each cycle before its pull and shows "Sin conexión".
      const error = { code: 'internal', message: 'e2e', message_es: 'e2e', details: [] };
      return Promise.resolve(
        new Response(JSON.stringify({ error }), {
          status: 500,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '0' },
        }),
      );
    };
  });
}

/**
 * A Salón table that exists only for this test's tablet, and its label (#775). The mock never
 * resets and its floor is fixed, so a spec that sold on "Salón 5" shared that table with every
 * other test that did: one order that ever reached the mock took it for all of them. Here the
 * tablet's download (`/v1/pos/snapshot`) gets one more table with a new id and a label no other
 * test has, so nothing another test leaves in the mock can occupy it, and what this test sells
 * can occupy no one else's. The page's own `fetch` adds it, like `keepSalesOnTablet`, so a
 * closing context cannot skip it (#759). Call it before the page loads the app, once per test.
 * A fresh tablet is already its own: pairing with the demo code makes a new device each time.
 * A layout check may pass its own `label` so the name it measures is the same width every run
 * (the table's id is new either way, so it is still this test's alone).
 */
export async function giveOwnTable(page: Page, label?: string): Promise<string> {
  label ??= `M${Math.random().toString(36).slice(2, 7)}`;
  // The id is made here, once: a second snapshot (after a `reset_required` or a `snapshot_due`)
  // must give the same table, or the test's open order would end up on a table the tablet lost.
  const id = randomUUID();
  await page.addInitScript(
    (own) => {
      const send = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const response = await send(input, init);
        const url = input instanceof Request ? input.url : String(input);
        if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
          return response;
        }
        if (!response.ok) return response;
        const body = (await response.clone().json()) as {
          areas: { id: string }[];
          tables: Record<string, unknown>[];
        };
        const [area] = body.areas;
        if (area === undefined) return response;
        body.tables.push({
          id: own.id,
          area_id: area.id,
          label: own.label,
          seats: 4,
          sort_order: 1000,
          is_active: true,
          version: 1,
        });
        return new Response(JSON.stringify(body), {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      };
    },
    { id, label },
  );
  return label;
}

/**
 * `TAMAL_E2E_SLOW_DB=<ms>` makes every call to the tablet's database worker take that long more:
 * a slow disk or a loaded runner on demand (#1362). A wait that holds on a database that answers
 * late and fails with it is a guess at how long the write takes, not a wait for the write. Never
 * set in CI. A spec that is about the order of two answers passes `slow` itself: `ms` for only
 * the worker's `ops` ("query" is a read, "batch" a write), so the order never depends on the runner.
 */
export interface SlowDatabase {
  ms: number;
  ops?: readonly string[];
}

async function slowDatabase(page: Page, slow?: SlowDatabase): Promise<void> {
  const delay = slow?.ms ?? Number(process.env.TAMAL_E2E_SLOW_DB ?? '0');
  if (!(delay > 0)) return;
  await page.addInitScript(
    ({ ms, ops }) => {
      const send = Object.getOwnPropertyDescriptor(Worker.prototype, 'postMessage')?.value as (
        this: Worker,
        ...args: unknown[]
      ) => void;
      Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
        const op = (args[0] as { op?: string } | undefined)?.op ?? '';
        const wait = ops === undefined || ops.includes(op) ? ms : 0;
        setTimeout(() => {
          send.apply(this, args);
        }, wait);
      };
    },
    { ms: delay, ops: slow?.ops },
  );
}

/** Opens the pairing link the way a tablet's camera app would, and pairs. Gives the device id. */
export async function pairByLink(
  page: Page,
  code: string = DEMO.pairs,
  slow?: SlowDatabase,
): Promise<string> {
  await slowDatabase(page, slow);
  await page.goto(`/p#${code}`);
  // The app's first load on a loaded runner took over 5 s (#1343).
  await expect(page.getByRole('heading', { name: 'Taquería El Güero, Centro' })).toBeVisible({
    timeout: 30_000,
  });
  const paired = page.waitForResponse((r) => r.url().endsWith('/v1/devices/pair') && r.ok());
  await page.getByRole('button', { name: 'Vincular', exact: true }).click();
  const body = (await (await paired).json()) as { device: { id: string } };
  // The tablet's first download runs before the lock screen is drawn (#1345).
  await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible({
    timeout: 30_000,
  });
  return body.device.id;
}

export async function typePin(page: Page, pin: string): Promise<void> {
  for (const d of pin) {
    await page.locator('.pin-key', { hasText: new RegExp(`^${d}$`) }).click();
  }
}

/**
 * Picks a person on the lock screen and types their PIN, and ends on the screen the PIN opens,
 * settled: "Hola, <name>" is drawn and the floor, if it is the person's screen, is not still
 * saying "Cargando las mesas…". Both come from the tablet's own database, which answers late on a
 * loaded runner or with a slow disk (#1362: a 150 ms delay on every database call made the next
 * 5 s `expect` on a table miss). A PIN the tablet turns down never gets there, and a test that
 * holds the first download (`/v1/pos/snapshot`) never sees the floor drawn: pass `{ lands: false }`
 * for them.
 */
export async function enter(
  page: Page,
  name: string,
  pin: string,
  { lands = true }: { lands?: boolean } = {},
): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${name} `) }).click();
  await expect(page.getByText(`Hola, ${name}. Escribe tu PIN.`)).toBeVisible();
  await typePin(page, pin);
  if (!lands) return;
  await expect(page.getByRole('heading', { name: `Hola, ${name}` })).toBeVisible({
    timeout: 30_000,
  });
  // A tablet's first download shows "Cargando las mesas…", or "Esta tablet aún no tiene las
  // mesas" while it syncs, and both end when the floor is drawn. A person whose screen is not
  // the floor (the kitchen) has no "Mesas" region and is done.
  const onFloor = await page
    .getByRole('region', { name: 'Mesas', exact: true })
    .waitFor({ timeout: 5_000 })
    .then(
      () => true,
      () => false,
    );
  // A tablet with no network (a test cut it) may never get its tables: it says so instead.
  if (onFloor) {
    await expect(
      page
        .getByRole('group', { name: 'Áreas' })
        .or(page.getByText(/^Sin internet/))
        .first(),
    ).toBeVisible({ timeout: 30_000 });
    // TM-1549: the floor is drawn from the tablet's own database before its first pull ends, and
    // that pull takes away what the floor showed (a takeout another test left on the shared mock
    // shows in "Sin mesa", above the areas, until the pull says it is gone), so every table moves
    // up while "Sincronizando…" shows. A tap in that moment presses a tile and releases on the
    // one that moved under the pointer: lost, and the step still passes. The floor is settled
    // when the first pull is over. TM-1563: with sales the server has not confirmed (a test that
    // keeps them on the tablet), the chip says the push failed instead of "Al día".
    await expect(syncSettled(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Sincronizando…')).toHaveCount(0);
  }
}

/**
 * A card of a strip that folds: "Sin mesa" shows two cards and "Ver todos (N)" opens the rest
 * (#1300), so a takeout other tests left on the shared mock can push this test's card out of
 * sight. Unfolds the strip if the card is not drawn, and leaves the card visible.
 */
export async function unfold(_page: Page, card: Locator): Promise<void> {
  await card.first().waitFor({ state: 'attached' });
  if (!(await card.first().isVisible())) {
    // The card's own strip's button: "Para llevar" (#1817) folds the same way.
    await card
      .first()
      .locator('xpath=ancestor::section[1]')
      .getByRole('button', { name: /^Ver todos/ })
      .click();
  }
  await expect(card.first()).toBeVisible();
}

/**
 * This test's own card in "Cuentas cerradas", by its folio: the shared mock brings other tests'
 * closed checks to this floor too, and the list is by closing time.
 */
export function closedCheck(page: Page, folio: string): Locator {
  return page.getByTestId('closed-checks').locator('.pos-card', {
    has: page.locator('.pos-folio', { hasText: new RegExp(`^${folio}$`) }),
  });
}

/**
 * #1817 "para-llevar-en-mesas": a take-out paid before pickup waits on Mesas' "Para llevar" row
 * until "Entregar"; only then is it in "Cuentas cerradas". From Mesas, taps Entregar on the bag
 * that shows `text` (its name or folio), so the shared mock keeps no bag of this test waiting on
 * other tests' floors, and waits for the bag to leave the row.
 */
export async function handOutPaid(page: Page, text: string | RegExp): Promise<void> {
  const bag = page.getByTestId('pickup-row').locator('li.pos-pickup', { hasText: text });
  await tapInBag(page, bag, 'pickup-hand-out');
  await expect(bag).toHaveCount(0);
}

/**
 * Taps a button of a bag on "Para llevar" (`pickup-card`, `pickup-add`, `pickup-hand-out`). The
 * row shows one bag and re-sorts (Listo first, then the newest) as other tests' bags arrive, so a
 * bag drawn now may be folded a moment later: "Ver todos" is opened whenever it is there, and the
 * open and the tap are tried again until the tap lands.
 */
export async function tapInBag(page: Page, bag: Locator, button: string): Promise<void> {
  await bag.first().waitFor({ state: 'attached' });
  await expect(async () => {
    const all = page.getByTestId('pickup-all');
    if ((await all.count()) > 0 && (await all.getAttribute('aria-expanded')) !== 'true') {
      await all.click({ timeout: 2_000 });
    }
    await bag.first().getByTestId(button).click({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

/**
 * "Bloquear" and the lock screen: one tap, always (TM-2046). The lock then waits for the same
 * person's PIN (their place is kept), so by default this taps "Soy otra persona" to get the
 * name list the callers sign in from; `sameUser` stays on that PIN screen.
 */
export async function lockTablet(page: Page, { sameUser = false } = {}): Promise<void> {
  await page.getByRole('button', { name: 'Bloquear' }).click();
  const other = page.getByRole('button', { name: 'Soy otra persona' });
  const heading = page.getByRole('heading', { name: '¿Quién eres?' });
  if (sameUser) {
    await expect(other).toBeVisible();
    return;
  }
  await expect(heading).toBeVisible();
  // The person's own PIN screen has "Soy otra persona"; a tablet whose list no longer holds them
  // (#1768) shows the names straight away.
  const waiting = await other.waitFor({ state: 'visible', timeout: 5_000 }).then(
    () => true,
    () => false,
  );
  if (waiting) await other.click();
  await expect(heading).toBeVisible();
}

/**
 * Back to Mesas from an order. With dishes nobody sent the screen asks once (design 5.3,
 * #1038): this answers "Dejar sin enviar", so the dishes stay as they were.
 */
export async function leaveOrder(page: Page): Promise<void> {
  const back = page.getByRole('button', { name: 'Volver a las mesas' });
  await back.first().click();
  const keep = page.getByRole('button', { name: 'Dejar sin enviar' });
  // A tap while the order is still opening ("Abriendo el pedido…") is kept, and the question is
  // drawn only once the screen has loaded, so a single look can miss it on a slow machine
  // (#1269): wait for it, or for the order screen (and its back button) to be gone.
  await expect(async () => {
    if (await keep.isVisible()) {
      // The question closes by itself when the last dish goes out (#1330): a click on it that
      // finds it gone is retried here, not waited on for the whole window.
      await keep.click({ timeout: 1_000 });
      return;
    }
    await expect(back).toHaveCount(0, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
}

/**
 * Closes a sheet with its "Cerrar" button and ends with the sheet gone. A sheet that redraws as
 * its content lands (the receipt's outcome, the bill's lines) can take the click: the press lands
 * on one element and the release on its replacement, and the sheet stays open with "Cerrar"
 * focused (seen in main CI and in a 3-shard Firefox run: the next click on "Volver" was blocked by
 * the open sheet for the whole test limit). The click is made again until the sheet is gone.
 */
export async function closeSheet(dialog: Locator): Promise<void> {
  await expect(async () => {
    if (await dialog.isVisible()) {
      await dialog.getByRole('button', { name: 'Cerrar' }).click({ timeout: 2_000 });
    }
    await expect(dialog).toBeHidden({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

/**
 * Taps a Cobrar button and ends with the pay sheet up. With dishes nobody sent Cobrar asks first
 * (#1194): this answers "Cobrar sin enviar", so the dishes stay as they were.
 */
export async function openPay(page: Page, button: Locator): Promise<void> {
  await button.click();
  const skip = page.getByRole('button', { name: 'Cobrar sin enviar' });
  await expect(skip.or(page.getByRole('dialog', { name: 'Cobrar' }))).toBeVisible();
  if (await skip.isVisible()) await skip.click();
}

/**
 * "Enviar" sends the waiter back to Mesas (design 5.3, #1038): this goes back to the same
 * order through the toast's "Volver a la mesa", for a test that goes on with the order.
 */
export async function backToTable(page: Page): Promise<void> {
  await page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' }).click();
}

/**
 * On a phone the ticket is a bar and the order's lines are in a sheet (#1144, design section 7):
 * this opens it. On a tablet there is no bar, so it does nothing. Call it with lines on the order.
 */
export async function openOrder(page: Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 1280) > 720) return;
  await page.getByRole('button', { name: /^Ver pedido/ }).click();
}

/**
 * Waits until an order that already existed has finished opening (#1341). While the screen says
 * "Abriendo el pedido…" its header already has the back button and the name chip, and they move
 * when the order is drawn (the "Mover o unir" button comes in beside them). On a slow runner a
 * click spans that moment: its press lands on one button and its release on another, and the
 * click is lost. Call it after opening an order from the floor ("Seguir pedido", a table's tile)
 * and before tapping anything in its header.
 */
export async function orderOpened(page: Page): Promise<void> {
  await expect(page.getByRole('status').filter({ hasText: 'Abriendo el pedido' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Menú', exact: true })).toBeVisible();
}

/**
 * Waits until a new order's first dish is saved and the order is drawn (#1491). Until then the
 * header holds only the back button and the name chip; once the order exists its folio, "Mover o
 * unir" and the trash come in and the chip moves to make room. A tap on the chip right after the
 * first dish can span that moment: the press lands on the chip, the release beside it, and the
 * click is lost. Call it after the first dish of a new order and before tapping its header (an
 * order that already existed: `orderOpened`).
 */
export async function firstDishSaved(page: Page): Promise<void> {
  await expect(page.locator('.pos-order-head .pos-folio')).toBeVisible();
}

/**
 * Waits until the "added" notice ("1 × Taco en el pedido · Deshacer") is gone (#1491). While it
 * shows, the order's lines give up a band at the top of their list (#1439); it goes 5 s after the
 * last dish and the lines move up by that band. A tap on a line (its box, its buttons) that spans
 * that moment presses one line and releases on the one that moved under the pointer, and is lost.
 * The notice comes when the dish's save lands, which can be after its line is drawn, so this
 * first waits for the notice of `dish` (the last dish added, less than 5 s before), then for it
 * to go. Call it right after adding that dish and before tapping a line.
 */
export async function addedNoticeGone(page: Page, dish: string): Promise<void> {
  const notice = page.getByTestId('added-toast').locator('.pos-toast');
  await expect(notice).toContainText(dish);
  await expect(notice).toHaveCount(0);
}

/**
 * Waits until the floor's tables are drawn (#1343). "Hola, <name>" shows as soon as the PIN is
 * accepted, but the tables come from the tablet's first download (`/v1/pos/snapshot`), and while
 * it runs the floor says "Cargando las mesas…". On a loaded runner that download took over the
 * 5 s of a plain `expect` (main CI run 51016540671: table 4 not found right after the greeting).
 * The wait is for the areas to be drawn, which is the download's end, not a guess at its length.
 */
export async function floorDrawn(page: Page): Promise<void> {
  await expect(page.getByRole('group', { name: 'Áreas' })).toBeVisible({ timeout: 30_000 });
}

/**
 * TM-2025: waits until the floor is settled, by the app's own word: `data-settled="true"` on
 * `.pos-floor` means no sync cycle is running and the floor is a read of the data as it is now
 * (the next cycle can still start a moment later: `tapTable` covers that).
 * The chip is no signal for this: it shows "Al día" before the first pull has run and says
 * "Sincronizando…" only after a second, so a pull that brings another device's table (and moves
 * every tile) shows nothing. A tap on a tile in that moment presses one tile and releases on the
 * one that moved under the pointer: no click, and the screen never opens (main CI runs
 * 52388773811, 52397163357).
 */
export async function floorSettled(page: Page): Promise<void> {
  await expect(page.locator('.pos-floor[data-settled="true"]')).toBeVisible({ timeout: 30_000 });
}

/**
 * Taps a table's tile once the floor has settled, and checks that the tap did what it should:
 * `opened` is what shows when it did. A pull can still start between the wait and the press (the
 * tablet polls every 5 s); when the tile moved under the pointer, nothing opened, the floor is
 * waited for again and the tile pressed again (up to 3 times). Opening a table twice is harmless.
 * `opened` should be the screen the tap leads to (a heading, a sheet).
 */
export async function tapTable(page: Page, tile: Locator, opened: Locator): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    // A slow screen may have opened after the last wait gave up: the floor is gone, so done.
    if (await opened.isVisible()) return;
    await floorSettled(page);
    await tile.click();
    const done = await opened.waitFor({ timeout: attempt < 3 ? 4_000 : 30_000 }).then(
      () => true,
      () => false,
    );
    if (done) return;
  }
  await expect(opened).toBeVisible();
}

/**
 * Taps a dish's face (a `.pos-item` button) with Enter: the same click, with no press to time
 * (#1339, #1341). Since TM-1346 a mouse press is never a long press, so a plain `click()` is
 * safe too; this stays for the specs that already use it.
 *
 * #1930: a search that finds nothing yet (a dish the tablet has not pulled) offers "Agregar «…»
 * fuera de menú", whose name holds what was typed, so a face found by the dish's name could be
 * that offer. It never is a dish: the tap waits for the dish's own face.
 */
export async function tapDish(face: Locator): Promise<void> {
  await face.and(face.page().locator(':not([data-testid="off-menu-open"])')).press('Enter');
}
