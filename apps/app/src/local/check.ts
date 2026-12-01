import type { Order } from '@tamal/api-client';
import { totalsMatch } from '@tamal/money';
import type { Core, Query } from './core';
import { stored } from './rows';

/**
 * Looks the local database over: SQLite's own check of the file, then what this app promises
 * about its rows. It is what the tests run after killing a process in the middle of a write,
 * and what "Revisar base de datos" in the diagnostics screen runs on a real device after
 * someone pulled the plug.
 */
export interface CheckReport {
  ok: boolean;
  /** One line per thing that is wrong. Empty when `ok`. */
  problems: string[];
  orders: number;
  pending: number;
}

function addsUp(order: Order): boolean {
  try {
    return totalsMatch(order);
  } catch {
    return false; // a fact the money rules refuse
  }
}

const check: Query<CheckReport> = {
  key: ['check'],
  tags: [],
  run: async (db) => {
    const problems: string[] = [];
    const integrity = await db.query(`PRAGMA integrity_check`);
    const verdict = integrity.map((row) => String(Object.values(row)[0]));
    if (verdict.join() !== 'ok') problems.push(`SQLite: ${verdict.slice(0, 3).join('; ')}`);

    const count = async (sql: string): Promise<number> =>
      Number((await db.query(sql))[0]?.found ?? 0);

    // The outbox names documents that exist, at the revision they are at.
    for (const [entity, table] of [
      ['order', 'pos_order'],
      ['shift', 'pos_shift'],
      ['cash_movement', 'pos_cash_movement'],
    ] as const) {
      const orphans = await count(
        `SELECT COUNT(*) AS found FROM outbox o WHERE o.entity = '${entity}' AND NOT EXISTS
           (SELECT 1 FROM ${table} d WHERE d.id = o.id AND d.local_rev = o.rev)`,
      );
      if (orphans > 0) problems.push(`${orphans} outbox rows of ${table} match no document`);
    }
    const strays = await count(
      `SELECT COUNT(*) AS found FROM pos_payment p
        WHERE NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.id = p.order_id)`,
    );
    if (strays > 0) problems.push(`${strays} payments belong to no order`);
    if ((await count(`SELECT COUNT(*) AS found FROM write_guard WHERE holds = 1`)) !== 1) {
      problems.push('the write guard is not in place');
    }

    // Every order is a whole document, its columns say what it says, its amounts add up, and
    // its payments were copied out.
    const rows = await db.query(
      `SELECT o.id, o.status, o.total, o.due, o.doc,
              (SELECT COUNT(*) FROM pos_payment p WHERE p.order_id = o.id) AS payments
         FROM pos_order o`,
    );
    for (const row of rows) {
      let order: Order;
      try {
        order = stored('order', row.doc);
      } catch {
        problems.push(`order ${String(row.id)} is not a whole document`);
        continue;
      }
      if (
        order.id !== row.id ||
        order.status !== row.status ||
        order.totals.total !== row.total ||
        order.totals.due !== row.due
      ) {
        problems.push(`order ${order.folio}: its columns do not say what its document says`);
      }
      if ((order.payments ?? []).length !== Number(row.payments)) {
        problems.push(`order ${order.folio}: its payments were not copied out`);
      }
      if (!addsUp(order)) {
        problems.push(`order ${order.folio}: its amounts are not the ones the rules give`);
      }
    }

    return {
      ok: problems.length === 0,
      problems,
      orders: rows.length,
      pending: await count(`SELECT COUNT(*) AS found FROM outbox`),
    };
  },
};

export function checkDatabase(core: Core): Promise<CheckReport> {
  return core.read(check);
}
