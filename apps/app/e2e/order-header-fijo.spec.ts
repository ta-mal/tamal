import { expect, type Page, test } from '@playwright/test';
import {
  enter,
  keepSalesOnTablet,
  leaveOrder,
  orderOpened,
  pairByLink,
  tapDish,
  unfold,
} from './helpers';

/**
 * The order header's buttons while an existing order opens (TM-1346, proposed, recommended
 * default): "Abriendo el pedido…" already shows the back button, the pencil, "Mover o unir" and
 * the cancel button where they will be, so a tap during the load never lands on a button that
 * then moves. The order's read from the tablet's database is held by the test, so the loading
 * frame stays as long as the measuring takes.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

const SIZES = [
  { name: 'phone 360x640', width: 360, height: 640 },
  { name: 'phone 390x667', width: 390, height: 667 },
  { name: 'phone 390x844', width: 390, height: 844 },
  { name: 'tablet 1024x768', width: 1024, height: 768 },
  { name: 'tablet 1280x800', width: 1280, height: 800 },
] as const;

const BUTTONS = {
  back: '.pos-order-head .pos-back-button',
  chip: '.pos-order-head .pos-name-chip',
  transfer: '.pos-order-head .pos-transfer-button:not(.pos-cancel-button)',
  cancel: '.pos-order-head .pos-cancel-button',
} as const;
type Which = keyof typeof BUTTONS;
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxes(page: Page): Promise<Record<Which, Box | null>> {
  const out = {} as Record<Which, Box | null>;
  for (const key of Object.keys(BUTTONS) as Which[]) {
    const button = page.locator(BUTTONS[key]).first();
    out[key] = (await button.count()) === 0 ? null : await button.boundingBox({ timeout: 2_000 });
  }
  return out;
}

/** Holds the tablet's database reads of one order (`readOrder`) until `releaseReads()`. */
async function holdOrderReads(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      holdReads: boolean;
      held: (() => void)[];
      releaseReads: () => void;
    };
    w.holdReads = false;
    w.held = [];
    // TODO: #1348 hold the read by a test hook in the database driver, not by its SQL text.
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called back with its worker
    const original = Worker.prototype.postMessage as (...args: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      const request = message as { op?: string; sql?: string };
      if (
        w.holdReads &&
        request.op === 'query' &&
        typeof request.sql === 'string' &&
        request.sql.includes('FROM pos_order WHERE id = ?')
      ) {
        w.held.push(() => {
          original.call(this, message, ...rest);
        });
        return;
      }
      original.call(this, message, ...rest);
    } as typeof Worker.prototype.postMessage;
    w.releaseReads = () => {
      w.holdReads = false;
      for (const send of w.held.splice(0)) send();
    };
  });
}

for (const size of SIZES) {
  test(`${size.name}: the header's buttons are in their final place while the order opens`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: size.width, height: size.height });
    const dish = unique('Agua');
    const who = unique('Ana');
    const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
    const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
    if (first === undefined) throw new Error('The demo menu has no categories.');
    const made = await page.request.post('/v1/menu/items', {
      headers: OWNER,
      data: { name: dish, category_id: first.id, price: 3500 },
    });
    expect(made.ok()).toBe(true);
    const id = ((await made.json()) as { id: string }).id;
    try {
      await holdOrderReads(page);
      await keepSalesOnTablet(page);
      await pairByLink(page);
      await enter(page, 'Ana', '3333');
      await expect(page.getByRole('heading', { name: 'Hola, Ana' })).toBeVisible();
      await page
        .getByRole('group', { name: 'Pedido sin mesa' })
        .getByRole('button', { name: 'Para llevar' })
        .click();
      await expect(page.getByRole('heading', { name: 'Para llevar' })).toBeVisible();
      await page.getByRole('button', { name: 'Nombre (opcional)' }).click();
      // Typing starts once the sheet's field has the focus (main CI lost the first letters).
      await expect(page.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
      await page.keyboard.type(who);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { name: `${who} · Para llevar` })).toBeVisible();
      const menu = page.getByRole('region', { name: 'Menú', exact: true });
      await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
      await tapDish(menu.getByRole('button', { name: new RegExp(dish) }));
      await leaveOrder(page);

      // Open it again with its read held: this is the loading frame.
      const card = page
        .getByRole('region', { name: 'Sin mesa' })
        .locator('[data-order-id]', { hasText: who });
      await unfold(page, card);
      await card.click();
      await page.evaluate(() => {
        (window as unknown as { holdReads: boolean }).holdReads = true;
      });
      await page.getByRole('button', { name: 'Seguir pedido' }).click();
      await expect(
        page.getByRole('status').filter({ hasText: 'Abriendo el pedido' }),
      ).toBeVisible();
      const loading = await boxes(page);
      const shots = process.env.TAMAL_SHOT_DIR; // to look at the two frames by eye
      if (shots !== undefined) {
        await page.screenshot({ path: `${shots}/${size.width}x${size.height}-loading.png` });
      }
      for (const key of Object.keys(BUTTONS) as Which[]) {
        expect(loading[key], `${key} is drawn from the first frame`).not.toBeNull();
      }
      // A tap on the others before the order is ready does nothing visible (back still leaves).
      for (const key of ['chip', 'transfer', 'cancel'] as const) {
        const box = loading[key];
        if (box === null) continue;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
      await expect(
        page.getByRole('status').filter({ hasText: 'Abriendo el pedido' }),
      ).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await page.evaluate(() => {
        (window as unknown as { releaseReads: () => void }).releaseReads();
      });
      await orderOpened(page);
      await expect(page.getByRole('button', { name: 'Cambiar nombre' })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const opened = await boxes(page);
      if (shots !== undefined) {
        await page.screenshot({ path: `${shots}/${size.width}x${size.height}-opened.png` });
      }
      for (const key of Object.keys(BUTTONS) as Which[]) {
        const before = loading[key];
        const after = opened[key];
        expect(after, `${key} is there once the order is open`).not.toBeNull();
        if (before === null || after === null) continue;
        for (const edge of ['x', 'y', 'width', 'height'] as const) {
          expect(Math.abs(before[edge] - after[edge]), `${key} ${edge} moved`).toBeLessThanOrEqual(
            1,
          );
        }
      }
    } finally {
      await page.request
        .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_active: false } })
        .catch(() => undefined);
    }
  });
}
