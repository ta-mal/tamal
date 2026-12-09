# 06 - Local data: the POS database on the device

Date: 2026-12-01. Ticket: #142. The POS reads and writes the device, never the network
(`01-architecture.md`, T6). This file says what is on the device, how a screen reads and writes
it, what happens when the server and the device both changed a document, what is promised when
the app is killed, and what the next tickets build on it.

**What exists:** the schema with migrations; snapshot and pull with cursors; a read layer that
stays live; a write layer for orders, shifts and cash movements; the pending queue; the rule
for conflicts; a sync engine; the diagnostics screen and the connection bar using all of it.
**What does not:** the push loop (#143), any POS screen. Pairing and PIN login are built
(#141, `08-pairing-and-login.md`).

## 1. Where things are

| What | Where |
|---|---|
| How a device changes a document, and the merge rules, as pure functions | `packages/pos-documents` (`@tamal/pos-documents`; its README) |
| The door to SQLite, one driver per shell, the migrations | `apps/app/src/db` (`types.ts`, `drivers/`, `schema.ts`) |
| The local store: the only code that holds the database | `apps/app/src/local` |
| ... what a screen imports | `local/index.ts` (`q`, the types) and `local/react.ts` (`useLocal`, `usePos`, `useSync`) |
| ... its inside | `store.ts` (puts it together), `core.ts` (connection, write lock, change keys), `rows.ts` (document to row and back), `queries.ts`, `commands.ts`, `apply.ts` (snapshot, pull, conflicts), `outbox.ts`, `sync.ts`, `push.ts` (section 11), `check.ts`, `prune.ts` |
| Where it is created | `app/services.ts`: `services.local`, `services.sync`, `services.pusher` |

`services.local` is light. The store itself (the write layer, the merge and money rules, the
migrations: 10 kB compressed) is a piece of the app fetched the first time the database is
used, and SQLite after it. A person who only uses the back office downloads neither.

## 2. The schema

One SQLite file per device, schema version 3 (`db/schema.ts`; version 1 was the stack proof,
version 3 added the two tables of the push loop).
A device only goes forward: each migration is one transaction, applied whole with its number.

| Table | One row is | Columns beside `doc` | Written by |
|---|---|---|---|
| `menu_category`, `menu_item`, `modifier_group`, `area`, `floor_table`, `station`, `staff` | one catalog row of the snapshot | `id`, `sort_order`, `name` (and `category_id`, `price`, `area_id`) | snapshot and pull only |
| `local_state` | one of: `location` (with the receipt header), `settings`, `cursor`, `snapshot_at`, `synced_at`, `device`, `folio_counter` | `key`, `value` | apply, device |
| `pos_order` | one order, whole: lines, checks, payments, events | `status`, `business_date`, `table_id`, `assigned_to`, `folio`, `opened_ms`, `total`, `due`, `local_rev` | commands and apply |
| `pos_payment` | one payment of an order, copied out | `order_id`, `shift_id`, `method`, `amount`, `tip`, `reversed` | with its order, always |
| `pos_shift` | one cash shift | `status`, `device_id`, `business_date`, `opened_ms`, `opening_float`, `seen_whole`, `local_rev` | commands and apply |
| `pos_cash_movement` | one cash movement | `shift_id`, `kind`, `amount`, `created_ms`, `local_rev` | commands and apply |
| `outbox` | one document with changes the server has not confirmed | `entity`, `id`, `rev`, `since_ms`, `changed_ms`, `attempts`, `error` | commands (in), the push loop (out) |
| `outbox_batch` | the one push that is on its way (at most one row) | `key`, `digest`, `docs`, `created_ms`, `attempts` | the push loop (section 11) |
| `outbox_flag` | what the server said about a document this device sent | `entity`, `id`, `flags`, `at_ms` | the push loop, and apply when the order comes back |
| `write_guard` | not data: one row a transaction uses to undo itself (section 4) | | |

**What is a document and what is relational, and why.** The unit the server sends, merges and
takes back is the whole document: an order with everything in it. So a row is that document,
kept whole as JSON in `doc`, exactly as the contract types it. Nothing is ever assembled from
parts, which means a screen can never see half an order, a pull replaces an order with one
statement, and the merge and the money rules get what they are written for.

The columns are copies of the few facts the device looks rows up by (open orders, a day's
orders, the cash of a shift), written from the document by one file (`rows.ts`) in the same
statement, so a column cannot say something its document does not. Lines, checks and events are
only ever read with their order, so they have no table. Payments are the exception: a shift's
expected cash (money rule 14) sums payments across every order of the shift, the one question
the POS must answer with no network that crosses documents. They are copied to `pos_payment`
whenever their order is saved. Money columns are `INTEGER` in `STRICT` tables: SQLite itself
refuses a snapshot with a price that is not a whole number of centavos.

Documents written here are byte for byte what the server sends back (same keys, same order,
instants and decimals in the server's own text), so the echo of a push is recognised and
neither written nor announced.

## 3. Reading: rules for screen authors

```tsx
import { q } from '../../local/index';
import { useLocal } from '../../local/react';

function FloorScreen() {
  const floor = useLocal(q.floor()); // areas, their tables, the open orders on each
  if (floor.isPending) return <LoadingState />;
  return floor.data.areas.map(({ area, tables }) => <Area key={area.id} area={area} tables={tables} />);
}
```

1. **Read with `useLocal(q.something())`, nothing else.** `q` (`local/queries.ts`) is the list
   of questions: `status`, `location`, `settings`, `menu`, `stations`, `staff`, `floor`,
   `order(id)`, `openOrders`, `orders(filter)`, `openShifts`, `deviceShift`, `shiftCash(id)`,
   `outbox`, `counts`. A question that is not there is added there, with a test.
2. **What comes back is the contract's types** (`Order`, `MenuItem`, `Shift`...), or a small
   shape made only of them (`Menu`, `Floor`, `ShiftCashReport`). No view models to keep in step.
3. **It is live.** `useLocal` is TanStack Query reading SQLite: `data`, `isPending`, `error`.
   Each query names the change keys it depends on; a command or a pull says which keys it
   touched; only the queries that match read again, in the background. Adding a line to one
   order reads that order and the lists of orders, and nothing else (three reads for the
   command, five for a floor, an order and the outbox count on screen: `live.test.ts`). What
   did not change keeps its identity, so a floor of forty tables redraws one.
4. **It is frozen.** Assigning to anything a read returned throws. To change it, call a command.
5. **It never waits for the network**, and never goes back to "pending" once it has data.
6. **Money on screen comes from the document** (`order.totals`, `line.amounts`,
   `check.totals`): the commands computed it with `@tamal/money`. A screen formats; it does
   not add.
7. Outside React (the sync engine, an `AuthProvider`): `services.local.read(q.staff())`.

## 4. Writing: rules for screen authors

```tsx
const pos = usePos(); // the commands, as the person signed in
const order = await pos.openOrder({ channel: 'dine_in', tableId, guests: 4 });
await pos.addLine(order.id, { menuItemId, options: [{ optionId }], note: 'sin cebolla' });
await pos.sendLines(order.id);
```

1. **Write with `usePos()`, nothing else.** ESLint refuses a screen that imports the database,
   the inside of `src/local` or `openDatabase`. The commands (`local/commands.ts`): `openOrder`,
   `addLine`, `replaceLine`, `removeLine`, `voidLine`, `sendLines`, `setLineDiscount`,
   `setOrderDiscount`, `moveToTable`,
   `setGuests`, `setOrderNote`, `assignTo`, `setChannel`, `moveLines`, `splitEqually`,
   `unsplit`, `addPayment`, `reversePayment`, `closeOrder`, `cancelOrder`, `cancelIfEmpty`,
   `reopenOrder`,
   `recordPrint`, `openShift`, `closeShift`, `addCashMovement`, `correctCashMovement`.
2. **Give ids and choices, never facts.** A screen says which dish and which options; the
   command copies the name, the price and the tax from the menu on the device, makes the ids
   (UUIDv7), stamps who, which device and when, moves the clock of the fact that changed, keeps
   the lines in the contract's order, computes every amount and gives the document its merged
   form. The folio and the business date are the command's too.
3. **A command resolves when the change is on the disk**, with the document as it now is, and
   the screens that show it have been told. It did all of it or none of it: the document, its
   columns, its payments and its row in the outbox are one transaction.
4. **What it refuses is a `PosError` with a `code`** (`@tamal/pos-documents`): `item_unavailable`,
   `modifiers_required`, `modifiers_too_many`, `line_sent`, `line_voided`, `order_not_open`,
   `order_has_due`,
   `order_has_payments`, `amount_over_due`, `tendered_too_low`, `check_in_use`,
   `no_open_shift`, `shift_already_open`, `shift_closed`, `device_not_ready`, `not_found`.
   The screen shows its own text for the code. `invalid` and a `MoneyError` are bugs.
5. **Commands run one at a time, in the order they were called**, also when not awaited. But a
   command needs the id of its order: open the order, wait for it, then add to it. Two taps
   that each "open if there is none" make two orders.
6. **A line is never rewritten.** While it was not sent, `replaceLine(orderId, lineId, input)`
   puts another line in its place in one step (another quantity, other options, another note
   or seat) and `removeLine(orderId, lineId)` takes it off; neither asks for a reason or a
   manager, because nobody made it. On the document both are a void with a reason of their own
   (`UNSENT_REASON`: `replaced`, `not_sent`), which the server stores without a flag. `addLine`
   with `merge: true` joins the unsent lines that are the same thing into one line with the
   quantities added up, decided inside the command, so fast taps on one dish count every tap.
   Once a station received the line, those two refuse it (`line_sent`): that is `voidLine`,
   with a reason from the restaurant's list.
7. A payment goes to the open shift of this device unless `shiftId` names another; with
   neither, `no_open_shift`.

How it cannot go wrong: every writer (a command, a page of a pull) holds the store's one write
lock from reading the document to saving it, so two changes never interleave. The transaction
also carries its own check (`expectRev`: "the document is still at the revision I read"), and
the `CHECK` on `write_guard` undoes the whole transaction if it is not. `LocalDb.batch` takes a
whole transaction in one call, so none is ever left open across the bridge to the native side.

## 5. Sync: snapshot, pull, and what an interruption costs

`services.sync` (`local/sync.ts`) runs one cycle at a time: push what waits (section 11), then
pull page after page until the server has no more. It runs at start, every 5 seconds while the
app is in front and the server answers, when the network comes back, when the app returns to
the front, and a moment after a change is saved. `reset_required` makes it push, take a new
snapshot and go on. A push that could not get through does not stop the pull after it.

- A snapshot, and each page of a pull, is **one transaction that also moves the cursor**.
  Killed anywhere (the app, the network in the middle of an answer, the disk write), the device
  holds either all of a page and the cursor after it, or none of it and the cursor before it.
  The next run asks for the same page; applying a page twice changes nothing.
- A pull that brings nothing and ends where it started **is not written at all**.
- A snapshot replaces the catalog whole. It does not wipe the documents: what it brings is
  applied like a pull; an open order it does not bring was closed on the server meanwhile and
  is removed, unless it has changes waiting; closed orders stay for the day's lists.
- Closed documents older than 14 business days with nothing waiting are forgotten (`prune.ts`).
- The device's identity (its id, its folio prefix, its folio counter) outlives all of it.

The state for the screen is `useSync()` and `syncStatus(...)`: `upToDate`, `syncing`,
`offline`, `noData`, `attention`. The connection bar says "Sincronizando…" only when a cycle
lasts more than 1.2 seconds, how many changes are saved on the device while there is no way to
send them, and the two things only a person can fix (an app that is too old, a device that was
un-paired). What the outbox adds to that bar is in section 11.6. `sync.clockSkewMs` is the
server's clock minus the device's.

## 6. Pending here and changed on the server

A pull brings the server's version of a document. Two cases (`apply.ts`):

- **Nothing of this device is waiting for it.** The server's document replaces the device's,
  as it came. This is what every device converges on.
- **This device has changes the server has not confirmed** (a row in `outbox`). The device
  keeps `mergeOrder(server, local)`: the server's own rules (contract 5.1), so nothing of
  either side is lost. Lines, payments and events of both are kept; a set-once fact keeps the
  earliest; each fact with a clock takes the later change; the status only moves forward; a
  check stays while something points at it; amounts are computed again; flags are the
  server's. The result stays pending at the same revision, so the next push sends it, and the
  server ends with exactly it. The waiter sees the other device's lines at once.
- **The two cannot be merged here** (an amount beyond what the contract carries): the device's
  version stays untouched and pending, the rest of the page is applied, and
  `sync.unmerged` names the order. The server will say the same when the push arrives.

A shift merges the same way (the earliest close stands). A cash movement is append-only: the
server's version is the one.

The merge rules are on the device as a second implementation (`@tamal/pos-documents`), kept
the same as `packages/pos-core` by a differential test in CI, by tables typed against the
contract's models, and by the fact that the server merges again whatever a device sends (the
package's README has the detail). `conflict.test.ts` and `mock-api.test.ts` check the rule
here: two devices change one order, and what the pending device shows before its push is what
the server stores after it.

## 7. Durability

Every driver confirms a write only once it is on the disk (`synchronous` FULL), and SQLite's
journal undoes a transaction that was cut. What was done to check it:

| Target | How a write is kept | A kill in the middle of a write |
|---|---|---|
| Desktop (macOS, Windows) | write-ahead log, FULL; on a Mac also the flush that waits for the drive (`fullfsync`) | CI, both systems: `desktop-smoke.mjs` kills the app while it writes, then checks the file and starts it again offline |
| iOS | write-ahead log, FULL (SQLCipher's SQLite) | CI, in a simulator: `scripts/ios-smoke.mjs` does the same with `SIGKILL`. Not on a physical iPad |
| Android | the journal its SQLite opens with, FULL | **not run** (no device, no emulator). Same driver code and the same statements as iOS. Hardware check H13 |
| Browser | rollback journal, FULL, in the browser's private file system | CI, Chromium: the page's process is crashed in the middle of the write test (`e2e/local-data.spec.ts`) |
| The engine itself | both journals | CI: `kill.test.ts`, ten `SIGKILL`s of a process writing to a real file; nothing confirmed is lost, at most the one change in flight is |

Not covered by any of this: a power cut on a phone (the flush a phone does is the operating
system's own), and a browser that decides to evict its storage (`04-client-stack.md`, 4.2).

On a device, "Diagnóstico", "Base de datos local" shows the engine and how it keeps a write,
"Revisar base de datos" runs SQLite's integrity check and the app's own invariants, and
"Prueba de escritura" saves changes for ten seconds and says how long each took.

## 8. Performance

A day of service: 150 dishes, 60 tables, 400 orders with 3,000 lines, 370 of them paid and
closed. Measured on 2026-12-01 on one machine (Apple M4 Max). **Not measured on a tablet.**

| What | Node, SQLite on a file (`perf.test.ts`) | Chromium, SQLite in WebAssembly, main thread slowed 4x | slowed 6x |
|---|---|---|---|
| Tap a dish: saved on disk | median 0.6 ms, p95 1.2 ms | 11 ms each over 783 in a row | 15 ms each |
| Tap a dish: to the new line painted | | median 18 ms, p95 25 ms | median 24 ms, p95 39 ms |
| Read the floor (60 tables, 30 open orders) | 0.6 ms | | |
| Read one order | 0.02 ms | | |
| Read the menu (150 dishes) | 0.2 ms | | |
| Read a shift's cash (370 payments) | 0.2 ms | | |
| Read all 400 orders of the day, whole | 12 ms | | |
| Save one page of a pull (100 orders) | median 4 ms | 51 ms | 60 ms |
| First load: app, snapshot, the whole day pulled | | 1.3 s | 1.4 s |
| On disk after the day | 3.7 MB | | |

The slowdown is the one of Chromium's developer tools: it holds back the page's main thread
(React, the money rules, JSON), not the SQLite worker. In the iOS simulator on the same machine
the write test saved about 400 changes a second through the native bridge. What none of this
measures is a mid-range Android tablet: its bridge, its flash and its processor. That is H2
and H13, done with the write test on the device; `pnpm --filter @tamal/app bench` repeats the
browser numbers.

## 9. What the next tickets build on this

**#143 (outbox)** is done: section 11.

**#161, #162 (the real push endpoint).** What the device does is in 11.1 to 11.4, and what it
needs said in the contract in 11.9. In short: it repeats a push freely and expects the merge
to make that harmless; it sends `Idempotency-Key` (same key, same documents, new `sent_at`);
it needs one result per document; it obeys `Retry-After`; it must be able to push from an app
that is too old for everything else; and after every push it pulls from its own cursor.

**#141 (pairing and PIN): built** (`08-pairing-and-login.md`). `local/demoPairing.ts` is gone:
`services.pairing` (`pairing/pairing.ts`) gives the sync engine the `{ locationId }` of the
paired device, whoever is at the screen, and sets the folio prefix of `PairResponse.device`.
In a PIN session `session.user.id` is the staff id, so `usePos()` acts as that person. When the
engine reports `unauthenticated` the pairing store asks the server once more and, if it is so,
marks the device un-paired: nothing on the device is deleted, and the outbox waits for the
device to be paired again. The push loop still only knows the session layer as
`AuthProvider.refresh()`, asked once when a push answers `401`: a user means "carry on", null
means "ended" (on a locked device nobody is signed in, so it is always this: the loop stops,
keeps what waits, and goes on when the pairing changes or after its pause), a throw means "no
server". How the two meet is in `08-pairing-and-login.md`, section 7.

Two things #141 changed here. A paired device refuses a database that keeps nothing (in a
browser, the in-memory one SQLite falls back to when another tab holds the file): it says so
instead of opening empty. And the browser driver (`db/drivers/wasm.worker.ts`) waits a moment
for a file that a reloaded page has not let go of, and tells SQLite never to delete the
database when the file is busy, which was its default.

**#164 (floor).** `useLocal(q.floor())` and `usePos().openOrder(...)`. A table is occupied when
it has orders; the amount is `order.totals.total`, "waiting to pay" is what the screen decides
from the order. `q.floor().elsewhere` has takeout and quick sales.

**#165 (order screen), built.** `useLocal(q.menu())`, `useLocal(q.order(id))` and the commands
(`modules/pos/order/`, `05-app-shell.md` section 5). It added `replaceLine`, `removeLine` and
`merge` on `addLine` (section 4, rule 6). The running total is `order.totals`. Two things a
later ticket should know:

- A row of the ticket is not a line: changing an unsent line makes a new one, so the screen
  follows each row back to the line it started as (`modules/pos/order/lines.ts`, `unsentRows`).
  It tells a replacement by its instant: the old line was voided, with `replaced`, at the very
  instant and by the very person that created the new one.
- The voids with `UNSENT_REASON` are not voids of the restaurant: a report of voids, and the
  cash report's `voids_count`, should leave out a void whose line has no `sent_at`.
- **Two devices that change the same unsent line both win.** Each takes the line back and adds
  its own, and the merge keeps both new lines: two waiters who each make "1 taco" into 2 on
  two devices, before either syncs, end with two lines of 2. And a line one device sent while
  another was changing it ends sent, voided as `replaced`, with the other's new line waiting.
  The merge has no way to know that a line replaced another. It needs the contract: a pointer
  from a line to the line it replaced, or a rule for a `replaced` void that meets a `sent_at`.
  Until then it shows on the ticket, and a person fixes it there.
- `cancelIfEmpty(orderId, reason)` cancels an order nothing came of and leaves any other as
  it is, decided on the saved document. The order screen calls it when someone leaves an
  order they opened (`POS_CHOICES.freeEmptyOrderOnLeave`).
- A line that replaces another of the same dish is not refused when the dish is sold out,
  unless it asks for more of it; it takes today's price; and it keeps a line discount.

**#164, #165 (floor and order screens).** Nothing to do for sending: a command saves and the
loop sends. When printing, pass `source: ticketSource({...})` so that a ticket that fails, is
rerouted or reprinted is written on its order (11.7). The header's button and the bar are in
the frame already.

The diagnostics screen's test order is a real order of the device, cancelled when emptied, and
since #143 it reaches the server: keep that screen's order to non-production servers (#145).

## 10. Found in the contract

All three were closed by contract v0.3 (TM-257; `03-api-contract.md`, section 5.5): a push
answers no cursor; a snapshot carries `shift_orders` and `cash_movements`, so an open shift it
brings is complete (`ShiftCashReport.complete: true`) and its expected cash is the server's; a
pull carries `location`. They stay here as what was found and why it mattered.

1. **The cursor of a push skips what it pushed.** `PushResponse.cursor` says "pull from here to
   get the merged documents back", and the mock answers the sequence after the merge. Smallest
   case: on a new mock push one order (cursor `1`); `pull?cursor=1` brings nothing, `pull?cursor=0`
   brings the order. A device that took that cursor would never receive the merged document, nor
   what other devices changed since its last pull. This device only ever moves its cursor with a
   pull.
2. **A snapshot does not carry a shift's cash.** It has the open shifts, but no cash movements
   and no closed orders, and a pull from its cursor brings neither. Smallest case: the demo's
   open shift has two cash movements and a closed order paid in cash; a new device gets the
   shift and none of them, so its expected cash (rule 14) is short. The device marks such a
   shift (`ShiftCashReport.complete: false`); the server's shift report is the one to trust.
3. **A pull cannot change the location.** `PullChanges` has `settings` but not `location`: a new
   receipt header, time zone or cutoff reaches a device only with a new snapshot.

No change to the merge rules was needed.

## 11. Sending: the outbox and the push loop

What is sold on a device reaches the server once, whatever the network, the app or the server
do in between. Three files: `local/outbox.ts` (what waits, and the one push on its way),
`local/push.ts` (the loop, `services.pusher`), `shell/OutboxStatus.tsx` (what a person sees).

### 11.1 How one push goes

1. **Choose and write down.** `outbox.next()` picks the documents of one push and, in one
   transaction, writes which they are, at which revision, a fingerprint of their content and a
   new key (`outbox_batch`). Nothing has left yet.
2. **Send.** `POST /v1/pos/sync/push` with that key as `Idempotency-Key`, the device, the
   location stored on the device and the time of this attempt.
3. **Settle**, in one transaction: a document the server has is taken off the queue only if it
   has not changed since it was sent; a refused one is kept and marked; its flags are kept for
   a manager; the batch is forgotten.
4. **Again** until nothing waits (at most 20 pushes in a row, then a pull first).
5. **Pull**, from the cursor the device already holds. A push gives no cursor (contract 5.5):
   the pull brings back what was pushed, merged, with what the other devices did.

It can be cut anywhere. Before 2 nothing was sent. Between 2 and 3 (no answer, or the app was
killed) the next run finds the batch and sends **the same documents under the same key**; the
server merges by id, so a repeat changes nothing, and a server that keeps keys can answer
without merging at all. After 3 there is nothing to repeat.

The key names a content. If a document of the batch changed meanwhile (a person edited it, or
a pull merged another device's lines into it, which keeps its revision) the batch is forgotten
and a new one is made, with a new key. A document edited **while** its push is in the air stays
on the queue when the answer arrives, because the answer was about an older revision, and
goes in the next push. Nothing is sent again once the server confirmed that very content.

One push at a time: the loop never overlaps itself and the sync engine never runs it beside a
pull. So a document is never in two requests at once and an older version can never overtake
a newer one.

### 11.2 What goes in one push

| Limit | Value | Why |
|---|---|---|
| Documents | 100 (the contract allows 50 shifts, 200 orders, 200 cash movements) | A request that gets through a weak connection in a few seconds |
| Size | 512 kB of documents | The same. A document larger than that goes alone |
| Order | open shifts, then orders and cash movements by the age of their oldest unsent change, then closed shifts | Contract 5.3, rule 11 |

A shift that was closed waits until every payment and cash movement of it has gone, or goes in
the same push as the last of them: the server marks for good (`shift_closed`) a payment that
arrives after its shift was closed. A refused document does not hold its shift back.

### 11.3 Every answer, on purpose

| The server answers | The loop | A person sees |
|---|---|---|
| Results, all taken (`applied`, `merged`, `unchanged`) | Takes them off the queue. Next push, then pull | "Todo enviado" |
| A result with flags (`duplicate_folio`, `sync_conflict`...) | The same; keeps the flags (`outbox_flag`), and follows the order's own flags at every pull | A manager: "Para revisar" in the list, in words. A waiter: nothing (rule 13) |
| A result `rejected` | Keeps the document, with the server's message. Not sent again until it changes or a person asks. The rest of the push is settled as usual | A red bar on every screen, the document in the list with the message, "Intentar de nuevo" |
| `422`: the push does not pass the models | Halves the push until the one document that is wrong is alone, marks that one like a refused one, sends the rest. No pause: the connection is fine | The same as a refused document |
| `413` from something on the way | The same halving | Nothing, unless one document alone is too large |
| No answer: no network, timeout (20 s), a connection that hangs | Same batch, same key, after a pause. Two timeouts in a row: half the batch | The connection bar; "N cambios por enviar. Se vuelve a intentar solo." |
| `429`, `503` | Waits as long as `Retry-After` says (10 minutes at most), whatever happens meanwhile | The same |
| `5xx`, or an answer that is not the API's (a gateway, the login page of a café's wifi) | Tries again with growing pauses | The same |
| `401` | Asks the session layer once (`AuthProvider.refresh()`). Renewed: carries on. Ended: stops, and looks again every 5 minutes and when someone signs in | "Hay que iniciar sesión de nuevo…" (or the bar of an un-paired device) |
| `426`: the app is too old | Stops. Looks again every 5 minutes | "Hay que actualizar la app". Selling goes on; everything stays on the device |
| `409 idempotency_conflict` | Takes a new key, once | Nothing |
| Results that leave a document out | That document stays on the queue; a pause, then again | Nothing, unless it lasts |
| The pull says `reset_required` | The loop runs, then a snapshot is taken whether or not the push got through: what waits is merged with the snapshot, never replaced | "Sincronizando…" if it lasts |

A push that fails never stops the pull after it: the device still hears the others.

### 11.4 Waiting and trying again

- **Pauses**: 2 s, 4 s, 8 s... doubling up to 2 minutes, each cut at random to between half
  and all of itself, so the tablets of a restaurant do not come back in the same second.
- **`Retry-After`** is obeyed, plus up to 5 s at random, and never for more than 10 minutes.
  Nothing shortens it, not even a person.
- **At once**, for one try: when the device's network comes back, when the server answers
  again after at least 10 s away, when the app returns to the front, when someone signs in,
  when a person taps "Enviar ahora". A server that drops one request and answers the next is
  not a reason: the pause stands, or every failure would be retried at once.
- **A change** starts a push 250 ms after the last tap, and 1 s after the first at the latest.
- While it waits, nobody can make it ask: the timer, a sale and the poll all get "waiting".

### 11.5 When the app is not on screen

`platform.lifecycle` says what the system does with the app (`background`) and when it leaves
the front. The moment it leaves, the engine sends what waits, without waiting for anything.

| Where | In the background | So |
|---|---|---|
| iPad, iPhone, Android (`suspended`) | The system stops the app a few seconds after the screen is locked or another app is opened. Nothing is sent until a person opens it again | Sales made with no network stay on the tablet until it is opened with a network. They are safe there: every tap is on disk before the screen shows it (section 7) |
| Mac, Windows (`continues`) | The app keeps running behind other windows and keeps sending. Quitting it stops it | Minimise freely; do not quit before "Todo enviado" |
| Browser (`throttled`) | A tab that is not in front keeps running, slowly, until the browser unloads it | Leave the tab open. The browser may also drop the database itself (section 12) |

**What a cashier sees the next morning** when the tablet was put away with sales unsent: the
app opens on what it had, the header says "3 por enviar", and within seconds of having a
network "Todo enviado". If that was more than 24 hours ago, the bar and the button are red
("Hay cambios sin enviar desde hace más de un día") until they have gone.

**"Safe to close the tablet"** means the header says "Todo enviado" (the list adds "Ya puedes
cerrar la app"). Until then the sales are safe on the tablet, and only there: a tablet that is
lost, broken or wiped before it is opened with a network takes them with it. No background
task is used to send after the app is closed: on iOS it would run when the system likes, if at
all, and a promise the app cannot keep is worse than a plain rule.

### 11.6 What a person sees

- **In every screen's header** (devices that sell only): a small button, "Todo enviado",
  "3 por enviar" or "Revisar envíos", with a red dot when something waited more than a day.
  On a phone, only its cloud.
- **In the connection bar**, only when there is something to say: how many changes are saved
  while there is no network or no server, a push that takes long, changes that cannot go right
  now, a refused document, day-old changes, and "Todo enviado" for three seconds once changes
  that were said to wait have gone.
- **The list** ("Envíos al servidor"), from either: what waits and since when, why, what to do
  on this kind of device, the refused documents with the server's words for support, and for
  whoever has `reports.read` the documents the server flagged.

`useOutboxStatus()` (`local/react.ts`) is the one answer for a screen that wants to say it
too; `q.outbox()` and `q.outboxDetail()` are the queries behind it.

### 11.7 A ticket's trail

`usePos().recordTicket(orderId, kind, what)` writes `print_failed`, `print_rerouted` or
`reprinted` on an order (contract 5.6). Screens do not call it: they say which order a ticket
belongs to when they print (`source: ticketSource({ orderId, staffId, ticket, ... })`,
`printing/trail.ts`) and the print queue's outcome is written by itself, then pushed like any
change.

### 11.8 Proof

- `local/outbox.test.ts`, `local/push.test.ts`: the queue and the loop as a state machine,
  every row of the table above.
- `local/push.property.test.ts`: 150 random scripts (fast-check) of two or three devices
  against the real mock API. People sell, edit, charge, move cash and close drawers; pushes
  lose their request or their answer, arrive twice, arrive again much later; the app is killed
  before and after the server took a push; an order is edited while its push is in the air.
  Afterwards every device holds the server's documents byte for byte, every order, line,
  payment, shift and cash movement anyone made is on the server once, nothing was refused,
  nothing was sent again after it was confirmed, no key named two contents, and no payment
  was marked as arriving after its drawer was closed. `TAMAL_PROPERTY_RUNS=2000` for more.
- `local/mock-api.test.ts`: the ticket's own checks (twenty orders sold with no network, the
  same push twice, a cursor the server never gave).
- `e2e/outbox.spec.ts`, Chromium and WebKit: a shift with no network, the page killed between
  sending and hearing the answer, a server that asks to wait, a refused document, a cursor the
  server does not know, day-old changes; axe and pictures of each state.
- The desktop and iOS end-to-end runs check that the installed app's orders were on the server
  before it was killed.

### 11.9 Found in the contract

Nothing in the merge rules had to change. What the contract does not say yet:

1. **`Idempotency-Key` on the push.** The contract gives the push none ("idempotent by
   design"). The device sends one anyway, the same for every attempt at the same documents; a
   server that ignores it is still correct. If the server keeps keys, the key must stand for
   the **documents**, not the bytes: `sent_at` is new on every attempt (the server measures
   the device's clock with it), so a retry is never byte for byte the first request.
2. **`426` and the push.** "The app must update, after pushing its outbox" (section 2) only
   works if a push from an old app is still taken. Nothing says the push is exempt from the
   version check. If it is not, a device that was offline over a forced update can never
   deliver what it sold.
3. **A refused document has only words.** `PushResult.message` is free text. The device
   cannot tell "another location" from "an amount too large", so it cannot tell a person what
   to do, only show the words. A `code` beside the message would fix it.
4. **How large a push may be.** The limits are counts (200, 50, 200). Two hundred orders of a
   long service can pass a megabyte, and what is in front of the API may refuse that. The
   device keeps to 512 kB; the contract should name the size the server takes.
5. **`429`, `503` and `Retry-After`** are not in the error table. The device obeys them. For
   the web build the API must also list `Retry-After` in `Access-Control-Expose-Headers`, or a
   browser hides it (the mock does not list it).
6. **A payment for a shift the server has not seen.** Rule 11 asks for the shift before or
   with its payments, and for the payments before or with the push that closes it. A drawer
   opened and closed with no network, with more payments than one push carries, cannot do
   both: the device sends the payments first and the closed shift last. The merge engine
   takes a payment for an unknown shift without a word today; the contract should say so.

## 12. Limits

- Nothing is sent while the app is suspended (iOS, Android) or quit: section 11.5.
- A document the server refuses stays on the device until someone deals with it; there is no
  way to discard one from the app, on purpose.
- The server's flags are shown for the documents this device sent. The whole list is the back
  office's (`GET /v1/orders?flagged=true`).
- The web POS can lose its database to the browser; it is a fallback (`04-client-stack.md`).
- Merging two orders into one (`merged_into_order_id`, #170) has no command yet.
- Permissions (who may void or discount) are not checked on the device: the command records
  `by` and `authorizedBy`, the server flags `permission_missing`. #168 asks for the PIN.
