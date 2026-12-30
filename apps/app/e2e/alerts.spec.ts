import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from './scoped';
import { animationsEnded, navigation, openTabletAs, signInDemo, openPlace } from './shell-helpers';

/**
 * Alertas (#212), against the mock API, which works them out from its own stock, prices, counts and
 * dish costs, with a storeroom of its own per test (`scoped.ts`): the count of 1 December missed $420
 * of bistec, the suadero rose exactly 20 %, avocado and pineapple are under their minimum, and
 * twelve dishes leave less than their goal.
 */
const list = (page: Page) => page.getByRole('list', { name: 'Alertas pendientes' });
const row = (page: Page, name: string | RegExp) =>
  list(page).getByRole('listitem').filter({ hasText: name });
const panel = (page: Page) => page.getByRole('dialog');
const mark = (page: Page, name: string) =>
  page.getByRole('button', { name: `Marcar como vista: ${name}`, exact: true });
const left = (page: Page) => page.locator('.alerts-left');

async function go(page: Page, place: string): Promise<void> {
  await openPlace(page, place);
}

/**
 * #1515: a notice (sonner) stops its 7 s clock while the pointer is over it. On the phone the sheet's
 * button sits where the notice appears, so the pointer that tapped it rests on the notice; Firefox
 * then fires the "mouse entered" it would not for a pointer that never moved, in CI only some of the
 * time. The notice stays, covers what the test clicks next, and Playwright retries until the time
 * limit. This does what Firefox sometimes does, every time: it tells the page the pointer entered
 * the notice under it. A step that taps a button where the notice will appear moves the pointer off.
 */
async function restingPointerHoversNotices(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let at: [number, number] = [-1, -1];
    document.addEventListener(
      'mousemove',
      (e: MouseEvent) => {
        at = [e.clientX, e.clientY];
      },
      true,
    );
    const told = new WeakSet<Element>(); // Firefox says it once per notice
    // #1520: the page was told "entered" but Firefox sends the matching "left" only when it thought
    // the pointer was on the notice, so a pointer that moved away could leave the notice held
    // forever. Whoever told the page (this, or a test) is answered with the "left" when the pointer
    // is no longer on a notice.
    let entered = false;
    document.addEventListener(
      'mouseover',
      (e: Event) => {
        if (e.target instanceof Element && e.target.closest('[data-sonner-toast]')) entered = true;
      },
      true,
    );
    setInterval(() => {
      const notice = document.elementFromPoint(...at)?.closest('[data-sonner-toast]');
      if (notice && !told.has(notice)) {
        told.add(notice);
        notice.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      } else if (!notice && entered) {
        entered = false;
        document
          .querySelector('[data-sonner-toaster]')
          ?.dispatchEvent(
            new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }),
          );
      }
    }, 100);
  });
}

/** Scrolls the screen so the element sits where the notices appear, as it did on the CI runner. */
async function scrollUnderNotice(page: Page, selector: string): Promise<void> {
  await page.evaluate((s) => {
    const target = document.querySelector(s);
    const main = document.querySelector('main');
    if (target !== null && main !== null) {
      main.scrollTop += target.getBoundingClientRect().top - (innerHeight - 70);
    }
  }, selector);
}

async function openAlerts(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  await go(page, 'Alertas');
  await expect(left(page)).toHaveText('16 pendientes');
}

for (const [device, width, height] of [
  ['laptop', 1280, 850],
  ['phone', 390, 844],
] as const) {
  test.describe(`Alertas (#212), ${device}`, () => {
    test.use({ viewport: { width, height } });

    test('one row says what happened, its figure and why', async ({ page }) => {
      await openAlerts(page);
      await expect(list(page).getByRole('listitem')).toHaveCount(16);
      await expect(list(page).getByRole('listitem').first()).toHaveText(
        /Faltó en el conteo.*Conteo del 1 dic.*Faltaron \$420\.00, sobre todo Bistec de res\./,
      );
      await expect(row(page, 'Subió de precio')).toHaveText(
        /Suadero.*De \$185\.00 a \$222\.00 por kg, 20% más\. Lo lleva Tacos de suadero\./,
      );
      await expect(row(page, 'Aguacate')).toHaveText(/Hay 700 g\. Tu mínimo es 3\skg\./);
      await expect(row(page, 'Torta de pastor')).toHaveText(
        /Margen bajo.*Deja 50%\. Tu meta es 62%\. Con un precio de \$106\.00 llega a su meta\./,
      );
      const axe = await new AxeBuilder({ page }).include('.inventory').analyze();
      expect(axe.violations).toEqual([]);
      const wide = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(wide).toBeLessThanOrEqual(0);
    });

    test('marking one as seen moves the keyboard to the next one, and it can be undone', async ({
      page,
    }) => {
      await openAlerts(page);
      await mark(page, 'Suadero').focus();
      await page.keyboard.press('Enter');
      await expect(left(page)).toHaveText('15 pendientes');
      await expect(mark(page, 'Aguacate Hass')).toBeFocused();
      await page.getByRole('button', { name: 'Deshacer' }).click(); // it is there for 7 s
      await expect(page.getByText('Alerta pendiente otra vez')).toBeVisible();
      await expect(left(page)).toHaveText('16 pendientes');
      await expect(mark(page, 'Suadero')).toBeVisible();
    });

    test('a notice the page was told the pointer entered still leaves when the pointer is elsewhere (#1520)', async ({
      page,
    }) => {
      await restingPointerHoversNotices(page);
      await openAlerts(page);
      await mark(page, 'Suadero').focus();
      await page.keyboard.press('Enter');
      const notice = page.getByText('Alerta marcada como vista');
      await expect(notice).toBeVisible();
      // what Firefox does when its idea of where the pointer is differs from the page's
      await notice.evaluate((el) => {
        el.closest('[data-sonner-toast]')?.dispatchEvent(
          new MouseEvent('mouseover', { bubbles: true }),
        );
      });
      await page.mouse.move(0, 0);
      await expect(notice).toBeHidden({ timeout: 20_000 });
    });

    test('a row opens the detail: the dishes, seen, and the ingredient itself', async ({
      page,
    }) => {
      await restingPointerHoversNotices(page);
      await openAlerts(page);
      await row(page, 'Suadero').getByRole('button').first().click();
      await expect(panel(page).getByRole('heading', { name: 'Suadero' })).toBeVisible();
      await expect(panel(page).getByText('Platillos que lo llevan')).toBeVisible();
      await expect(panel(page).getByRole('listitem')).toHaveText(['Tacos de suadero (orden de 3)']);
      await animationsEnded(page);
      const axe = await new AxeBuilder({ page }).include('dialog[open]').analyze();
      expect(axe.violations).toEqual([]);
      await panel(page).getByRole('button', { name: 'Marcar como vista' }).click();
      await page.mouse.move(0, 0); // off the spot where the notice appears: it would hold it open
      await expect(panel(page)).toBeHidden();
      await expect(mark(page, 'Aguacate Hass')).toBeFocused();

      // TM-1549: the notice comes a moment after the panel goes. A tap on what it covers moves
      // the pointer onto it, which holds it open for good (and Playwright retries the tap
      // forever): wait for the notice, then for it to go with the pointer away, and only then tap.
      const notice = page.getByText('Alerta marcada como vista');
      await expect(notice).toBeVisible();
      await notice.hover(); // what Firefox does on a runner some of the time: forced every time
      await page.mouse.move(0, 0);
      await expect(notice).toBeHidden({ timeout: 20_000 });
      await scrollUnderNotice(page, 'summary');
      await page.getByText('Ya vistas (1)').click();
      await expect(page.getByText('Solo vuelven a avisarte si el problema empeora.')).toBeVisible();
      await page.getByRole('button', { name: /^Suadero/ }).click();
      await expect(panel(page).getByRole('button', { name: 'Marcar como vista' })).toBeHidden();
      await panel(page).getByRole('button', { name: 'Abrir insumo' }).click();
      await expect(panel(page).getByRole('heading', { name: 'Suadero' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Insumos', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      );
      // it is opened once: coming back to Insumos opens nothing
      await page.keyboard.press('Escape');
      await expect(panel(page)).toBeHidden();
      await page.getByRole('button', { name: 'Conteos', exact: true }).click();
      await page.getByRole('button', { name: 'Insumos', exact: true }).click();
      await expect(page.getByRole('list', { name: 'Insumos', exact: true })).toBeVisible();
      await expect(panel(page)).toBeHidden();
    });

    test('a dish opens its recipe and a count opens that count', async ({ page }) => {
      await openAlerts(page);
      await row(page, 'Torta de pastor').getByRole('button').first().click();
      await panel(page).getByRole('button', { name: 'Abrir platillo' }).click();
      await expect(panel(page).getByRole('heading', { name: 'Torta de pastor' })).toBeVisible();
      await page.keyboard.press('Escape');

      await go(page, 'Alertas');
      await row(page, 'Conteo del 1 dic').getByRole('button').first().click();
      await expect(panel(page).getByRole('listitem')).toHaveText([/Bistec de res.*\$420\.00/]);
      await panel(page).getByRole('button', { name: 'Ver conteo' }).click();
      await expect(page.getByText('Faltó $420.00')).toBeVisible();
      await expect(page.getByLabel('Ver el conteo del')).toHaveValue(/.+/);
    });

    test('a seen low stock comes back when nothing is left', async ({ page }) => {
      await openAlerts(page);
      const count = async (kilos: string) => {
        await go(page, 'Inventario');
        await page.getByRole('button', { name: 'Conteos', exact: true }).click();
        await page.getByRole('button', { name: 'Contar', exact: true }).click();
        await page.getByLabel('¿Cuánto hay de Aguacate Hass? En kg').fill(kilos);
        await page.getByRole('button', { name: 'Revisar conteo', exact: true }).click();
        await page.getByRole('button', { name: 'Guardar conteo', exact: true }).click();
        await expect(page.getByText(/^Conteo guardado/).first()).toBeVisible();
        await go(page, 'Alertas');
        await expect(left(page)).toHaveText(/pendientes/);
      };
      await mark(page, 'Aguacate Hass').click();
      await expect(mark(page, 'Aguacate Hass')).toBeHidden();
      await count('0.5');
      await expect(page.getByText('Ya vistas (1)')).toBeVisible();
      await expect(mark(page, 'Aguacate Hass')).toBeHidden();
      await count('0');
      await expect(row(page, 'Aguacate').filter({ hasText: 'Queda poco' })).toHaveText(
        /Hay 0 g\. Tu mínimo es 3\skg\./,
      );
      await expect(page.getByText(/^Ya vistas/)).toBeHidden();
    });
  });
}

test('the navigation says how many wait, and follows what is seen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await signInDemo(page, 'dueño');
  const place = navigation(page).getByRole('button', { name: /^Más/ });
  await expect(place).toHaveAccessibleName('Más 16 pendientes');
  await go(page, 'Alertas');
  await mark(page, 'Suadero').click();
  await expect(place).toHaveAccessibleName('Más 15 pendientes');
});

test('two marked quickly are both seen', async ({ page }) => {
  await page.route('**/ack', async (route) => {
    await new Promise((done) => setTimeout(done, 600));
    await route.continue();
  });
  await openAlerts(page);
  await mark(page, 'Suadero').click();
  await mark(page, 'Aguacate Hass').click();
  await expect(left(page)).toHaveText('14 pendientes');
  await expect(page.getByText('Ya vistas (2)')).toBeVisible();
});

test('Deshacer works after leaving, and after coming back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await openAlerts(page);
  const place = navigation(page).getByRole('button', { name: /^Más/ });
  await mark(page, 'Suadero').click();
  await expect(place).toHaveAccessibleName('Más 15 pendientes');
  const counted = page.waitForResponse((r) => r.url().includes('/v1/alerts?'));
  await go(page, 'Inventario');
  await counted;
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(place).toHaveAccessibleName('Más 16 pendientes');

  await go(page, 'Alertas');
  await mark(page, 'Suadero').click();
  await expect(left(page)).toHaveText('15 pendientes');
  await go(page, 'Inventario');
  await go(page, 'Alertas');
  await expect(left(page)).toHaveText('15 pendientes');
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(left(page)).toHaveText('16 pendientes');
  await expect(place).toHaveAccessibleName('Más 16 pendientes');
});

test('a Deshacer with no answer reads the alerts again', async ({ page }) => {
  await openAlerts(page);
  await mark(page, 'Suadero').click();
  await expect(left(page)).toHaveText('15 pendientes');
  await page.route('**/v1/alerts/*/ack', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(page.getByText(/^No sabemos si se deshizo/)).toBeVisible();
  await expect(left(page)).toHaveText('16 pendientes');
});

test('the list waits for the count of the navigation, or it would miss the last change', async ({
  page,
}) => {
  const seen: string[] = [];
  await page.route('**/v1/alerts?*', async (route) => {
    const what = route.request().url().includes('status=open') ? 'count' : 'list';
    seen.push(what);
    if (what === 'count') await new Promise((done) => setTimeout(done, 500));
    const got = await route.fetch();
    seen.push(`${what} sent on`);
    await route.fulfill({ response: got });
  });
  await openAlerts(page);
  expect(seen).toContain('count');
  expect(seen.indexOf('list')).toBeGreaterThan(seen.lastIndexOf('count sent on'));
});

test('one that got worse while on screen stays, and says so', async ({ page }) => {
  await openAlerts(page);
  // the list on screen is from when the suadero cost $200
  await page.route('**/v1/alerts?*', async (route) => {
    const got = await route.fetch();
    const body = (await got.json()) as { items: { kind: string; level: string; data: object }[] };
    const rise = body.items.find((a) => a.kind === 'price_increase');
    if (rise) Object.assign(rise, { level: '200', data: { ...rise.data, new_unit_price: '0.2' } });
    await route.fulfill({ json: body });
  });
  await go(page, 'Inventario');
  await go(page, 'Alertas');
  await expect(row(page, 'Subió de precio')).toHaveText(/a \$200\.00 por kg/);
  await mark(page, 'Suadero').click();
  await expect(page.getByText('Empeoró hace un momento. Sigue pendiente.')).toBeVisible();
  await expect(row(page, 'Subió de precio')).toHaveText(/a \$222\.00 por kg/);
  await expect(left(page)).toHaveText('16 pendientes');
  await mark(page, 'Suadero').click();
  await expect(left(page)).toHaveText('15 pendientes');
});

test('support reads: nothing to mark, and no recipe to edit', async ({ page }) => {
  await page.route('**/v1/me', async (route) => {
    const me = (await (await route.fetch()).json()) as object;
    const permissions = ['inventory.read', 'costing.read', 'reports.read', 'alerts.read'];
    await route.fulfill({ json: { ...me, role: 'support', permissions } });
  });
  await openAlerts(page);
  await expect(page.getByRole('button', { name: /^Marcar como vista/ })).toHaveCount(0);
  await row(page, 'Torta de pastor').getByRole('button').click();
  await expect(panel(page).getByRole('heading', { name: 'Torta de pastor' })).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'Abrir platillo' })).toHaveCount(0);
});

test('a long name without spaces fits its panel', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const name = 'Paquete_Mantequilla_Rancho_90g';
  await page.route('**/v1/alerts?*', async (route) => {
    const body = (await (await route.fetch()).json()) as { items: { data: { name?: string } }[] };
    for (const a of body.items) if (a.data.name) a.data.name = name;
    await route.fulfill({ json: body });
  });
  await openAlerts(page);
  await row(page, 'Queda poco').first().getByRole('button').first().click();
  const title = panel(page).getByRole('heading', { name });
  await expect(title).toBeVisible();
  expect(
    await panel(page).evaluate((d) =>
      [d, ...d.querySelectorAll('h2, .pos-sheet-head, form')].every(
        (e) => e.scrollWidth <= e.clientWidth + 1,
      ),
    ),
  ).toBe(true);
  await expect(panel(page).getByRole('button', { name: 'Cerrar' })).toBeInViewport({ ratio: 1 });
});

test('loading, a failure with a retry, and nothing pending', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInDemo(page, 'dueño');
  let how: 'fail' | 'empty' = 'fail';
  await page.route('**/v1/alerts?*', async (route) => {
    if (how === 'fail') await route.abort('internetdisconnected');
    else await route.fulfill({ json: { items: [], next_cursor: null } });
  });
  await go(page, 'Alertas');
  await expect(page.getByText('No pudimos cargar las alertas. Revisa tu conexión.')).toBeVisible();
  how = 'empty';
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(page.getByRole('heading', { name: 'No hay alertas pendientes' })).toBeVisible();
  await expect(page.getByText(/^Aquí te avisamos si algo se acaba/)).toBeVisible();
  await expect(page.getByText(/^Ya vistas/)).toBeHidden();
});

test('a PIN sees only what ran low, and marks nothing', async ({ page }) => {
  test.setTimeout(150_000); // the waits can take 30 s each on a loaded runner (#1345)
  await openTabletAs(page, 'Marisol', '1111');
  await go(page, 'Alertas');
  await expect(list(page).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByText('$')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Marcar como vista/ })).toHaveCount(0);
  await row(page, 'Aguacate').getByRole('button').click();
  await expect(panel(page).getByText('Hay 700 g.')).toBeVisible();
  await expect(panel(page).getByRole('button', { name: 'Abrir insumo' })).toHaveCount(0);
});
