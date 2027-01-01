import type { Route } from '@playwright/test';
import { expect, type Page, test } from './base';
import { carta, dishPanel, dishRow, openDish, openMenu, said } from './menu-helpers';
import { makeDishes, OWNER, unique } from './r6-helpers';

/**
 * #2065: a save reaches the server and its answer is lost. The panel never says "guardado", nor
 * closes as if nothing had changed, while the server has something else; it blames nobody; and
 * the list behind ends as the server is.
 */
interface Dish {
  id: string;
  name: string;
  price: number;
  tax_rate: string;
  station_id: string | null;
  is_available: boolean;
  is_active: boolean;
}
const read = async (page: Page, id: string) =>
  (await (await page.request.get(`/v1/menu/items/${id}`, { headers: OWNER })).json()) as Dish;

/** The next write gets in and its answer does not come back. With `reads`, neither do the reads
 * that follow, until `back()`. `writes` are all that were sent. */
async function loseNext(page: Page, method: 'PATCH' | 'POST' | 'DELETE', reads = false) {
  const net = { armed: true, down: false, writes: [] as Record<string, unknown>[] };
  // The mock makes a dish per request; the real API answers a repeated key with the first dish.
  const answers = new Map<string, { status: number; body: string }>();
  await page.route(
    (url) => url.pathname.startsWith('/v1/menu/items'),
    async (route: Route) => {
      const request = route.request();
      if (request.method() === 'GET') {
        return net.down ? route.abort('internetdisconnected') : route.fallback();
      }
      net.writes.push((request.postDataJSON() ?? {}) as Record<string, unknown>);
      const key = (await request.headerValue('idempotency-key')) ?? '';
      const before = answers.get(key);
      if (before !== undefined) {
        return route.fulfill({ ...before, contentType: 'application/json' });
      }
      if (!net.armed || request.method() !== method) return route.fallback();
      net.armed = false;
      const answer = await route.fetch();
      if (key !== '') answers.set(key, { status: answer.status(), body: await answer.text() });
      net.down = reads;
      return route.abort('connectionreset');
    },
  );
  return {
    writes: net.writes,
    back: () => {
      net.down = false;
    },
  };
}

const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const save = (page: Page) => press(page, 'Guardar cambios');
const LOST = 'No llegó la respuesta: puede que sí se haya guardado.';

const FIELDS: {
  field: string;
  change: (page: Page) => Promise<unknown>;
  putBack: (page: Page) => Promise<unknown>;
  key: 'price' | 'tax_rate' | 'station_id' | 'is_available';
}[] = [
  {
    field: 'the price',
    change: (page) => page.getByLabel('Precio con IVA').fill('52.5'),
    putBack: (page) => page.getByLabel('Precio con IVA').fill('45'),
    key: 'price',
  },
  {
    field: 'IVA',
    change: (page) => page.getByLabel('IVA', { exact: true }).selectOption('0.08'),
    putBack: (page) => page.getByLabel('IVA', { exact: true }).selectOption('0.16'),
    key: 'tax_rate',
  },
  {
    field: 'the station',
    change: (page) => page.getByLabel('Estación').selectOption({ label: 'Cocina' }),
    putBack: (page) => page.getByLabel('Estación').selectOption(''),
    key: 'station_id',
  },
  {
    field: '"Agotado"',
    change: (page) => press(page, 'Marcar como agotado'),
    putBack: (page) => press(page, 'Volver a vender'),
    key: 'is_available',
  },
];

for (const { field, change, putBack, key } of FIELDS) {
  test.describe(`a save of ${field} whose answer is lost`, () => {
    test('put back and saved, the server ends with what the form says', async ({ page }) => {
      const name = unique('Perdido');
      const [id = ''] = await makeDishes(page, [name], { tax_rate: '0.16' });
      const before = await read(page, id);
      await openMenu(page);
      await openDish(page, name);
      const net = await loseNext(page, 'PATCH', true);
      await change(page);
      await save(page);
      await expect(page.getByRole('alert')).toContainText(LOST);
      expect((await read(page, id))[key]).not.toEqual(before[key]);
      await putBack(page);
      // With the network still gone it does not say "guardado" nor sends anything blind.
      await save(page);
      await expect(page.getByRole('alert')).toContainText('Sigue sin saberse');
      expect(net.writes).toHaveLength(1);
      net.back();
      await save(page);
      await said(page, key === 'is_available' ? 'se vende otra vez.' : `“${name}” se guardó.`);
      // From the version the lost save left: with the old one the real API answers 409.
      expect(net.writes[1]).toMatchObject({ version: 2 });
      expect((await read(page, id))[key]).toEqual(before[key]);
      await expect(dishRow(page, name)).toContainText('$45.00');
      await expect(dishRow(page, name)).not.toContainText('Agotado');
    });

    test('put back and closed, it says that the save went in', async ({ page }) => {
      const name = unique('Perdido');
      const [id = ''] = await makeDishes(page, [name], { tax_rate: '0.16' });
      const before = await read(page, id);
      await openMenu(page);
      await openDish(page, name);
      await loseNext(page, 'PATCH');
      await change(page);
      await save(page);
      await expect(page.getByRole('alert')).toContainText(LOST);
      await putBack(page);
      await press(page, 'Cerrar');
      await expect(page.getByRole('alert')).toContainText('sí se guardó');
      await save(page);
      await expect(dishPanel(page)).toHaveCount(0);
      expect((await read(page, id))[key]).toEqual(before[key]);
    });

    test('tried again, it is saved, sent once and nobody is blamed', async ({ page }) => {
      const name = unique('Perdido');
      await makeDishes(page, [name], { tax_rate: '0.16' });
      await openMenu(page);
      await openDish(page, name);
      const net = await loseNext(page, 'PATCH');
      await change(page);
      await save(page);
      await expect(page.getByRole('alert')).toContainText(LOST);
      await save(page);
      await said(page, `“${name}” se guardó.`);
      expect(net.writes).toHaveLength(1);
    });
  });
}

test('closed with the network gone, the list ends as the server is', async ({ page }) => {
  const name = unique('Perdido');
  await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  const net = await loseNext(page, 'PATCH', true);
  await page.getByLabel('Precio con IVA').fill('52');
  await save(page);
  await expect(page.getByRole('alert')).toContainText(LOST);
  await page.getByLabel('Precio con IVA').fill('45');
  await press(page, 'Cerrar');
  await expect(page.getByRole('alert')).toContainText('Sigue sin saberse');
  await press(page, 'Cerrar');
  await expect(dishPanel(page)).toHaveCount(0);
  await expect(dishRow(page, name)).toContainText('$45.00');
  net.back();
  await expect(dishRow(page, name)).toContainText('$52.00', { timeout: 15_000 });
});

test('what someone else changed meanwhile is still told, and stands', async ({ page }) => {
  const name = unique('Perdido');
  const [id = ''] = await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await loseNext(page, 'PATCH');
  await page.getByLabel('Precio con IVA').fill('52');
  await save(page);
  await expect(page.getByRole('alert')).toContainText(LOST);
  await page.request.patch(`/v1/menu/items/${id}`, {
    headers: OWNER,
    data: { description: 'Con nopales' },
  });
  await save(page);
  await expect(page.getByRole('alert')).toContainText('Este platillo cambió desde que lo viste.');
  await expect(page.getByLabel('Qué lleva')).toHaveValue('Con nopales');
  await expect(page.getByLabel('Precio con IVA')).toHaveValue('52.00');
});

test('a copy whose answer is lost is one dish, also with its price changed since', async ({
  page,
}) => {
  const name = unique('Perdido');
  await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await press(page, 'Duplicar');
  await loseNext(page, 'POST');
  await press(page, 'Crear platillo');
  await expect(page.getByRole('alert')).toContainText(LOST);
  await page.getByLabel('Precio con IVA').fill('61');
  await press(page, 'Crear platillo');
  await expect(dishPanel(page)).toHaveCount(0);
  await expect(dishRow(page, `${name} (copia)`)).toHaveCount(1);
  await expect(dishRow(page, `${name} (copia)`)).toContainText('$61.00');
  await expect(dishRow(page, name)).toContainText('$45.00');
});

test('a copy whose answer is lost is told on closing', async ({ page }) => {
  const name = unique('Perdido');
  await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await press(page, 'Duplicar');
  await loseNext(page, 'POST');
  await press(page, 'Crear platillo');
  await expect(page.getByRole('alert')).toContainText(LOST);
  await press(page, 'Cerrar');
  await said(page, `“${name} (copia)” quedó en el menú.`);
  await expect(dishRow(page, `${name} (copia)`)).toHaveCount(1);
});

test('an archive whose answer is lost is told on closing, and the dish leaves the list', async ({
  page,
}) => {
  const name = unique('Perdido');
  const [id = ''] = await makeDishes(page, [name]);
  await openMenu(page);
  await openDish(page, name);
  await loseNext(page, 'DELETE');
  await press(page, 'Archivar');
  await press(page, 'Sí, archivar');
  await expect(page.getByRole('alert')).toContainText(LOST);
  await press(page, 'Cerrar');
  await said(page, `“${name}” se archivó.`);
  await expect(dishRow(page, name)).toHaveCount(0);
  expect((await read(page, id)).is_active).toBe(false);
});

for (const width of [320, 360]) {
  test(`nothing leaves its card at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    const name = `${unique('Quesadilla de flor de calabaza')} con quesillo y epazote de la casa`;
    const [id = ''] = await makeDishes(page, [name], { price: 123456789 });
    await page.request.patch(`/v1/menu/items/${id}`, {
      headers: OWNER,
      data: { is_available: false },
    });
    const outside = (selector: string) =>
      page.locator(selector).evaluate((card) => {
        const edge = card.getBoundingClientRect();
        return (
          [...card.querySelectorAll<HTMLElement>('*')]
            // the strip of tabs scrolls inside itself
            .filter((e) => !e.matches('.visually-hidden, .sr-only, option, .slide-tabs *'))
            .filter((e) => {
              const box = e.getBoundingClientRect();
              return box.width > 0 && (box.right > edge.right + 0.5 || box.left < edge.left - 0.5);
            })
            .map((e) => `${e.tagName}.${e.className} ${(e.textContent || '').slice(0, 30)}`)
        );
      });
    await openMenu(page);
    expect(await outside('.pane-main')).toEqual([]);
    await page.getByRole('button', { name: /^Agotados/ }).click();
    await expect(carta(page).getByTestId('menu-out-who').first()).toBeVisible();
    expect(await outside('.carta-page')).toEqual([]);
    await openDish(page, name);
    expect(await outside('.slide-panel-box')).toEqual([]);
    await press(page, 'Archivar');
    expect(await outside('.slide-panel-box')).toEqual([]);
  });
}
