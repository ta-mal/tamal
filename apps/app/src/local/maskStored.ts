import type { CashMovement, Order, Shift } from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';
import { redactCashMovement, redactOrderTexts, redactShiftTexts } from './redactText';

/**
 * #912: the copies a tablet stored before it masked card numbers and CLABEs (`redactText.ts`)
 * are masked once, when the database opens. Only `doc` changes, and only when it holds a
 * number: the rows that wait to be pushed (`order_pending`, `shift_pending`, `cash_pending`),
 * the status and the columns beside `doc` stay exactly as they were, so an unsent sale is
 * never lost, and what it pushes next is the masked copy. Each update names the document it
 * read, so a document written in between is left alone (and masked on its own write).
 *
 * Done once: new copies are masked as they are written (`saveOrder`, `saveShift`,
 * `saveMovement`) and as they arrive (`apply.ts`). A document that cannot be read is skipped;
 * nothing here logs, so a raw value never leaves the call.
 */
const DONE = 'texts_masked';

const TABLES: readonly { table: string; mask: (doc: unknown) => unknown }[] = [
  { table: 'pos_order', mask: (d) => redactOrderTexts(d as Order) },
  { table: 'pos_shift', mask: (d) => redactShiftTexts(d as Shift) },
  { table: 'pos_cash_movement', mask: (d) => redactCashMovement(d as CashMovement) },
];

export async function maskStoredTexts(db: LocalDb): Promise<void> {
  const done = await db.query(`SELECT value FROM local_state WHERE key = ?`, [DONE]);
  if (done.length > 0) return;
  const statements: SqlStatement[] = [];
  for (const { table, mask } of TABLES) {
    for (const row of await db.query(`SELECT id, doc FROM ${table}`)) {
      const text = String(row.doc);
      let doc: unknown;
      let clean: unknown;
      try {
        doc = JSON.parse(text);
        clean = mask(doc);
      } catch {
        continue; // one document of an odd shape never stops the others
      }
      if (clean === doc) continue;
      statements.push({
        sql: `UPDATE ${table} SET doc = ? WHERE id = ? AND doc = ?`,
        params: [JSON.stringify(clean), String(row.id), text],
      });
    }
  }
  statements.push({
    sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES (?, '1')`,
    params: [DONE],
  });
  await db.batch(statements);
}
