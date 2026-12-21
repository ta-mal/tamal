import { expect, test } from '@playwright/test';
import { typePin } from './helpers';
import {
  floorAsAna,
  makeDishes,
  menu,
  OWNER,
  openOwnTable,
  shot,
  SIZES,
  unique,
} from './r6-helpers';

/**
 * Finding "agotado" without being told (#1278): every dish card has a "⋯" beside Nota, and a
 * sold-out card says "Hay de nuevo"; the PIN box asks for a manager's PIN without naming one.
 * The long press stays (dish-sold-out.spec.ts). The dish is put back at the end.
 */

for (const size of SIZES) {
  test(`${size.name}: the card offers Marcar agotado and Hay de nuevo, and the PIN box names nobody`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: size.width, height: size.height });
    const name = unique('Sopa');
    const [id] = await makeDishes(page, [name]);
    try {
      const label = await floorAsAna(page);
      await openOwnTable(page, label);
      await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
      const card = page.locator('.pos-tile', { has: page.locator('.pos-item', { hasText: name }) });
      const more = card.getByRole('button', { name: 'Marcar agotado' });
      await expect(more).toBeVisible();
      // The row is as tall as it was: Nota keeps its words.
      await expect(card.getByRole('button', { name: 'Nota' })).toBeVisible();
      await shot(page, `1278-${size.name}-card`);
      await more.click();
      const sheet = page.getByRole('dialog');
      await expect(sheet).toContainText(`Marcar agotado: ${name}`);
      await expect(sheet).toContainText('Pide a un gerente que escriba su PIN.');
      await expect(sheet).not.toContainText('Marisol');
      await typePin(page, '1111');
      await expect(sheet).toHaveCount(0);
      await expect(card.getByRole('button', { name: 'Hay de nuevo' })).toBeVisible();
      await shot(page, `1278-${size.name}-out`);
      await card.getByRole('button', { name: 'Hay de nuevo' }).click();
      await expect(page.getByRole('dialog')).toContainText(`Hay de nuevo: ${name}`);
      await typePin(page, '1111');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(card.getByRole('button', { name: 'Marcar agotado' })).toBeVisible();
    } finally {
      if (id !== undefined) {
        await page.request
          .patch(`/v1/menu/items/${id}`, { headers: OWNER, data: { is_available: true } })
          .catch(() => undefined);
      }
    }
  });
}
