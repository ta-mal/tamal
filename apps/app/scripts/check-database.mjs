// What a kill left on the disk, for the end-to-end checks of the installed apps
// (desktop-smoke.mjs, ios-smoke.mjs). Opens the app's SQLite file after the app was killed
// while it was writing and throws, with what is wrong, unless:
//
// - SQLite finds the file whole (`PRAGMA integrity_check`),
// - the menu is the one the API serves and there is a sync cursor,
// - every order is a whole document whose columns say what it says,
// - every order made on the device waits in the outbox at the revision it is at, or is on
//   the server (the push loop sent it before the kill): none is in neither place,
// - the test order has its three dishes, and the write test left orders behind (so the app
//   really was writing when it died).
//
// The same things `local.check()` looks at from inside the app (apps/app/src/local/check.ts).
import { DatabaseSync } from 'node:sqlite';

/**
 * The ids of every order the server stored after `cursor`: what devices pushed since then.
 *
 * @param {string} api the API's address
 * @param {string} locationId
 * @param {string} cursor where to start, from a snapshot taken before the app ran
 * @returns {Promise<Set<string>>}
 */
export async function ordersOnServer(api, locationId, cursor) {
  const ids = new Set();
  for (let from = cursor; ;) {
    const page = await (
      await fetch(`${api}/v1/pos/sync/pull?location_id=${locationId}&cursor=${from}&limit=500`)
    ).json();
    for (const order of page.changes.orders ?? []) ids.add(order.id);
    if (!page.has_more) return ids;
    from = page.cursor;
  }
}

/**
 * @param {string} dbPath the app's database file
 * @param {{ menu_items: unknown[] }} snapshot what `GET /v1/pos/snapshot` serves
 * @param {Set<string>} onServer the orders the server holds (`ordersOnServer`)
 */
export function checkDatabase(dbPath, snapshot, onServer) {
  // Read and write: this connection is the one that recovers the file, as the app would.
  const database = new DatabaseSync(dbPath);
  try {
    const one = (sql) => Object.values(database.prepare(sql).get() ?? {})[0];
    const integrity = one('PRAGMA integrity_check');
    if (integrity !== 'ok') throw new Error(`SQLite says the file is damaged: ${integrity}`);

    const items = one('SELECT COUNT(*) FROM menu_item');
    if (items !== snapshot.menu_items.length)
      throw new Error(
        `The database has ${items} dishes, the API serves ${snapshot.menu_items.length}.`,
      );
    if (!one(`SELECT value FROM local_state WHERE key = 'cursor'`))
      throw new Error('The database has no sync cursor.');

    // Every order is a whole document, and its columns say what it says.
    const orders = database
      .prepare('SELECT id, status, total, local_rev, doc FROM pos_order')
      .all();
    const local = [];
    for (const row of orders) {
      const order = JSON.parse(row.doc);
      if (order.id !== row.id || order.status !== row.status || order.totals.total !== row.total)
        throw new Error(`Order ${row.id}: its columns do not say what its document says.`);
      if (row.local_rev > 0) local.push(order);
    }
    // Every order made here waits in the outbox at the revision it is at, or the server has
    // it. An order in neither place would be a sale lost.
    const notWaiting = database
      .prepare(
        `SELECT d.id FROM pos_order d WHERE d.local_rev > 0 AND NOT EXISTS
           (SELECT 1 FROM outbox o WHERE o.entity = 'order' AND o.id = d.id AND o.rev = d.local_rev)`,
      )
      .all();
    const lost = notWaiting.filter((row) => !onServer.has(row.id));
    if (lost.length !== 0)
      throw new Error(
        `${lost.length} orders made on the device are neither in the outbox nor on the server.`,
      );
    const waiting = local.length - notWaiting.length;
    if (onServer.size === 0)
      throw new Error('The app pushed nothing to the server before it was killed.');
    const orphans = one(
      `SELECT COUNT(*) FROM outbox o WHERE o.entity = 'order' AND NOT EXISTS
         (SELECT 1 FROM pos_order d WHERE d.id = o.id)`,
    );
    if (orphans !== 0) throw new Error(`${orphans} outbox rows have no order.`);

    const test = local.filter((order) => order.note === 'Comanda de prueba');
    const lines = test[0]?.lines.filter((line) => line.void === null).length;
    if (test.length !== 1 || lines !== 3)
      throw new Error(`Expected one test order with 3 lines; found ${test.length} with ${lines}.`);
    // The kill came while the app was writing: its write test left orders behind.
    const burst = local.filter((order) => order.note === 'Prueba de escritura');
    const written = burst.reduce((sum, order) => sum + order.lines.length, 0);
    if (written === 0) throw new Error('The app was not writing when it was killed.');
    const journal = one('PRAGMA journal_mode');
    console.log(
      `ok  database after the kill: whole (${journal}); ${items} dishes, the test order with ` +
        `${lines} lines, ${written} lines of the write test in ${burst.length} orders; of the ` +
        `${local.length} orders made here, ${notWaiting.length} are on the server and ` +
        `${waiting} wait in the outbox`,
    );
  } finally {
    database.close();
  }
}
