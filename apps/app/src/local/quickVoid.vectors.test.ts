import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { QUICK_VOID_UI_MS } from './quickVoid';

/**
 * #2049: the tablet offers the quick void for the vectors' `ui_ms` (`vectors/quick_void.json`),
 * the numbers the server's `QUICK_VOID` is tested against too, so the button never outlasts what
 * the server accepts.
 */
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/quick_void.json', import.meta.url),
    'utf8',
  ),
) as { window: { ui_ms: number; dates_ms: number; receipt_ms: number } };

describe('the quick void window is the contract vector (#2049)', () => {
  it('offers it as long as the vectors say, with slack on the server', () => {
    expect(QUICK_VOID_UI_MS).toBe(VECTORS.window.ui_ms);
    expect(VECTORS.window.dates_ms).toBeGreaterThan(VECTORS.window.ui_ms);
    expect(VECTORS.window.receipt_ms).toBeGreaterThanOrEqual(VECTORS.window.dates_ms);
  });
});
