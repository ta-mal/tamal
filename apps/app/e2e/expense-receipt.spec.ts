import { deflateSync } from 'node:zlib';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, type Route, test } from '@playwright/test';
import { navigation, signInDemo } from './shell-helpers';

/**
 * Nuevo gasto with a receipt photo (#1116) against the mock API. The mock keeps no memory, so the
 * two file routes and the retry's PATCH are answered here with what the real API answers. The
 * picture is real: an 8 MB noise PNG made in this file goes through the app's own canvas.
 * Screenshots go where SHOTS says (not committed).
 */
const SHOTS = process.env.TAMAL_SHOTS_DIR;
const FILE_ID = '0190c000-0000-7000-8000-000000000116';

/** A PNG of random noise: it cannot be compressed, so `size` pixels square weigh about 3 x size^2. */
function noisePng(size: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const b of bytes) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  const rows = Buffer.alloc(size * (size * 3 + 1));
  let seed = 7;
  for (let i = 0; i < rows.length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; // cheap, repeatable noise
    rows[i] = seed >>> 24;
  }
  for (let y = 0; y < size; y += 1) rows[y * (size * 3 + 1)] = 0; // filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const ONE_PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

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
  await expect(page.getByRole('heading', { name: 'Gastos de este mes' })).toBeVisible();
}

const stored = (mime = 'image/jpeg') => ({
  id: FILE_ID,
  purpose: 'expense_receipt',
  mime,
  size_bytes: 1000,
  sha256: 'a'.repeat(64),
  created_at: '2026-12-01T18:00:00Z',
});

/** What the real API answers for the two file routes. `sent` collects the uploads. */
async function fileRoutes(page: Page, sent: { size: number; type: string }[]) {
  await page.route('**/v1/files', async (route: Route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    const body = request.postDataBuffer() ?? Buffer.alloc(0);
    const part = /Content-Type: ([^\r\n]+)\r\n\r\n/.exec(body.toString('latin1'));
    sent.push({ size: body.length, type: part?.[1] ?? '' });
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify(stored()),
    });
  });
  await page.route(`**/v1/files/${FILE_ID}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...stored(), url: 'https://files.example.invalid/signed?token=t' }),
    }),
  );
  await page.route('https://files.example.invalid/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: ONE_PIXEL }),
  );
}

async function fillExpense(page: Page) {
  await page.getByRole('button', { name: /Nuevo gasto/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Nuevo gasto' });
  await expect(sheet).toBeVisible();
  for (const d of ['8', '5', '0', '0'])
    await sheet.getByRole('button', { name: d, exact: true }).click();
  await sheet.getByRole('group', { name: 'Categoría' }).getByRole('button').first().click();
  await sheet.getByRole('button', { name: 'Efectivo' }).click();
  return sheet;
}

// The mock's demo day is 2026-12-01: freeze the browser clock there so the month never drifts.
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00-06:00'));
});

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`foto del ticket at ${name}`, () => {
    test.use({ viewport: size });

    test('an 8 MB photo goes up under 1 MB, is linked, and opens from the list', async ({
      page,
    }) => {
      const sent: { size: number; type: string }[] = [];
      await openExpenses(page);
      await fileRoutes(page, sent);
      const sheet = await fillExpense(page);
      await sheet.getByText('Más detalles').click();

      const photo = noisePng(1650);
      expect(photo.length).toBeGreaterThan(8_000_000);
      await sheet.getByTestId('receipt-gallery').setInputFiles({
        name: 'ticket.png',
        mimeType: 'image/png',
        buffer: photo,
      });
      await expect(sheet.getByRole('img', { name: 'Foto del ticket' })).toBeVisible();
      await expect(sheet.getByText('Foto lista')).toBeVisible();
      expect(sent).toHaveLength(1);
      expect(sent[0]?.size).toBeLessThan(1_000_000);
      expect(sent[0]?.type).toBe('image/jpeg');
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/ticket-sheet-${name}.png` });

      const posted = page.waitForRequest(
        (r) => r.url().includes('/v1/finance/expenses') && r.method() === 'POST',
      );
      await sheet.getByRole('button', { name: 'Guardar' }).click();
      expect((await posted).postDataJSON()).toMatchObject({
        amount: 8500,
        receipt_file_id: FILE_ID,
      });
      await expect(page.getByText('Gasto guardado')).toBeVisible();
      await expect(sheet).toBeHidden();

      const list = page.getByRole('list', { name: 'Gastos de este mes' });
      const open = list
        .getByRole('listitem')
        .first()
        .getByRole('button', { name: 'Ver la foto del ticket' });
      await expect(open).toBeVisible();
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/ticket-lista-${name}.png` });
      const asked = page.waitForRequest(`**/v1/files/${FILE_ID}`);
      await open.click();
      await asked;
      const viewer = page.getByRole('dialog', { name: 'Foto del ticket' });
      await expect(viewer.getByRole('img', { name: 'Foto del ticket' })).toBeVisible();
      await expect
        .poll(() =>
          viewer
            .getByRole('img')
            .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
        )
        .toBe(true);
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/ticket-visor-${name}.png` });
    });
  });
}

test('if the photo does not go up the expense is saved, and the photo can be sent again', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openExpenses(page);
  let failing = true;
  const sent: { size: number; type: string }[] = [];
  await fileRoutes(page, sent);
  await page.route('**/v1/files', (route) =>
    failing && route.request().method() === 'POST'
      ? route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { code: 'unavailable', message: 'x', message_es: 'Ocupado.' },
          }),
        })
      : route.fallback(),
  );
  const sheet = await fillExpense(page);
  await sheet.getByText('Más detalles').click();
  await sheet.getByTestId('receipt-camera').setInputFiles({
    name: 'ticket.png',
    mimeType: 'image/png',
    buffer: noisePng(300),
  });
  await expect(sheet.getByRole('alert')).toContainText('La foto no se subió, reintenta');
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/ticket-falla.png` });

  const posted = page.waitForRequest(
    (r) => r.url().includes('/v1/finance/expenses') && r.method() === 'POST',
  );
  await sheet.getByRole('button', { name: 'Guardar' }).click();
  const request = await posted;
  const body = request.postDataJSON() as Record<string, unknown>;
  const created = (await (await request.response())?.json()) as Record<string, unknown>;
  expect(body).toMatchObject({ amount: 8500 });
  expect(body).not.toHaveProperty('receipt_file_id');
  // saved, and still open to try the photo again
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: /^Gasto guardado$/ }),
  ).toBeVisible();
  await expect(sheet.getByRole('alert')).toContainText(
    'Gasto guardado. La foto no se subió, reintenta',
  );
  await expect(
    page.getByRole('list', { name: 'Gastos de este mes' }).getByRole('listitem').first(),
  ).toContainText('$85.00');
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/ticket-guardado-sin-foto.png` });

  failing = false;
  await page.route('**/v1/finance/expenses/*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...created,
        ...(route.request().postDataJSON() as Record<string, unknown>),
      }),
    }),
  );
  const patched = page.waitForRequest(
    (r) => r.url().includes('/v1/finance/expenses/') && r.method() === 'PATCH',
  );
  await sheet.getByRole('button', { name: 'Reintentar' }).click();
  expect((await patched).postDataJSON()).toMatchObject({
    receipt_file_id: FILE_ID,
    version: 1,
  });
  await expect(sheet).toBeHidden();
  await expect(
    page
      .getByRole('list', { name: 'Gastos de este mes' })
      .getByRole('listitem')
      .first()
      .getByRole('button', { name: 'Ver la foto del ticket' }),
  ).toBeVisible();
});

test('is axe clean with a photo in the sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openExpenses(page);
  await fileRoutes(page, []);
  const sheet = await fillExpense(page);
  await sheet.getByText('Más detalles').click();
  await sheet.getByTestId('receipt-gallery').setInputFiles({
    name: 'ticket.png',
    mimeType: 'image/png',
    buffer: noisePng(300),
  });
  await expect(sheet.getByText('Foto lista')).toBeVisible();
  await sheet.evaluate((d) =>
    Promise.all(d.getAnimations({ subtree: true }).map((a) => a.finished)),
  );
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
