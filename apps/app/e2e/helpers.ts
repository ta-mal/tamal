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
          headers: { 'Content-Type': 'application/json' },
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
 */
export async function giveOwnTable(page: Page): Promise<string> {
  const label = `M${Math.random().toString(36).slice(2, 7)}`;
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

/** Opens the pairing link the way a tablet's camera app would, and pairs. Gives the device id. */
export async function pairByLink(page: Page, code: string = DEMO.pairs): Promise<string> {
  await page.goto(`/p#${code}`);
  // The app's first load on a loaded runner took over 5 s (#1343).
  await expect(page.getByRole('heading', { name: 'Taquería El Güero, Centro' })).toBeVisible({
    timeout: 30_000,
  });
  const paired = page.waitForResponse((r) => r.url().endsWith('/v1/devices/pair') && r.ok());
  await page.getByRole('button', { name: 'Vincular', exact: true }).click();
  const body = (await (await paired).json()) as { device: { id: string } };
  await expect(page.getByRole('heading', { name: '¿Quién eres?' })).toBeVisible();
  return body.device.id;
}

export async function typePin(page: Page, pin: string): Promise<void> {
  for (const d of pin) {
    await page.locator('.pin-key', { hasText: new RegExp(`^${d}$`) }).click();
  }
}

/** Picks a person on the lock screen and types their PIN. */
export async function enter(page: Page, name: string, pin: string): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${name} `) }).click();
  await expect(page.getByText(`Hola, ${name}. Escribe tu PIN.`)).toBeVisible();
  await typePin(page, pin);
}

/**
 * "Bloquear" and the lock screen. A person with open tables is asked first to hand them over
 * (#1245): this answers "Salir así", so the tablet locks as before.
 */
export async function lockTablet(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Bloquear' }).click();
  const leave = page.getByTestId('leave-sheet');
  const lock = page.getByRole('heading', { name: '¿Quién eres?' });
  await expect(leave.or(lock)).toBeVisible();
  if (await leave.isVisible()) await leave.getByRole('button', { name: 'Salir así' }).click();
  await expect(lock).toBeVisible();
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
 * Taps a dish's face (a `.pos-item` button) with Enter: the same click, with no press to time
 * (#1339, #1341). A mouse press held 500 ms is the long press that opens "Marcar agotado", and on
 * a loaded runner a plain `click()` was seen held that long (run 50935878321). Use it wherever a
 * test taps a dish to add it; only a test of the long press itself presses the pointer.
 */
export async function tapDish(face: Locator): Promise<void> {
  await face.press('Enter');
}
