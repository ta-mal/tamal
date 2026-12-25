import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every e2e spec takes `test` from `e2e/base.ts` (or from `e2e/scoped.ts`, built on it), never
 * straight from '@playwright/test' (#1480). `base.ts` stops a test's routes before its context
 * closes (#1478); a spec on the bare `test` loses that and fails at random when a route handler
 * is still running as the test ends. Specs may still take `expect` and types from Playwright.
 */
const E2E_DIR = join(__dirname, '..', 'e2e');

function specFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return specFiles(path);
    return entry.name.endsWith('.spec.ts') ? [path] : [];
  });
}

/** True when the source imports `test` (under any local name) from '@playwright/test'. */
export function importsPlaywrightTest(source: string): boolean {
  const named = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]@playwright\/test['"]/g;
  for (const match of source.matchAll(named)) {
    const names = (match[1] ?? '').split(',').map((part) => part.trim().split(/\s+as\s+/)[0]);
    if (names.includes('test')) return true;
  }
  return /import\s+(?:\*\s+as\s+\w+|\w+)\s*(?:,\s*\{[^}]*\})?\s*from\s*['"]@playwright\/test['"]/.test(
    source,
  );
}

describe('e2e specs take test from ./base (#1480)', () => {
  it('finds the specs', () => {
    expect(specFiles(E2E_DIR).length).toBeGreaterThan(50);
  });

  it('flags an import of test from @playwright/test', () => {
    expect(importsPlaywrightTest("import { expect, test } from '@playwright/test';")).toBe(true);
    expect(
      importsPlaywrightTest("import {\n  type Page,\n  test as it,\n} from '@playwright/test';"),
    ).toBe(true);
    expect(importsPlaywrightTest("import * as pw from '@playwright/test';")).toBe(true);
  });

  it('lets a spec take expect and types from @playwright/test', () => {
    expect(importsPlaywrightTest("import { expect, type Page } from '@playwright/test';")).toBe(
      false,
    );
    expect(importsPlaywrightTest("import { test } from './base';")).toBe(false);
  });

  it('has no spec that imports test straight from @playwright/test', () => {
    const offenders = specFiles(E2E_DIR)
      .filter((file) => importsPlaywrightTest(readFileSync(file, 'utf8')))
      .map((file) => relative(join(E2E_DIR, '..'), file))
      .sort();
    expect(offenders, `import { test } from './base' in: ${offenders.join(', ')}`).toEqual([]);
  });
});
