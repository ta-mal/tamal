import { expect, test } from './base';
import { navigation, signInDemo } from './shell-helpers';

/**
 * TM-1943: Laura, a manager, adds a category from Menú > Categorías, renames it (the keyboard
 * stays on "Renombrar"), and takes back a rename and a hide with "Deshacer". The mock is shared:
 * the category the test makes is archived at the end, whatever happens.
 */
const MANAGER = { Authorization: 'Bearer mock-manager' };

test('a manager adds a category, renames it and undoes a rename and a hide', async ({
  page,
  request,
}) => {
  const name = `Postres ${String(Date.now())}`;
  const renamed = `${name} B`;
  try {
    await signInDemo(page, 'gerente');
    await navigation(page).getByRole('button', { name: 'Menú' }).click();
    await page.getByRole('button', { name: 'Categorías', exact: true }).click();
    const rows = page.getByRole('list', { name: 'Categorías del menú' });
    await expect(rows).toBeVisible();

    // Nueva categoría: the button, the name, Crear.
    await page.getByRole('button', { name: 'Nueva categoría' }).click();
    await page.getByLabel('Nombre de la nueva categoría').fill(name);
    await page.getByRole('button', { name: 'Crear', exact: true }).click();
    await expect(page.getByText(`Categoría “${name}” creada.`)).toBeVisible();
    await expect(rows.getByRole('listitem').last()).toContainText(name);
    await expect(page.getByRole('button', { name: 'Nueva categoría' })).toBeFocused();

    // A rename returns the keyboard to "Renombrar", and Deshacer puts the name back.
    await page.getByRole('button', { name: `Renombrar ${name}` }).click();
    await page.getByLabel('Nombre de la categoría').fill(renamed);
    await page.keyboard.press('Enter');
    await expect(page.getByText(`Categoría “${renamed}” guardada.`)).toBeVisible();
    await expect(page.getByRole('button', { name: `Renombrar ${renamed}` })).toBeFocused();
    await page.getByRole('button', { name: 'Deshacer' }).click();
    await expect(page.getByText('Listo, quedó como estaba.')).toBeVisible();
    await expect(rows.getByRole('listitem').last()).toContainText(name);
    await expect(rows.getByRole('listitem').last()).not.toContainText(renamed);

    // Hide it, then take that back.
    await page.getByRole('button', { name: `Ocultar ${name}` }).click();
    await expect(rows.getByRole('listitem').last()).toContainText('no sale en la tablet');
    await page.getByRole('button', { name: 'Deshacer' }).click();
    await expect(page.getByText('Listo, quedó como estaba.')).toBeVisible();
    await expect(rows.getByRole('listitem').last()).not.toContainText('no sale en la tablet');
  } finally {
    const listed = await request.get('/v1/menu/categories?limit=200&include_inactive=true', {
      headers: MANAGER,
    });
    const made = ((await listed.json()) as { items: { id: string; name: string }[] }).items.filter(
      (c) => c.name === name || c.name === renamed,
    );
    for (const c of made) await request.delete(`/v1/menu/categories/${c.id}`, { headers: MANAGER });
  }
});
