# @tamal/money

The money rules of Tamal for the client: a POS device computes, offline, exactly the centavos
the server will compute. It is `tamal_contracts.money` (Python, `packages/api-contracts`) ported
function by function; the rules are in `docs/tamal/03-api-contract.md` section 4. If the two
ever differ, the server stores its own amounts and flags the sale `totals_mismatch`, so "almost
equal" is a bug.

Pure functions on the types of `@tamal/api-client`. No runtime dependency (only types are
imported), no build step, safe in a browser, a webview and Node.

## How a screen uses it

**One call per change of the order, never per render.**

```ts
import { computeOrder } from '@tamal/money';

// where the order changes (the store, a reducer, the local database), not in a component
function addLine(order: Order, line: OrderLine): Order {
  return computeOrder({ ...order, lines: [...(order.lines ?? []), line] });
}
```

`computeOrder` returns a new order with every amount filled in: `line.amounts` of each line,
`check.totals` and `check.status` of each check, and `order.totals`. The order it was given is
not changed. Keep the result; the screens only read it.

**A screen never does money arithmetic.** No `+`, `*`, `/` or `%` on an amount, a quantity, a
percentage or a rate, in any component, hook or selector: not a subtotal, not "what is left to
pay", not a tip suggestion. If the number is not in the computed order, it belongs in this
package, with a test, and in `money.py` if the server needs it too. Turning centavos into text
(`$28.00`) is formatting, not arithmetic, and has one place of its own.

What the caller prepares before `computeOrder` (contract section 5.3, rule 6):

- Lines in the order every merged document has: by `created_at` (the instant, not the text),
  then by `id`. The leftover centavos of an order discount go to the earlier line.
- In an equal split, each check's `equal_part`, and the checks the split left out numbered
  after the others. `computeOrder` does not write `equal_part` or `seq`; it reads `seq` to
  decide which checks get the leftover centavos.

## Functions

Same names as `money.py`, in camelCase.

| Function                                                                                  | What it gives                                                            |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `computeOrder(order)`                                                                     | A copy of the order with every amount and every check status recomputed. |
| `totalsMatch(order)`                                                                      | True when the amounts on the document are the ones the rules give.       |
| `lineGross(line)`                                                                         | qty x (unit price + modifiers), rounded half up once.                    |
| `discountAmount(base, discount)`                                                          | What a discount takes off, never more than `base`.                       |
| `taxIncluded(net, rate)`                                                                  | The IVA inside an amount that already includes it.                       |
| `splitEvenly(total, parts)`                                                               | Equal parts; the first ones take the leftover centavos.                  |
| `allocate(total, weights)`                                                                | Shares in proportion, by largest remainder; ties to the earlier one.     |
| `checkStatus(totals)`                                                                     | `paid` when something was paid and nothing is due.                       |
| `expectedCash({ openingFloat, cashPayments, cashIn, cashOut, withdrawals, corrections })` | What should be in the drawer.                                            |
| `roundHalfUp(value)`                                                                      | A decimal string to the nearest integer; a half goes away from zero.     |

## Exact by construction

No float is ever involved. A decimal string is read as an integer at a fixed scale, every sum,
product and division is done on `bigint`, and an amount is a `number` only when it comes in and
when it goes out, checked both times. Nothing in between can overflow.

| Value                                                | Read as         | Exact up to                                      | Beyond it    |
| ---------------------------------------------------- | --------------- | ------------------------------------------------ | ------------ |
| Money (centavos)                                     | integer         | ±(2^53 - 1), about 90 trillion pesos, in and out | `MoneyError` |
| Quantity                                             | millionths      | 999999999999.999999; above 0                     | `MoneyError` |
| Discount percent                                     | ten-thousandths | above 0, at most 100, 4 decimals                 | `MoneyError` |
| Tax rate                                             | ten-thousandths | from 0 to 9.9999, 4 decimals                     | `MoneyError` |
| Unit price with its modifiers                        | integer         | ±(2^53 - 1) centavos                             | `MoneyError` |
| Count (times a modifier is taken, number of a check) | integer         | 1 to 9,999                                       | `MoneyError` |

These are the limits of the contract (`MONEY_LIMITS`; contract sections 1 and 4), and the
server's models enforce the same ones: nothing is ever rounded to fit, and what one side
refuses the other refuses. Zeros that change nothing (`"01.50"`) are not counted. A
`MoneyError` means the order has a fact the server refuses too: a quantity of 0, a number
where a decimal string belongs, a negative tax rate, a tip below 0, cash that is not
`amount + tip + change`, a line that points at a missing check. Check what a person types
before it becomes a line, and treat the error as a bug to report, not as something to show the
waiter.

One thing is refused here that the server lets through, on purpose: a line or a payment id
used twice in one order. The server keeps the first (that is how its merge works); a device
never has a reason to send one.

## Tests

```bash
pnpm --filter @tamal/money test
```

- `vectors.test.ts`: the hand-checked cases of `packages/api-contracts/vectors/totals.json`,
  read from that file (the one Python reads).
- `money.test.ts`: each function, the edge cases by name, and what is refused.
- `properties.test.ts`: for random orders, the lines and the checks always add up to the order.
- `differential.test.ts`: random orders computed here and by the Python reference
  (`reference/server.py`, started with uv), compared amount by amount; an order with a fact
  beyond a limit must be refused by each of the two, and one with facts exactly at a limit
  computed by each; and what this package computes is pushed through the server's merge
  without a `totals_mismatch`. The seed is fixed, so a run is reproducible:
  `TAMAL_MONEY_SEED` and `TAMAL_MONEY_RUNS` change it. Without uv these tests are skipped on a
  laptop and fail in CI.

To change a rule: change `money.py` and its vectors first (both devs approve contract
changes), then port the change here; the differential test fails until the two agree again.
