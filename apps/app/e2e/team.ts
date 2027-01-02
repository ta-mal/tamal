import { randomUUID } from 'node:crypto';
import type { Locator, Response } from '@playwright/test';
import { type BrowserContext, expect, type Page } from './base';

/**
 * A browser test's own team on the shared mock (#1764, #1768): the people it adds live in its
 * `X-Mock-Scope`, seen only by its own browser, and it gives them up when it ends.
 */

export const MANAGER = { Authorization: 'Bearer mock-manager' };
export const OWNER = { Authorization: 'Bearer mock-owner' };

/** This test's own team on the shared mock: every request of its browser carries the scope. */
export async function ownTeam(context: BrowserContext): Promise<Record<string, string>> {
  const scope = { 'x-mock-scope': randomUUID() };
  await context.setExtraHTTPHeaders(scope);
  return scope;
}

/** A name on "¿Quién eres?". */
export const person = (page: Page, name: string): Locator =>
  page.getByRole('button', { name: new RegExp(`^${name} `) });

export async function locationId(page: Page): Promise<string> {
  const answer = await page.request.get('/v1/locations', { headers: MANAGER });
  const [first] = ((await answer.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo has no location.');
  return first.id;
}

/** Laura adds a waiter from the back office's API (the UI path is #1764's first-day test). */
export async function addWaiter(
  page: Page,
  scope: Record<string, string>,
  name: string,
  pin: string,
): Promise<string> {
  const made = await page.request.post('/v1/staff', {
    headers: { ...MANAGER, ...scope },
    data: { display_name: name, role: 'waiter', location_ids: [await locationId(page)], pin },
  });
  expect(made.status()).toBe(201);
  return ((await made.json()) as { id: string }).id;
}

/** "Dar de baja": what every test does to the people it added, at its end too. */
export async function giveUp(page: Page, scope: Record<string, string>, id: string): Promise<void> {
  const gone = await page.request.delete(`/v1/staff/${id}`, { headers: { ...MANAGER, ...scope } });
  expect(gone.status()).toBe(204);
}

/** A dish of this test's own at Cocina; the test deletes it when it ends. */
export async function makeDish(page: Page): Promise<{ id: string; name: string }> {
  const stations = await page.request.get('/v1/stations', { headers: OWNER });
  const list = ((await stations.json()) as { items: { id: string; name: string }[] }).items;
  const kitchen = list.find((s) => s.name === 'Cocina');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (kitchen === undefined || category === undefined) throw new Error('No Cocina in the demo.');
  const name = `Taco ${Math.random().toString(36).slice(2, 7)}`;
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price: 3500, station_id: kitchen.id },
  });
  expect(made.ok()).toBe(true);
  return { id: ((await made.json()) as { id: string }).id, name };
}

/** A printer that answers every kitchen ticket, as the native shell's driver would. */
export async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** What the server answered for each document of a push. */
export interface PushedResult {
  entity: string;
  id: string;
  outcome: string;
  flags?: string[];
}

export async function pushResults(response: Response): Promise<PushedResult[]> {
  return ((await response.json()) as { results: PushedResult[] }).results;
}

/** The flags the server gave each document of a push. */
export async function pushFlags(response: Response): Promise<string[]> {
  return (await pushResults(response)).flatMap((r) => r.flags ?? []);
}
