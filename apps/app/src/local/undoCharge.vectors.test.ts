import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UNDO_CHARGE_WINDOWS_MS } from './undoCharge';

/**
 * #1610: the tablet offers "Deshacer cobro" for the methods and the times of the contract's
 * vectors (`packages/api-contracts/vectors/undo_charge.json`), the numbers the server's
 * `UNDO_WINDOWS` is tested against too, so the button never outlasts what the server accepts.
 */
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/undo_charge.json', import.meta.url),
    'utf8',
  ),
) as { windows: Record<string, { ui_ms: number; dates_ms: number; receipt_ms: number }> };

describe('the undo windows are the contract vectors (#1610)', () => {
  it('the same methods, and the button shows as long as the vectors say', () => {
    expect(Object.keys(UNDO_CHARGE_WINDOWS_MS).sort()).toEqual(Object.keys(VECTORS.windows).sort());
    for (const [method, window] of Object.entries(VECTORS.windows)) {
      expect(UNDO_CHARGE_WINDOWS_MS[method as keyof typeof UNDO_CHARGE_WINDOWS_MS]).toBe(
        window.ui_ms,
      );
      // The server's bounds leave slack over the button: a slow tap is never flagged.
      expect(window.dates_ms).toBeGreaterThan(window.ui_ms);
      expect(window.receipt_ms).toBeGreaterThanOrEqual(window.dates_ms);
    }
  });
});
