import { randomUUID } from 'node:crypto';
import { test as base } from '@playwright/test';

/**
 * Browser tests share one mock, so a list of tablets also holds the tablets (and the revokes)
 * of the tests running beside it: more pages, other "Nueva" tablets, a shifting list. The mock's
 * `X-Mock-Scope` header gives a test its own list: the QRs it makes carry the scope, and its list
 * holds only the tablets they paired. Specs that read or watch that list import `test` from here.
 */
export const SCOPE_HEADER = 'x-mock-scope';

export const test = base.extend({
  context: async ({ context }, use) => {
    await context.setExtraHTTPHeaders({ [SCOPE_HEADER]: randomUUID() });
    await use(context);
  },
});

export { expect } from '@playwright/test';
export type { BrowserContext, Page } from '@playwright/test';
