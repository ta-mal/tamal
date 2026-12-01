# @tamal/pos-documents

The client's half of the POS sync contract (`docs/tamal/03-api-contract.md`, section 5), as pure
functions on the types of `@tamal/api-client`: how a device changes an order, a shift or a cash
movement, and how it merges what the server sends with what it has not pushed yet.

No database and no network. The app's local store (`apps/app/src/local`) calls these and saves
what they return; a screen never calls them (`docs/tamal/06-local-data.md`).

## Changing a document (`orders.ts`, `shifts.ts`)

```ts
import { addLine, openOrder, voidLine } from '@tamal/pos-documents';

const actor = { by: staffId, deviceId, now: Date.now() };
let order = openOrder({ location, folio: 'B-0017', channel: 'dine_in', table }, actor);
order = addLine(order, { item, groups, options: [{ optionId }] }, actor);
order = voidLine(order, lineId, { reasonCode: 'wrong_item', wasPrepared: false }, actor);
```

Each function takes the document as it is and gives back the document as it becomes. They are
where the rules of section 5.3 live, so the code that calls them cannot break one:

| Rule of the contract | Where |
|---|---|
| Ids come from the device, UUIDv7, never reused | `uuidv7` (they also sort in the order they were made) |
| A line, a payment, an event is added and never rewritten | there is no function that edits one: `replaceLine` takes an unsent line back and adds another in the same step, and `addLine` with `merge` does it to join identical unsent lines |
| A line no station received leaves without a reason from the restaurant's list | `removeLine`, `replaceLine`: a void with `UNSENT_REASON`, refused once the line was sent |
| A fact that changes moves its own clock, never backwards | `nextClock`: the device's time, or 1 ms after the clock it had |
| Set-once facts are set once | `voidLine`, `sendLines`, `reversePayment`, `closeShift` leave what is already set |
| A change of the split is one action | `moveLines`, `splitEqually`, `unsplit` |
| Compute before you push, in the merged form | every function ends with `canonicalOrder` |
| A closed order has `closed_at`; a reopening is a new step | `closeOrder`, `cancelOrder`, `reopenOrder` |
| No blank text | notes and labels are trimmed, and `null` when nothing is left |
| A line keeps the short name it was sold with | `addLine` copies `MenuItem.short_name` |
| What happens to a ticket is an event of its order | `recordTicket` (`print_failed`, `print_rerouted`, `reprinted`) |
| No count beyond 9,999 | a seat, the guests, the parts of a split, a reopening are checked |

A function with nothing to change gives back the very object it was given. What it refuses, it
throws as a `PosError` with a `code`: a rule the person at the screen can act on
(`item_unavailable`, `modifiers_required`, `order_has_due`, `amount_over_due`, `check_in_use`...)
or `invalid`, which is a bug in the caller. A `MoneyError` of `@tamal/money` is a bug too.

Two choices worth knowing:

- A required modifier group counts how many times its options were taken (the sum of `qty`),
  against `min_select` and `max_select`.
- A payment can never be above what its check still owes (`amount_over_due`): what is handed
  over beyond that is change, worked out from `tendered`, or a tip.

## Merging (`merge.ts`)

`mergeOrder(server, local)`, `mergeShift(server, local)`, `mergeCashMovement(server, local)`
and `canonicalOrder(order)` are `tamal_pos_core.merge` (`packages/pos-core`, Python) ported
function by function. The device needs them for one case: a pull brings the server's version of
a document that also has changes here that were not pushed yet. It then keeps the merge of the
two, which is what the server will hold once the push arrives.

There are two implementations of the same rules, on purpose (the device must merge with no
network). What keeps them the same:

1. **`differential.test.ts`** plays random moves on pretend devices (`testing/sim.ts`) and asks
   the real engine in Python (`reference/server.py`, started with uv) what it makes of them:
   what one device writes is stored exactly as written, with no `totals_mismatch`; two devices
   end the same whichever pushes first; what a device merges here is what the server ends
   with; and versions that break the contract (rewritten lines, clocks set by hand, ties) merge
   to the same document here and there. The seed is fixed, so a failure in CI is the same on a
   laptop: `TAMAL_MERGE_SEED` and `TAMAL_MERGE_RUNS` change it. The test also counts what the
   random runs reached (ties, two devices changing one fact, a check left out of the split) and
   fails if they stopped reaching it. Without uv it is skipped on a laptop and fails in CI.
2. **The tables in `merge.ts`** (`ORDER_FIELDS`, `LINE_FIELDS`, `PAYMENT_FIELDS`,
   `CHECK_FIELDS`, `SHIFT_FIELDS`, `CLOCKS`) name the rule of every field of the contract's
   models. They are typed against the generated models, so a field added to the contract does
   not compile here until someone gives it a rule.
3. **The server stays the authority.** Whatever the device merged is merged again by the server
   when it is pushed, and the device takes the server's document as it comes once nothing is
   pending. A difference between the two would show for a moment on one screen; it could not
   change what the server stores.

To change a merge rule: change `packages/pos-core` and the contract first (both devs approve),
then port the change here; the differential test fails until the two agree again.

Ties are settled by comparing values as text, so the text must be the server's: `instant.ts`
writes an instant as the server's models do (`wireInstant`), `text.ts` writes JSON as Python
does (`pythonJson`) and orders strings by code point (`compareCodePoints`).

## Tests

```bash
pnpm --filter @tamal/pos-documents test
```

- `instant.test.ts`: instants, the business date, the server's text forms, ids.
- `merge.test.ts`: each merge rule with the answer written out.
- `differential.test.ts`: the above against Python, on random orders.

The commands that use these functions are tested with a real database in
`apps/app/src/local/*.test.ts`.
