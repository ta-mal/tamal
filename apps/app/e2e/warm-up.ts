import { chromium, expect, firefox, type FullConfig, type Page } from '@playwright/test';
import { DEMO } from './helpers';
import { navigation } from './shell-helpers';

/**
 * Loads the app once, in each browser the run uses, before the first test starts (#951).
 *
 * A dev server compiles a module the first time a browser asks for it, and a fresh browser needs
 * a while for its first page (the dev server's part is shared by every browser; a browser's own
 * start-up is only warmed on the machine, as each test worker starts its own). Without this, the first tests of a run (four at once, on a small CI
 * machine) paid for all of that inside their 5 s of waiting, and some of them lost: the pairing
 * heading did not show in time (Firefox, 3 of 347 tests). Here the wait is long (a slow first
 * load is not a failure), and the tests then meet a server that has already built what they use.
 *
 * It only reads: it looks a pairing code up (the mock's always-pairing one stays unused) and
 * opens the demo owner's screens. Nothing is paired, so no test sees a device it did not make.
 */
const SLOW_FIRST_LOAD_MS = 90_000;

async function loadEachScreenOnce(page: Page): Promise<void> {
  // The tablet's start: the pairing link, the first thing most tests open.
  await page.goto(`/p#${DEMO.pairs}`);
  await expect(page.getByRole('heading', { name: 'Taquería El Güero, Centro' })).toBeVisible({
    timeout: SLOW_FIRST_LOAD_MS,
  });
  // The manager's side, with a module that loads in a part of its own.
  await page.goto('/gerente');
  await page.getByRole('button', { name: 'Probar como dueño' }).click();
  await expect(navigation(page)).toBeVisible({ timeout: SLOW_FIRST_LOAD_MS });
  await navigation(page).getByRole('button', { name: 'Inventario' }).click();
  await expect(page.getByRole('heading', { name: 'Inventario', level: 1 })).toBeVisible({
    timeout: SLOW_FIRST_LOAD_MS,
  });
}

export async function warmUp(config: FullConfig): Promise<void> {
  const browsers = new Map<string, FullConfig['projects'][number]>();
  // `filteredProjects`: what `--project` left. CI installs one browser per job, so launching
  // the other one would fail the whole run.
  for (const project of config.filteredProjects) {
    const name = project.use.defaultBrowserType ?? 'chromium';
    if (!browsers.has(name)) browsers.set(name, project);
  }
  for (const [name, project] of browsers) {
    const browser = await (name === 'firefox' ? firefox : chromium).launch({
      ...project.use.launchOptions,
    });
    try {
      const context = await browser.newContext({
        ...(project.use.baseURL === undefined ? {} : { baseURL: project.use.baseURL }),
        locale: project.use.locale ?? 'es-MX',
      });
      await loadEachScreenOnce(await context.newPage());
    } catch (error) {
      throw new Error(`Warm-up in ${name}: the app did not load once before the tests.`, {
        cause: error,
      });
    } finally {
      await browser.close();
    }
  }
}
