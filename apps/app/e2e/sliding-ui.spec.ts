import { AxeBuilder } from '@axe-core/playwright';
import { type Locator } from '@playwright/test';
import { expect, type Page, test } from './base';
import { animationsEnded, navigation, signInDemo } from './shell-helpers';

/**
 * TM-2053: the three moving pieces of the redesign (`SlidePanel`, `SlideTabs`, `GrowBar`) on
 * Finanzas › Gastos y nómina, against the mock API.
 */
async function openExpenses(page: Page): Promise<void> {
  await signInDemo(page, 'dueño');
  const direct = navigation(page).getByRole('button', { name: 'Finanzas', exact: true });
  if ((await direct.count()) > 0) await direct.click();
  else {
    await navigation(page).getByRole('button', { name: 'Más' }).click();
    await page
      .getByRole('dialog', { name: 'Más secciones' })
      .getByRole('button', { name: /^Finanzas/ })
      .click();
  }
  const sections = navigation(page).getByRole('group', { name: 'Secciones de Finanzas' });
  if ((await sections.count()) > 0)
    await sections.getByRole('button', { name: 'Gastos y nómina' }).click();
  else await page.getByRole('button', { name: 'Gastos y nómina' }).click();
  await expect(page.getByRole('list', { name: 'Gastos de este mes' })).toBeVisible();
}

/** The month's expenses, repeated until the page scrolls. */
async function manyExpenses(page: Page): Promise<void> {
  await page.route('**/v1/finance/expenses?*', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: { id: string }[] };
    const items = Array.from({ length: 8 }, (_, n) =>
      body.items.map((e) => ({ ...e, id: `${String(n)}${e.id.slice(1)}` })),
    ).flat();
    await route.fulfill({ response, json: { ...body, items } });
  });
}

const opener = (page: Page) => page.getByRole('button', { name: /Nuevo gasto/ });
const panelOf = (page: Page) => page.getByRole('dialog', { name: 'Nuevo gasto' });
/** The panel on its way out: a picture of it that nobody can touch. */
const leaving = (page: Page) => page.locator('.slide-panel-out');

async function openPanel(page: Page): Promise<Locator> {
  await opener(page).click();
  const panel = panelOf(page);
  await expect(panel).toBeVisible();
  await animationsEnded(page);
  return panel;
}

/** How many times the panel slid out, counted in the page: its 0.28 s are too short to poll. */
async function countExits(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const seen = { exits: 0 };
    (window as unknown as { seen: typeof seen }).seen = seen;
    document.addEventListener('animationstart', (e) => {
      if (e.animationName === 'slide-panel-out') seen.exits += 1;
    });
  });
  return () => page.evaluate(() => (window as unknown as { seen: { exits: number } }).seen.exits);
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['tablet', { width: 1180, height: 820 }],
] as const) {
  test.describe(`at ${name}`, () => {
    test.use({ viewport: size });

    test('C1: Escape, a tap outside and Cerrar slide the panel out and give the focus back', async ({
      page,
    }) => {
      await openExpenses(page);
      const exits = await countExits(page);
      const ways: ((panel: Locator) => Promise<void>)[] = [
        () => page.keyboard.press('Escape'),
        () => page.mouse.click(20, 20),
        (panel) => panel.getByRole('button', { name: 'Cerrar' }).click(),
      ];
      for (const [n, close] of ways.entries()) {
        const panel = await openPanel(page);
        await close(panel);
        await expect(panel).toHaveCount(0);
        await expect(opener(page)).toBeFocused();
        await expect.poll(exits).toBe(n + 1);
        await expect(leaving(page)).toHaveCount(0);
      }
    });

    test('C2: a panel with something typed asks before it closes, and Seguir aquí keeps it', async ({
      page,
    }) => {
      await openExpenses(page);
      const panel = await openPanel(page);
      const five = panel.getByRole('button', { name: '5', exact: true });
      await five.click();
      const question = panel.getByRole('alert');
      const ways: (() => Promise<void>)[] = [
        () => page.keyboard.press('Escape'),
        () => page.mouse.click(20, 20),
        () => panel.getByRole('button', { name: 'Cerrar' }).click(),
      ];
      for (const close of ways) {
        await close();
        await expect(question).toHaveText('¿Salir sin guardar? Se perderá lo que escribiste.');
        await expect(panel.getByRole('button', { name: 'Seguir aquí' })).toBeFocused();
        await panel.getByRole('button', { name: 'Seguir aquí' }).click();
        await expect(question).toHaveCount(0);
        await expect(panel.getByTestId('expense-amount')).toHaveText('$0.05');
      }
      // from a field, a tap outside: the focus comes back to the field
      await panel.getByText('Más detalles').click();
      const note = panel.getByLabel('Nota');
      await note.fill('hielo');
      await page.mouse.click(20, 20);
      await panel.getByRole('button', { name: 'Seguir aquí' }).click();
      await expect(note).toBeFocused();
      // selecting its text and letting go outside the panel closes nothing and asks nothing
      const box = await note.boundingBox();
      if (box === null) throw new Error('note box');
      await page.mouse.move(box.x + 30, box.y + 10);
      await page.mouse.down();
      await page.mouse.move(20, 20, { steps: 4 });
      await page.mouse.up();
      await expect(question).toHaveCount(0);
      // back where the person was, and a burst of Escape never throws the form away
      await five.focus();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(five).toBeFocused();
      for (let n = 0; n < 5; n += 1) await page.keyboard.press('Escape');
      await expect(panel.getByTestId('expense-amount')).toHaveText('$0.05');
      await panel.getByRole('button', { name: 'Salir sin guardar' }).click();
      await expect(panel).toHaveCount(0);
      await expect(opener(page)).toBeFocused();
    });

    test('C3: saving closes the panel and leaves the page where it was', async ({ page }) => {
      await manyExpenses(page);
      await openExpenses(page);
      await page.mouse.move(size.width / 2, size.height / 2);
      await page.mouse.wheel(0, 240);
      const where = () =>
        page.evaluate(() => {
          const moved = [...document.querySelectorAll('*')].find((e) => e.scrollTop > 0);
          return moved?.scrollTop ?? 0;
        });
      await expect.poll(where).toBeGreaterThan(100);
      // by keyboard: a click would first scroll the button into view
      await opener(page).evaluate((b) => {
        b.focus({ preventScroll: true });
      });
      const start = await where();
      await page.keyboard.press('Enter');
      const panel = panelOf(page);
      await panel.getByRole('button', { name: '5', exact: true }).click();
      await panel.getByRole('group', { name: 'Categoría' }).getByRole('button').first().click();
      await panel.getByRole('button', { name: 'Efectivo' }).click();
      const exits = await countExits(page);
      await panel.getByRole('button', { name: 'Guardar' }).click();
      await expect(page.getByText('Gasto guardado')).toBeVisible();
      await expect(panel).toHaveCount(0);
      await expect(leaving(page)).toHaveCount(0);
      await expect.poll(exits).toBe(1);
      expect(await where()).toBe(start);
      await expect(opener(page)).toBeFocused();
    });
  });
}

test('C2: a panel that is saving cannot be closed', async ({ page }) => {
  await openExpenses(page);
  const server: { answer?: () => void } = {};
  const held = new Promise<void>((resolve) => {
    server.answer = resolve;
  });
  await page.route('**/v1/finance/expenses', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.continue();
  });
  const panel = await openPanel(page);
  await panel.getByRole('button', { name: '5', exact: true }).click();
  await panel.getByRole('group', { name: 'Categoría' }).getByRole('button').first().click();
  await panel.getByRole('button', { name: 'Efectivo' }).click();
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.getByRole('button', { name: 'Guardando…' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.click(20, 20);
  await expect(panel).toBeVisible();
  server.answer?.();
  await expect(page.getByText('Gasto guardado')).toBeVisible();
  await expect(panel).toHaveCount(0);
});

const fill = async (panel: Locator) => {
  await panel.getByRole('button', { name: '5', exact: true }).click();
  await panel.getByRole('group', { name: 'Categoría' }).getByRole('button').first().click();
  await panel.getByRole('button', { name: 'Efectivo' }).click();
};
/** One by one: Chrome closes a <dialog> by force when several reach it in a row. */
const escapes = async (page: Page, times: number) => {
  for (let n = 0; n < times; n += 1) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
  }
};

test('C2: Escape again and again loses nothing while it saves, nor after it fails', async ({
  page,
}) => {
  await openExpenses(page);
  const server: { answer?: () => void } = {};
  const held = new Promise<void>((resolve) => {
    server.answer = resolve;
  });
  await page.route('**/v1/finance/expenses', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await held;
    return route.abort();
  });
  const panel = await openPanel(page);
  await fill(panel);
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.getByRole('button', { name: 'Guardando…' })).toBeVisible();
  await escapes(page, 6);
  await expect(panel).toBeVisible();
  server.answer?.();
  await expect(panel.locator('.notice-error')).toBeVisible();
  await escapes(page, 8);
  await expect(panel.getByTestId('expense-amount')).toHaveText('$0.05');
});

test('C2: Escape again and again keeps the form when what had the focus is gone', async ({
  page,
}) => {
  await openExpenses(page);
  const panel = await openPanel(page);
  await fill(panel);
  await panel.getByText('Más detalles').click();
  await panel.getByTestId('receipt-gallery').setInputFiles({
    name: 'a.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgo=', 'base64'),
  });
  await panel.getByRole('button', { name: 'Quitar' }).click();
  await escapes(page, 7);
  await expect(panel.getByRole('alert')).toBeVisible();
  await escapes(page, 1);
  // not on the page behind
  await expect(panel).toBeFocused();
  await expect(panel.getByTestId('expense-amount')).toHaveText('$0.05');
});

test('C2: a panel the browser closes by force comes back and asks', async ({ page }) => {
  await openExpenses(page);
  const panel = await openPanel(page);
  await fill(panel);
  await panel.getByText('Más detalles').click();
  await panel.getByLabel('Nota').fill('hielo');
  await panel.evaluate((dialog) => {
    (dialog as HTMLDialogElement).close();
  });
  await expect(panel.getByRole('alert')).toBeVisible();
  await panel.getByRole('button', { name: 'Seguir aquí' }).click();
  await expect(panel.getByLabel('Nota')).toBeFocused();
  await expect(panel.getByTestId('expense-amount')).toHaveText('$0.05');
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: 'Salir sin guardar' }).click();
  await expect(panel).toHaveCount(0);
  await expect(opener(page)).toBeFocused();
});

test('Escape in a window opened from inside the panel closes only that one', async ({ page }) => {
  await openExpenses(page);
  const panel = await openPanel(page);
  await panel.locator('.slide-panel-body').evaluate((body) => {
    const inner = document.createElement('dialog');
    inner.id = 'inner';
    inner.innerHTML = '<button>Dentro</button>';
    body.append(inner);
    inner.showModal();
  });
  await expect(page.getByRole('button', { name: 'Dentro' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#inner')).toBeHidden();
  await expect(panel).toBeVisible();
});

test('C2: Seguir aquí goes back to Guardar, and the keypad waits for the answer', async ({
  page,
}) => {
  await openExpenses(page);
  const panel = await openPanel(page);
  await fill(panel);
  const save = panel.getByRole('button', { name: 'Guardar', exact: true });
  await save.focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('7');
  await panel.getByRole('button', { name: 'Seguir aquí' }).click();
  await expect(save).toBeFocused();
  await expect(panel.getByTestId('expense-amount')).toHaveText('$0.05');
});

test('C2: an untouched panel does not ask because the business day changed', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-02T04:58:30-06:00') });
  await openExpenses(page);
  await opener(page).click();
  const panel = panelOf(page);
  await expect(panel).toBeVisible();
  await page.clock.runFor(180_000);
  await page.keyboard.press('Escape');
  await page.clock.runFor(1000);
  await expect(panel).toHaveCount(0);
});

test('C1: with the phone turned while it is open, the focus still goes back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openExpenses(page);
  const panel = await openPanel(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await panel.getByRole('button', { name: 'Cerrar' }).click();
  await expect(panel).toHaveCount(0);
  await expect(opener(page)).toBeFocused();
});

test('C5: turning "reduce motion" off does not bring an open panel in again', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openExpenses(page);
  const panel = await openPanel(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(
    await panel.evaluate((d) => [
      getComputedStyle(d).animationName,
      getComputedStyle(d, '::backdrop').animationName,
    ]),
  ).toEqual(['none', 'none']);
});

test('a long category wraps inside the panel', async ({ page }) => {
  const name = 'Mantenimiento y refacciones de equipo de cocina '.repeat(3).slice(0, 120).trim();
  await page.setViewportSize({ width: 360, height: 740 });
  await page.route('**/v1/finance/expense-categories*', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: { name: string }[] };
    await route.fulfill({
      response,
      json: { ...body, items: body.items.map((c, n) => (n === 0 ? { ...c, name } : c)) },
    });
  });
  await openExpenses(page);
  const panel = await openPanel(page);
  if ((await panel.getByRole('button', { name }).count()) === 0)
    await panel.locator('.expense-more').click();
  await panel.getByRole('button', { name }).click();
  const body = panel.locator('.slide-panel-body');
  expect(await body.evaluate((b) => b.scrollWidth - b.clientWidth)).toBe(0);
});

test('on a low screen what gets the focus is never under the amount', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openExpenses(page);
  const panel = await openPanel(page);
  await panel.getByText('Más detalles').focus();
  const hidden: string[] = [];
  for (let n = 0; n < 20; n += 1) {
    await page.keyboard.press('Shift+Tab');
    const under = await panel.evaluate((dialog) => {
      const [at, amount] = [document.activeElement, dialog.querySelector('.expense-amount')];
      if (at === null || amount === null || at.closest('.expense-form') === null) return null;
      const covered = at.getBoundingClientRect().top < amount.getBoundingClientRect().bottom - 1;
      return covered ? at.textContent : null;
    });
    if (under !== null) hidden.push(under);
  }
  expect(hidden).toEqual([]);
});

test('the chosen tab stays in view when the window gets narrow', async ({ page }) => {
  await openExpenses(page);
  await tab(page, 'Terminales').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(tab(page, 'Terminales')).toBeInViewport({ ratio: 1 });
});

test('with forced colors the chosen tab still has its mark', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await openExpenses(page);
  const color = (name: string) =>
    tab(page, name)
      .locator('.slide-tabs-mark')
      .evaluate((m) => [getComputedStyle(m).backgroundColor, getComputedStyle(m).opacity]);
  const canvas = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect((await color('Gastos'))[0]).not.toBe(canvas);
  expect((await color('Gastos'))[1]).toBe('1');
  expect((await color('Nómina'))[1]).toBe('0');
});

test('a panel closed and opened again at once is one panel', async ({ page }) => {
  await openExpenses(page);
  const panel = await openPanel(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  await expect(leaving(page)).toHaveCount(0);
  await expect(page.locator('.slide-panel')).toHaveCount(1);
  await panel.getByRole('button', { name: '5', exact: true }).click();
  await expect(panel.getByTestId('expense-amount')).toHaveText('$0.05');
});

const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });

interface Frame {
  /** Left edge of the mark, and of what is under the tabs, from the left of the strip. */
  mark: number;
  pane: number;
  panes: number;
  /** How far the views paint below their card. */
  spill: number;
}

/** Does `act` in the page and writes down every frame of the next 0.7 s. */
async function film(page: Page, act: () => Promise<void>): Promise<Frame[]> {
  await page.evaluate(() => {
    const frames: Frame[] = [];
    (window as unknown as { frames: Frame[] }).frames = frames;
    const host = document.querySelector('.slide-tabs-host');
    const x = (e: Element | null | undefined) => e?.getBoundingClientRect().left ?? NaN;
    const shoot = () => {
      const panes = [...(host?.querySelectorAll('.slide-tabs-pane') ?? [])];
      frames.push({
        mark:
          x(document.querySelector('[role=tab][aria-selected=true] .slide-tabs-mark')) -
          x(document.querySelector('[role=tab]')),
        pane: x(panes.find((p) => !p.hasAttribute('inert'))) - x(host),
        panes: panes.length,
        spill:
          host === null || getComputedStyle(host).overflowY === 'clip'
            ? 0
            : Math.max(...panes.map((p) => p.getBoundingClientRect().bottom)) -
              host.getBoundingClientRect().bottom,
      });
      requestAnimationFrame(shoot);
    };
    requestAnimationFrame(shoot);
  });
  await act();
  await page.waitForTimeout(700);
  return page.evaluate(() => (window as unknown as { frames: Frame[] }).frames);
}

/** The chosen tab is the only one, its mark is under it and one view is on screen, at rest. */
async function expectSettled(page: Page, name: string): Promise<void> {
  await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[role=tab][aria-selected=true]')).toHaveCount(1);
  await animationsEnded(page);
  await expect(page.locator('.slide-tabs-pane')).toHaveCount(1);
  const at = await page.evaluate(() => {
    const box = (q: string) => document.querySelector(q)?.getBoundingClientRect();
    const [chosen, mark] = [
      box('[role=tab][aria-selected=true]'),
      box('[role=tab][aria-selected=true] .slide-tabs-mark'),
    ];
    const [host, pane] = [box('.slide-tabs-host'), box('.slide-tabs-pane')];
    return {
      mark: Math.abs((mark?.left ?? 0) - (chosen?.left ?? 99)),
      width: Math.abs((mark?.width ?? 0) - (chosen?.width ?? 99)),
      pane: Math.abs((pane?.left ?? 0) - (host?.left ?? 99)),
    };
  });
  expect(at.mark).toBeLessThan(1);
  expect(at.width).toBeLessThan(1);
  expect(at.pane).toBeLessThan(1);
}

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['tablet', { width: 1180, height: 820 }],
] as const) {
  test.describe(`tabs at ${name}`, () => {
    test.use({ viewport: size, hasTouch: true });

    test('C4: with a finger or the arrows the mark travels and the view slides to that side', async ({
      page,
    }) => {
      await openExpenses(page);
      const url = page.url();
      await animationsEnded(page);
      const right = await film(page, () => tab(page, 'Nómina').tap());
      // the view comes in from the right, the mark leaves from the first tab
      expect(Math.max(...right.map((f) => f.pane))).toBeGreaterThan(size.width * 0.2);
      expect(Math.min(...right.map((f) => f.pane))).toBeGreaterThan(-1);
      expect(new Set(right.map((f) => Math.round(f.mark))).size).toBeGreaterThan(4);
      expect(Math.max(...right.map((f) => f.panes))).toBe(2);
      expect(Math.max(...right.map((f) => f.spill))).toBeLessThan(1);
      await expectSettled(page, 'Nómina');
      await expect(page.getByRole('tabpanel', { name: 'Nómina' })).toBeVisible();

      const left = await film(page, () => page.keyboard.press('ArrowLeft'));
      expect(Math.min(...left.map((f) => f.pane))).toBeLessThan(-size.width * 0.2);
      expect(Math.max(...left.map((f) => f.pane))).toBeLessThan(1);
      await expectSettled(page, 'Costos fijos');
      // the focus follows the arrows: that is what a screen reader says
      await expect(tab(page, 'Costos fijos')).toBeFocused();
      await page.keyboard.press('End');
      await expectSettled(page, 'Terminales');
      await expect(tab(page, 'Terminales')).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('ArrowRight');
      await expectSettled(page, 'Gastos');
      // with Alt it is the browser's: Back, not another tab
      await tab(page, 'Gastos').dispatchEvent('keydown', { key: 'ArrowRight', altKey: true });
      await expectSettled(page, 'Gastos');
      expect(page.url()).toBe(url);
    });

    test('C6: quick taps end on the last one, with nothing on top of it', async ({ page }) => {
      await openExpenses(page);
      await animationsEnded(page);
      const frames = await film(page, async () => {
        for (const name of ['Costos fijos', 'Nómina', 'Gastos', 'Nómina', 'Costos fijos'])
          await tab(page, name).evaluate((b) => {
            (b as HTMLButtonElement).click();
            return new Promise((r) => setTimeout(r, 70));
          });
      });
      expect(Math.max(...frames.map((f) => f.panes))).toBe(2);
      await expectSettled(page, 'Costos fijos');
      await expect(page.getByRole('list', { name: /^Costos fijos/ })).toBeVisible();
      await expect(page.getByRole('list', { name: 'Gastos de este mes' })).toHaveCount(0);
    });
  });
}

test('C4: the mark of a choice travels too', async ({ page }) => {
  await openExpenses(page);
  const panel = await openPanel(page);
  const methods = panel.getByRole('group', { name: 'Forma de pago' });
  await expect(methods.locator('[aria-pressed=true]')).toHaveCount(0);
  await methods.getByRole('button', { name: 'Efectivo' }).click();
  await methods.getByRole('button', { name: 'Transferencia' }).click();
  const moving = await methods
    .locator('[aria-pressed=true] .slide-tabs-mark')
    .evaluate((m) => m.getAnimations().length);
  expect(moving).toBe(1);
  await expect(methods.getByRole('button', { name: 'Transferencia' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(methods.locator('[aria-pressed=true]')).toHaveCount(1);
});

/** Writes down, frame by frame from before the app loads, how wide each part of the bar is. */
async function filmBar(page: Page): Promise<{
  widths: () => Promise<Record<string, number[]>>;
  again: () => Promise<void>;
}> {
  await page.addInitScript(() => {
    const kept = window as unknown as { widths: Record<string, number[]> };
    kept.widths = {};
    const look = () => {
      document
        .querySelectorAll<HTMLElement>('.slide-tabs-pane:not([inert]) .grow-bar-part')
        .forEach((part) => {
          (kept.widths[part.style.background] ??= []).push(part.getBoundingClientRect().width);
        });
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  return {
    widths: () =>
      page.evaluate(() => (window as unknown as { widths: Record<string, number[]> }).widths),
    again: () =>
      page.evaluate(() => {
        (window as unknown as { widths: Record<string, number[]> }).widths = {};
      }),
  };
}

const different = (widths: number[] | undefined) =>
  new Set((widths ?? []).map((w) => Math.round(w))).size;
// More than two widths is a size in between: a busy machine draws few of them (Firefox in CI: 4).
/** It started small: a busy machine draws the first frame some way into the growth. */
const startsSmall = (widths: number[] | undefined) => {
  expect(widths?.[0]).toBeLessThan((widths?.at(-1) ?? 0) / 2);
};
const SUPPLIES = 'var(--palette-rosa)'; // "Insumos varios", the demo's one expense of the month
const REPAIRS = 'var(--palette-celeste)'; // "Mantenimiento", new when it is saved here

test('the bar grows from zero, stays still under a panel and moves to a new value', async ({
  page,
}) => {
  const bar = await filmBar(page);
  await openExpenses(page);
  // it starts when the bar is seen, a moment after the list
  const last = async (part: string) => (await bar.widths())[part]?.at(-1) ?? 0;
  await expect.poll(() => last(SUPPLIES)).toBeGreaterThan(100);
  await animationsEnded(page);
  const born = (await bar.widths())[SUPPLIES] ?? [];
  startsSmall(born);
  expect(different(born)).toBeGreaterThan(2);
  const full = born.at(-1) ?? 0;
  expect(full).toBeGreaterThan(100);

  await bar.again();
  const panel = await openPanel(page);
  await panel.getByRole('button', { name: 'Cerrar' }).click();
  await expect(leaving(page)).toHaveCount(0);
  expect(different((await bar.widths())[SUPPLIES])).toBe(1);

  // a new category, larger than the one there was
  await openPanel(page);
  for (const d of ['9', '0', '0', '0', '0'])
    await panel.getByRole('button', { name: d, exact: true }).click();
  await panel.getByRole('button', { name: 'Mantenimiento' }).click();
  await panel.getByRole('button', { name: 'Efectivo' }).click();
  await bar.again();
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.locator('.grow-bar-part.is-some')).toHaveCount(2);
  await expect.poll(() => last(REPAIRS)).toBeGreaterThan(100);
  await animationsEnded(page);
  const moved = await bar.widths();
  // the new part grows from zero; the other goes from where it was, with no jump
  startsSmall(moved[REPAIRS]);
  expect(different(moved[REPAIRS])).toBeGreaterThan(2);
  expect(moved[SUPPLIES]?.[0]).toBeCloseTo(full, 0);
  expect(different(moved[SUPPLIES])).toBeGreaterThan(2);
  expect(moved[SUPPLIES]?.at(-1)).toBeLessThan(full);
});

test('C5: with less motion everything is there at once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const bar = await filmBar(page);
  await openExpenses(page);
  /** What moves for longer than a frame, right after `click`. */
  const moving = (target: Locator) =>
    target.evaluate(async (b) => {
      (b as HTMLButtonElement).focus();
      (b as HTMLButtonElement).click();
      const longest = [0];
      for (let n = 0; n < 6; n += 1) {
        await new Promise(requestAnimationFrame);
        longest.push(
          ...document
            .getAnimations()
            .map((a) => a.effect)
            .filter((e) => e instanceof KeyframeEffect)
            .filter(
              (e) =>
                e.target?.closest(
                  '.slide-panel, .slide-panel-out, .slide-tabs, .slide-tabs-host, .grow-bar',
                ) != null,
            )
            .map((e) => Number(e.getComputedTiming().duration)),
        );
      }
      return {
        longest: Math.max(...longest),
        pictures: document.querySelectorAll('.slide-panel-out, .slide-tabs-pane[inert]').length,
      };
    });
  const still = (what: { longest: number; pictures: number }) => {
    expect(what.longest).toBeLessThan(1);
    expect(what.pictures).toBe(0);
  };
  await page.waitForTimeout(300);
  // one width from its first frame on
  expect(different((await bar.widths())[SUPPLIES])).toBe(1);
  still(await moving(opener(page)));
  await expect(panelOf(page)).toBeVisible();
  still(await moving(panelOf(page).getByRole('button', { name: 'Efectivo' })));
  still(await moving(panelOf(page).getByRole('button', { name: 'Tarjeta' })));
  await page.keyboard.press('Escape');
  still(await moving(panelOf(page).getByRole('button', { name: 'Salir sin guardar' })));
  await expect(panelOf(page)).toHaveCount(0);
  await expect(opener(page)).toBeFocused();
  still(await moving(tab(page, 'Nómina')));
  await expectSettled(page, 'Nómina');
  still(await moving(tab(page, 'Gastos')));
  await expect(page.locator('.grow-bar')).toBeVisible();
  await page.waitForTimeout(300);
  expect(different((await bar.widths())[SUPPLIES])).toBe(1);
});

test('on a short phone the amount stays right under the title, with no key above it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openExpenses(page);
  const panel = await openPanel(page);
  await panel.locator('.slide-panel-body').evaluate((body) => {
    body.scrollTop = 200;
  });
  const gap = await panel.evaluate((dialog) => {
    const box = (what: string) => dialog.querySelector(what)?.getBoundingClientRect();
    return (box('.expense-amount')?.top ?? NaN) - (box('.slide-panel-head')?.bottom ?? NaN);
  });
  expect(Math.abs(gap)).toBeLessThan(1);
});

test('axe finds nothing on the question, the tabs or the bar', async ({ page }) => {
  await openExpenses(page);
  await tab(page, 'Nómina').click();
  await tab(page, 'Gastos').click();
  await expect(page.locator('.grow-bar')).toBeVisible();
  await animationsEnded(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  const panel = await openPanel(page);
  await panel.getByRole('button', { name: 'Efectivo' }).click();
  await page.keyboard.press('Escape');
  await expect(panel.getByRole('alert')).toBeVisible();
  await animationsEnded(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
