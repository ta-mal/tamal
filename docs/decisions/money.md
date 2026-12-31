# Money

Owner: both founders. Rules: `docs/tamal/03-api-contract.md` section 4, `tamal_contracts/money.py`, `packages/api-contracts/vectors/totals.json`, `packages/money`.

## Now

Status (2026-12-27): the back office's sales are net of dish refunds, on the day of the refund (TM-1687); card fees are by card terminal, each with its percentage (TM-1400, contract v0.73.0, waits on ERMO's approval); inventory shortages (TM-1375, contract v0.71.0) and waste (TM-1356, contract v0.69.0) are subtracted from the profit, both wait on ERMO's approval; a cost the statement counts as $0 is always said (TM-1376), and so are unlinked purchases and held orders (TM-1377); delivery app commissions have a ready expense category (TM-1378); integer centavos; prices include IVA; one totals engine; POS sales facts take its amounts, within provisional plausibility bounds that wait on ERMO (TM-291, on main with #332).

- 2026-12-30: #2238 (in progress, branch `TM-2238`, no migration): Reportes shows up to a year, by day, week or month (entry below).
- 2026-12-30: #2237 (in progress, branch `TM-2237`): Reportes adds Forma de pago. All four tables date dish refunds by the same business day.
- 2026-12-29: on main once #2216 (TM-2063) merges (no contract change, no migration): Reportes > Cortes in the back office ("Turnos de caja" until TM-2062) lists the closed cortes and opens each with the account its expected cash is summed from (entry below, proposed).
- 2026-12-29: on main: #2096 (TM-2055, no contract change, no migration): the app and the assistant say "utilidad", never "ganancia" (entry below, proposed).
- 2026-12-27: #1687 (in progress, branch `TM-1687-refunds-in-sales`, no contract change, migration `20261229050100_sales_dish_refunds.sql`): daily sales, product mix, the income statement and the dashboard subtract dish refunds on the day they were refunded (entry below, proposed). Waits on the open question "A period that refunded more than it sold".
- 2026-12-27: #1605: a remade dish's ingredients are in the statement's waste and in "Dinero perdido", once, and never in the sales cost (`data-model.md`, "A remake takes its ingredients from stock as waste", proposed).
- 2026-12-24: #210 (in progress, branch `TM-210-money-lost`, contract v0.91.0, no migration): "Dinero perdido" in Finanzas, each peso once (entry below, proposed).
- 2026-12-24: #212 (in progress, branch `TM-212-alerts`, contract v0.90.0, migration): the four alerts, with the figures of Conteos and Costos (entry below, proposed).
- 2026-12-24: #208 (in progress, branch `TM-208-count-differences`, no contract change, no migration): what each count found missing, in units and pesos (entry below, proposed).
- 2026-12-24: #202 (in progress, branch `TM-202-supplier-invoices`, contract v0.86.0, migration): an invoice line saved as an expense is subtracted once and leaves the "compras sin insumo" sentence (entry below, proposed).
- 2026-12-17: #175 (in progress, branch `TM-175-cash-leftovers`, no contract change): the corte of a closed shift says when the shift is held (entry below, proposed).
- 2026-12-15: #1000 (in progress, branch `TM-1000-caja-cap-notice`, no contract change): Caja's too-big notice also names the float and the movements, an open close sheet shows it, and the #994 "Recorded by" line is corrected by an entry (entries below, proposed).
- 2026-12-15: #994 (in progress, branch `TM-994-caja-cap-message`, no contract change): Caja shows a plain Spanish notice and keeps the close off when the drawer sum passes the money cap (entry below, proposed).
- 2026-12-14: #718 (in progress, branch `TM-718-corte-parity`): the tablet's corte equals the server's report on shared cases (entry below, proposed); the lists are #832.
- 2026-12-15: #832 (in progress, branch `TM-832-corte-lists`, contract v0.54.1 for the shared vectors only, no migration): the tablet's corte lists strays, changes after the close and payments into a closed shift; `moved_sales` stays the server's; the outbox counts unsent shifts and cash (entry below, proposed).
- 2026-12-14: #732 (in progress, branch `TM-732-totals-mismatch-list`, contract v0.35.0): a shift flagged `totals_mismatch` is listed in the manager's review list as "recount needed" and cleared with the same `clear` (entry below, proposed).
- 2026-12-14: #858 (in progress, branch `TM-858-big-tip-pin`, contract v0.46.0, migration): a tip over 30 % of the check needs `pos.discount` or a manager's PIN; the server stores a big tip with no valid proof and flags it (entry below, proposed).
- 2026-12-14: TM-173 transfer slice (in progress, branch `TM-173-payments-gaps`, no contract change): the tablet takes transfer and other payments with a typed reference; a payment with no open shift stays refused (entry below, proposed). Left for #173: a manager PIN for a big tip (#858).
- 2026-12-14: #718 (part of, in progress): a shift close with no count or a count that does not add up is stored and flagged `totals_mismatch`, never refused (entry below, proposed).
- 2026-12-13: TM-173, first slice (in progress, branch `TM-173-payments-cash-card-transfer-mixed`): the tablet takes cash and card payments, partial and split, with a tip and the change, saved locally and pushed with the order (entry below, proposed). Left for #173: transfer and other, reversals, permission checks.
- 2026-12-07: on main: the totals engine on the server and in the client with shared test cases, compared on random orders (#278).
- 2026-12-07: TM-291 (on main with #332, 2026-12-08): the sales facts of a POS order take their amounts from the totals engine; the value of a voided line is computed with the same functions (entry below).
- 2026-12-07: TM-291 round 2 (same branch): provisional plausibility bounds hold implausible POS orders out of the sales facts; a paid ticket whose payments do not add up to its total keeps its sale and is listed for a look (entries below). Follow-up: a line price is not checked against the menu price (#310).
- 2026-12-08: TM-377 (branch `TM-377-shift-report-edges`, contract v0.10): a closed shift keeps the money its cashier counted: a payment reversed after its close stays in its `by_method`, tips and expected cash (so its difference does not change) and is listed in `ShiftReport.after_close`; no refund is taken out of any drawer yet, because a reversal names no shift. Round 2 of the review (M2): a payment taken after the close is in none of the closed shift's money (it was not in the drawer that was counted) and is listed in `after_close`; the code now matches the contract text, which the sources support (money counts where it is taken). Round 3 (R2-M1): such a payment's cash went into the register's drawer, so it is money of the shift opened next on that register and open then (`tamal_pos_core.drawer_of`), else still of the closed shift, whose difference then changes by exactly the listed row; listed in the closed shift's `after_close` (`drawer_shift_id`) and the next shift's `paid_into_closed`. The day's expected cash over its shifts is the floats, all live cash into the location's shifts and the movements, in centavos. Proposed: `pos-sync.md`, "A closed shift's report is what its cashier counted".
- 2026-12-08: TM-358 (on main with #381, contract v0.9): an order paid in two shifts counts its sale once, in the shift of its closing payment, and each drawer keeps its own payments' cash and tips; no amount is split or rounded per shift. Proposed: `pos-sync.md`, "A sale counts in the shift of its closing payment".
- 2026-12-07: TM-291 round 3 (same branch): a payment reversed after the close leaves the order `sync_conflict`, so its facts are held until the money is settled or a manager clears it (`pos-sync.md`, "Flagged changes hold the sales facts at their last clean version"); after a clearance the entry "A payment reversed after the close keeps the sale and asks for a look" applies.

## Open questions

### 2026-12-30 · A stored bill outside the contract: two totals for the same dates (TM-2238)

- Question: `group_by=day` counts such a bill when it needs no rule of its own (it is added up in the database); hour, dish, waiter and payment method read its document and leave it out (logged). The tables of Reportes then never match the figures for any period that holds it. Reproduced by setting `pos_check.in_split` to false by hand. No push that makes one was found (every pushed document is validated; the merge does not validate its result again, so none is not proven): a bill stored before a limit of the contract, or changed by hand, can be one.
- Why not fixed: the database does not guarantee most of the contract (the JSON of modifiers, discounts, allergy and event data, the checks of a split, the upper bounds of money). Repeating it in SQL is a second contract to keep in step.
- Options: A) read every document by day (measured 170 µs and 27 KB a bill: over 13 s and 2 GB for 73,200); B) route only the split's cross-row rules to the document path (cheap, catches the reproduced case, not the rest); C) a stored verdict written by the push and a backfill (a migration; does not see changes by hand); D) the answer says how many bills were left out and the screen says so instead of retrying (a contract change).
- Who decides: Arturo.

### 2026-12-27 · A period that refunded more than it sold

- A day with only a refund has negative sales, and the contract cannot say it: `StatementLines.net_sales` is `NonNegativeCents`. Today the income statement and the dashboard show such a period as $0 with the sentence "Se devolvió $25.86 sin IVA más de lo que se vendió: las ventas se muestran en $0"; the facts, and any longer period, are right. Options: (a) `net_sales` becomes `Cents` and the statement shows the negative figure, so its days always add up to its total (recommended; the $0 and its sentence go away in `app.read_income_statement`); (b) keep $0 and the sentence. Decides: both founders (a contract change). Discussed: #1687.

### 2026-12-07 · Confirm the plausibility bounds on POS sales facts

- The bounds in the entry "Plausibility bounds on POS sales facts" are the agent's, provisional: a line's quantity at most 9999, a unit price at most 100,000.00 pesos, a line and a ticket at most 1,000,000.00 pesos, and a location-day's POS sales at most 10,000,000.00 pesos. An order past one is stored but its facts are held (gap `out_of_bounds`). Options: confirm them, or give other values (each is one line in `app.pos_sales_bounds`). Decides: ERMO. Discussed: TM-291 (#291), `handoffs/issue291-security.md` F4.
- Pay-at-table commission is in `product-scope.md`, "Pay-at-table QR".

## Decisions

### 2026-12-30 · Sales by business day, up to a year (TM-2238)

- Status: active
- Decided by: Arturo (issue #2238, "Decisiones que aplican"). The points marked (proposed) are the ticket's assumptions or the branch's. ERMO has not reviewed the contract change.
- Why: Reportes asked for one report per day or week, at most 14, so "Este año" stopped working in April.
- What it means:
  - `GET /v1/reports/sales?group_by=day` answers up to 366 days; hour, dish, waiter and payment method keep 7. Each day is what the report of that day alone says, to the centavo. The screen adds days into weeks or months, and the average ticket is the period's sales over its bills, never an average of averages.
  - No migration. The server adds up the plain bills in the database from the POS tables and reads the documents only of the bills that need the rule (merged, dish refunds, partial voids). The sales facts were not used: they hold no open bill's tip, nothing before the cut-over, only the last clean version of a held bill, and no carried voids.
  - Measured on a generated year of 73,200 bills: reading every document took about 170 µs and 27 KB each (over 13 s and about 2 GB); the facts answered in 0.05 s; the chosen way in about 0.6 s with 200 MB.
  - (proposed) Up to 14 days are drawn by day, up to 14 weeks of Monday by week (92 days always fit, 98 sometimes) and more by month, as Finanzas does.
  - Not accepted, open (see "Open questions"): a bill whose stored document is outside today's contract is left out of the other groupings, and by day a plain one is counted, so the two totals differ.
  - It replaces point 3 of [Reportes: Ventas and Cortes by dates (TM-2062)](product-scope.md#2026-12-30--reportes-ventas-and-cortes-by-dates-tm-2062) (no figures by day, at most 92 days). The answer is read in one statement, so a push that lands meanwhile is all in or all out.
- Links: [#2238](https://github.com/ta-mal/tamal/issues/2238), `apps/api/src/mermia_api/v1/sales_report.py`, `packages/pos-core/src/tamal_pos_core/day_sales.py`.

### 2026-12-30 · Sales by payment method and the day of a dish refund (TM-2237)

- Status: active
- Decided by: Arturo (issue #2237, "Decisiones que aplican", only the unmarked rules below, and in chat on 2026-12-30 for "Vendidos" and the $0 bill). ERMO has not reviewed the contract change.
- Why: the owner needs to see what sold by method and the same amount in every table when a dish from an earlier bill is refunded.
- What it means:
  - Only closed bills count as sales. Each payment contributes its `amount` to its own method, excluding change. Tips have a separate column and never count as sales.
  - All four tables deduct dish refunds on the refund's business date within `REFUND_REACH_DAYS`. The payment named by `DishRefundData.payment_id` determines the method. The API and mock use `day_sales` in integer centavos.
  - In dated dish rows, deduct returned paid units only when both the bill and the refund fall within the requested business dates. Refunds of earlier bills still reduce sales in centavos on the refund date.
  - (proposed) Exclude reversed payments and QR payments in review. Apply payments in time and id order up to the discounted bill total. Count a bill once in each method a standing payment names, even when a late discount leaves that payment no sale, and once overall. Show "Sin cobro" for a shortfall.
  - (Arturo, 2026-12-30) A closed $0 bill (a courtesy) that no standing payment names also goes under "Sin cobro", as one bill and $0. With a standing payment it stays with that method.
  - (proposed) Include tips on open bills. Deduct returned tips from the method and the total independently, each down to zero. The rows' tips can therefore sum to more than the total.
  - (proposed) Reportes requests separate dated refunds with `item_refunds_by_date=true`. The default preserves the installed tablets' ranking. Use "Sin platillo" for refunds over the rule or when only part of a whole-bill refund falls in the period.
- Links: [#2237](https://github.com/ta-mal/tamal/issues/2237), `docs/tamal/03-api-contract.md` ("Today's sales"), `packages/pos-core/src/tamal_pos_core/day_sales.py`.

### 2026-12-30 · Costos follows the menu's price the same day, and leaves the extras out: TM-2064

- Status: active
- Decided by: Arturo (2026-12-30, asked before writing the migration). ERMO has not reviewed it.
- Why: after a new price or IVA, Costos showed the new price with the profit and percentage of the old one until the next day; and an imported extra with a price was one more dish without a recipe.
- What it means:
  - `app.dish_costs` works out the price without IVA from `menu_item_price`, whose rows are dated, so a past day keeps the price it had. The cost still comes from the day's `dish_cost_snapshot`.
  - An item of kind `modifier` is not a dish: it is not listed, counted, or an alert of a dish over its target.
  - `dish_cost_snapshot` is not rewritten when a price changes: what reads its `price_net`, `margin` or `food_cost_pct` directly still has the day's first figures.
- Links: #2064, `supabase/migrations/20261230150000_dish_costs_current_price.sql`.

### 2026-12-29 · A corte in the office shows every line its expected cash is summed from: TM-2063

- Status: proposed (Arturo decided the account and its words; ERMO has not confirmed; "Sin detalle" was filled in by his agent)
- Decided by: Arturo (ticket #2063, "Decisiones que aplican").
- Why: the difference of a corte did not say where it came from.
- What it means:
  - It reads float + cash sales + what came in - what went out - withdrawals = "Debía haber", then "Se contó" and "Faltó", "Sobró" or "Cuadra" with the amount. Every line is a figure of `GET /v1/shifts/{id}` or the sum of its rows of one kind (the waiters' cash at the table, the cash refunds); "Debía haber", "Se contó" and the result are the API's own.
  - What the report has no figure for (rows past its 50, and some receipts of a waiter's cash: from before v0.93, or for more than she still held) is its own line, "Sin detalle", never hidden in another. A test names the 6 cases of `vectors/shift_report.json` that have it; in every other one below the money cap the lines alone add up to the API's `expected_cash`.
  - The report names the waiter who holds cash and the one each receipt or write-off is of (`staff_names`, server and tablet).
  - Only closed shifts are asked for, so an open drawer's expected cash is never on this screen (the blind count, #1666).
- Links: #2063, #2022, `apps/app/src/modules/erp/reports/corte.ts`.

### 2026-12-29 · The owner's word is "utilidad": TM-2055

- Status: proposed (Arturo decided it; ERMO has not confirmed)
- Decided by: Arturo (ticket #2055, "Decisiones que aplican").
- Why: the owner and their accountant say "utilidad"; two words for one figure confuse.
- What it means:
  - Visible text says "utilidad" where it said "ganancia" or "ganaste", and "pérdida" for a result below zero. Fields and permissions keep their names.
  - The router still understands an owner who writes "ganancia"; the replies say "utilidad".
- Links: #2055, `GLOSSARY.md` ("Utilidad").

### 2026-12-27 · A dish refund is subtracted from the sales on the day it was refunded: TM-1687

- Status: proposed (Arturo decided it; ERMO has not confirmed)
- Decided by: Arturo (in chat, 2026-12-27, recorded by his agent): option A, by the date of the refund and not of the sale. How each case below behaves was filled in by his agent.
- Why: since #1679 the corte lists refunds, but the back office still counted the dish as sold. Subtracting on the sale's day would change reports the owner already saw.
- What it means:
  - A dish sold on Saturday and refunded on Monday lowers Monday, in money and in units; Saturday does not change. The date is the business date of the refund's own time (the location's cutoff when it was first counted; a later change of the cutoff does not move it), at the bill's location.
  - The money is what the corte counts (`tamal_pos_core.dish_refund.standing_refunds`), so both agree to the centavo. The IVA goes back with it: a line refunded unit by unit gives back exactly its own IVA.
  - The number of tickets does not change, a tip given back is no sale, and the discounts given stay as given.
  - The food was used: the recipe's cost, the stock and the food cost percent keep the refunded dish. A dish refunded as many times as it was sold stays in the ranking with its cost as its loss.
  - The card fee stays: the statement does not guess that the terminal gives it back.
  - A bill held for review keeps its last clean figures, so a refund with no proven manager, or one over the rule, is subtracted when a person clears it: until then the corte lists it and the back office does not. Reopening the bill takes its sale and its refunds out together.
  - A refund the rule does not give (over, once cleared) takes off the money that was given back and no dish, so the product mix then subtracts less than the daily sales and never more units than were sold.
  - A bill merged into another keeps its own refunds, once.
  - "Devolver toda la cuenta" (#1851) writes one part per payment: each part's money is subtracted, and the dishes and their IVA once.
  - Refunds stored before this change are picked up by the hourly job, on the day they were made.
  - Known limit: a refund of a bill dated before the branch's cut-over is not subtracted, whatever day it was made: Soft Restaurant's data counts that bill, and its Tamal order has no sales facts to take it off.
  - Sales of $0 or less have no food cost percent nor margin percent, and a dish given back more often than it was sold is not among the most or least sold.
- Links: #1687, #1679 (`pos-sync.md`, "A dish refunded on a closed bill"), `supabase/migrations/20261229050100_sales_dish_refunds.sql`, `apps/api/src/mermia_api/pos/sales_facts.py`, `apps/api/tests/pos/test_sales_facts_refund_db.py`, `supabase/tests/99_sales_dish_refunds.test.sql`.

### 2026-12-24 · What counts as money lost, each peso once: TM-210

- Status: proposed
- Recorded by: the TM-210 PR (author p0sin; no review yet). The rules and the card ("Total y tres partes") were approved by Arturo (issue #210).
- Why: the owner reads one figure as money that left the business, so it must agree with Conteos and the income statement and never count a kilo twice.
- What it means:
  - The parts are the net shortages over tolerance of the month's counts, the income statement's waste, and what was paid over the cost before by each purchase that raised it 20 % or more. The rules are in the contract, section 4, "Money lost".
  - A kilo bought at the new cost and then missing or wasted is already in the other parts at the new cost, so it leaves the rise. Beef from $0.10 to $0.15 the gram, 1,000 g bought, 200 missing and 200 wasted since: the rise is 600 g, $30.00.
  - Each lost kilo comes off one rise, the newest purchase first; only what is left goes on to the rise before. From $0.10, 1,000 g at $0.15 and 1,000 g at $0.20, then 1,000 g missing at $0.20: the second rise is all in the shortage and the first keeps its $50.00.
  - A kilo lost at the old cost or less holds nothing of the rise and takes nothing off it.
  - A purchase is compared with the last cost set before it, a receipt of the same morning included: a receipt is a purchase, not a cost typed by hand. A cost really typed by hand still wins over an invoice of that day.
  - The figure has its own route and is not in the dashboard's answer (`detected_losses` stays null), so Resumen never waits for it.
  - The rise is taken from what was paid, not from the unit cost, which is rounded.
  - Only the days asked are looked at: what is missing or wasted next month does not change this month's rise.
  - With no count there is no total and no zero, but an invitation to count. With some branches counted the total says it is incomplete.
  - The subscription price beside it (asked in the issue) is left out: it is not in the approved design, and the system does not hold it.
- Links: #210, `packages/api-contracts/src/tamal_contracts/losses.py` and its `tests/test_losses.py`, `apps/api/tests/pos/test_losses_route_db.py`.

### 2026-12-24 · When an alert starts, comes back and ends: TM-212

- Status: proposed
- Recorded by: the TM-212 PR (author p0sin; no review yet). The rules and the screen ("Lista corta") were approved by Arturo (issue #212).
- Why: an alert a day per problem is noise, and an alert that disagrees with Conteos or Costos is not believed.
- What it means:
  - Four kinds: a stock under its minimum (not at it), a cost that rose 20 % or more against the one before it (falls say nothing), the shortages over tolerance of a count (the "Faltó" of Conteos, not every difference), each ingredient until it is counted again there (Arturo, 2026-12-24), and a dish over its effective food cost target (the figures of Costos).
  - The cost of a day is the last one set for it, so a purchase corrected the same day is not a rise. The ratio is rounded to four decimals, because a cost is (0.666667 to 0.8 is 20 %). A rise lasts until the cost is less than 20 % over what it was; another rise of 20 % meanwhile is the same alert, told against the newer cost.
  - One alert per problem. Seen, it is open again only when worse as people read it: more centavos per kg, L or piece, a margin a tenth of a point lower, or a low stock at 0 or less. A count's shortage that changes with a late sale does not reopen it.
  - What ended is forgotten: the next time is a new alert, also when a stock recovered and fell again between two reads (the ledger says so).
  - The day a price rose is not the problem: an invoice entered late or cancelled moves it and a seen alert stays seen. It is a new one only if the cost went under the line and rose again with prices entered after the row was last written.
  - Marking as seen says what was on screen (`level`); if it is worse by then, it stays open. A manager of one branch may mark a price, which is the whole restaurant's; `support` marks nothing.
  - The rules run when the alerts are read (`GET /v1/alerts`, the dashboard), never on a sale. The earlier plan's rules (15 % either way, one row a day) stay in the database unused, and their rows are not shown.
- Links: #212, `supabase/migrations/20261225110000_alerts.sql`, `apps/api/tests/pos/test_alerts_route_db.py`, `docs/tamal/03-api-contract.md` section 6.

### 2026-12-24 · What a count found missing is what the ledger says now: TM-208

- Status: proposed
- Recorded by: the TM-208 PR (author p0sin; no review yet). The screen ("Último conteo") was approved by Arturo (issue #208, comment of 2026-12-24).
- Why: the Conteos screen, the income statement and the stock must never give three figures for one count.
- What it means:
  - An ingredient's difference is the sum of its count's `count_adjustment` movements, and its money the sum of their centavos; expected = counted - difference. A sale from before the count that arrives later (TM-1463) shrinks the shortage everywhere at once.
  - Over the tolerance is strictly more than it, as a percentage of what was expected: the ingredient's at that location, else the restaurant's `variance_tolerance_pct` (3). With nothing or less expected any difference is over. The tolerance is today's, so changing it also changes past counts.
  - "Faltó" on the screen adds only shortages over the tolerance; the income statement's `inventory_shortage` is every difference, surpluses taken off, which is `Variance.difference_value`.
  - An ingredient with no cost at the count is listed with no money and adds nothing.
- Links: #208, `packages/api-contracts/src/tamal_contracts/variance.py`, `apps/api/tests/pos/test_count_variance_route_db.py`.

### 2026-12-24 · An invoice line can be saved as an expense: TM-202

- Status: proposed (Arturo approved it; ERMO has not confirmed)
- Decided by: Arturo (issue #202, comment "Approved by Arturo (2026-12-24): expense lines and "Cancelar compra""). How each case below behaves was filled in by his agent.
- Why: an invoice brings chlorine and napkins next to the tomato; since TM-1377 the statement only said they were left out.
- What it means:
  - The line makes one expense without IVA, on the invoice's date, linked by `expense.purchase_line_id`. It is subtracted as that expense and is no longer in the "compras sin insumo" sentence.
  - A line left out of both still counts only in the purchase's total and is still said (TM-1377 holds for it). So is a line whose expense was later deleted by hand.
  - Cancelling the purchase deletes its expenses, its costs and its stock together, or nothing. Both need `finance.write` when there is an expense.
  - What was counted wins (#1463) over a cancelled purchase too: with a count after it came in, the stock stays as counted and that count's shortage shrinks by the purchase (it may become a surplus).
  - TM-1470, TM-1472: when a price is taken back (a cancelled purchase, an undone import), the sales, returns, waste, adjustments and counts that used it take the cost left for their day, so the profit of those days changes. Quantities do not move. Arturo decided it for sales and waste (2026-12-24). A cost typed over another by hand is a new price, not a correction: what was sold before keeps its cost.
  - An ingredient's cost is its paid lines' total without IVA over their quantity, rounded once; a free line adds stock and leaves the cost.
- Links: #202, `supabase/migrations/20261224230000_supplier_invoices.sql`, `apps/api/tests/pos/test_purchases_route_db.py`.

### 2026-12-22 · One percentage per card terminal: TM-1400

- Status: active
- Decided by: Arturo (issue #1400, "Arturo decided on 22 December 2026: one percentage per terminal, credit and debit not apart").
- Why: a restaurant asked to see what each card terminal keeps.
- What it means: a terminal has one `fee_pct`; credit and debit are not told apart.
- Links: #1400.

### 2026-12-22 · Which terminal a card payment is of, and its fee: TM-1400

- Status: proposed
- Recorded by: the TM-1400 PR (author p0sin; no review yet).
- Why: the POS does not record the terminal yet (#1399).
- What it means: a card payment is of the only terminal in use at its branch on the order's business day (`starts_on` to `ends_on`, both included); with none, or two or more, it is of none and pays the general `card_fee_pct` ("Sin terminal"). When the payment names its terminal (#1399) that goes first. One rounding per location, day and terminal, which today is one per location and day, so a restaurant with no terminals keeps its figures to the centavo. A change of a terminal's percentage or days also changes past days, as a change of `card_fee_pct` does. Terminals are never deleted, and writing them needs `settings.manage`. `margin_after_card_fee` of a dish stays on the general percentage.
- Links: #1400, `supabase/migrations/20261222160000_card_terminals.sql`, `apps/api/tests/pos/test_card_terminals_db.py`.

### 2026-12-22 · A ready category for delivery app commissions: TM-1378

- Status: proposed (Arturo approved it; ERMO has not confirmed)
- Decided by: Arturo (issue #1378, "Approved by Arturo on 2026-12-22").
- Why: delivery apps keep a large part of each sale and nothing asked for it; the POS does not record which app an order came from, so it cannot be calculated.
- What it means: "Comisiones de apps de entrega" (variable) is in the starter set of a new restaurant and added to the existing ones; one with a category of that name, in any capitals, keeps its own (migration `20261222140000_delivery_commission_category.sql`).
- Links: #1378, `apps/api/tests/pos/test_delivery_commission_category_db.py`.

### 2026-12-22 · Unlinked purchases and held orders are said, not subtracted: TM-1377

- Status: proposed (Arturo approved it; ERMO has not confirmed)
- Decided by: Arturo (issue #1377, "Approved by Arturo on 2026-12-22").
- Why: disposables bought through Compras are neither an ingredient nor an expense, and a held order adds no sale and no cost; the owner did not know.
- What it means:
  - Two sentences in `quality.missing_es`, no field or figure changes (migration `20261222130000_income_statement_left_out.sql`).
  - Purchases: lines with no ingredient of confirmed purchases, by document date. Never subtracted, or a purchase also recorded as an expense would count twice. Drafts, reversed purchases, reversing documents and purchases with no location do not count.
  - Held orders: closed, `pos_sales_gap` `held: <flag>`, with no counting ticket. A held change of an order that already counted keeps its last clean facts and is not said.
- Links: #1377, `apps/api/tests/pos/test_income_statement_gaps_db.py`.

### 2026-12-22 · The statement always says when a cost is missing: TM-1376

- Status: proposed (Arturo approved it; ERMO has not confirmed)
- Decided by: Arturo (issue #1376, "Approved by Arturo on 2026-12-22").
- Why: dishes with no recipe and ingredients with no price count as $0, and below 10 % of sales the profit read too high in silence.
- What it means:
  - Sentences in `quality.missing_es`, no field or figure changes (migration `20261222120000_income_statement_missing_costs.sql`): the pesos of sales with no recipe (from 10 % only "Margen poco confiable"); the ingredients whose sale, waste or count movement has no value; the sold lines in `sale_depletion_failure` whose stock was not taken.
  - Known limit: the depletion forgets a failure 7 days after the line's last change, and its sentence goes with it.
- Links: #1376, `apps/api/tests/pos/test_income_statement_gaps_db.py`.

### 2026-12-22 · Inventory shortages found by a count are subtracted from the profit: TM-1375

- Status: proposed (Arturo approved it; ERMO has not confirmed)
- Decided by: Arturo (issue #1375, "Approved by Arturo on 2026-12-22").
- Why: cost of goods is what the recipes say, not what was really used, so theft and over-portioning never reached the profit.
- What it means:
  - New statement line `inventory_shortage` = minus the value of the period's `count_adjustment` movements (negative for a surplus). `gross_profit` subtracts it; `net_profit`, margins, the split, the prime cost and the break-even follow (contract v0.71.0, migration `20261222110000_income_statement_shortage.sql`).
  - `manual_adjustment` does not count: it is a correction or a restock, not a loss. Waste is not counted twice: it already left the expected stock.
- Links: #1375, `supabase/tests/99_income_statement.test.sql`.

### 2026-12-22 · Waste is subtracted from the profit: TM-1356

- Status: proposed (Arturo decided it; ERMO has not confirmed)
- Decided by: Arturo (issue #1356, "Decision (Arturo, 2026-12-22): subtract it").
- Why: in a restaurant's income statement food thrown away is part of the cost of sales; as a memo line the profit read higher than the real one.
- What it means:
  - `gross_profit` = `net_sales` - `cost_of_goods` - `waste_value`; `net_profit`, `net_margin_pct` and the dashboard's profit and gross margin follow (contract v0.69.0, migration `20261222090000_income_statement_waste.sql`). `cost_of_goods` does not change.
  - Dish ranking (`dish_performance`) stays on recipe cost: waste is not shared out among dishes.
  - A partial void of a cooked line wastes only the units voided (#1312, `20261222080000_partial_void_waste.sql`). Waste written before it is not corrected.
- Links: #1356, #1312, `supabase/migrations/20261222090000_income_statement_waste.sql`, `apps/api/tests/pos/test_depletion_db.py`.

### 2026-12-14 · Transfer and other payments on the tablet; drawer with no shift stays refused: #173

- Status: proposed (recommended defaults; no founder has answered)
- Recorded by: ERMO's agent in the #173 transfer slice.
- Why: a restaurant takes bank transfers and vouchers; money that comes without a typed reference cannot be found later.
- What it means:
  - The payment sheet offers cash, card, transfer and other. A transfer needs its tracking key (clave de rastreo: letters, digits, spaces, hyphens, at most 30); "other" needs a few words saying what it was ("Vale 123", at most 30, accents allowed). Both take a tip and give no change, like a card.
  - Neither keeps a card number or an account number: text is folded to its plain form (NFKC) first; a transfer refuses a key of only digits (16 or more) and any run of digit-only words (spaces and hyphens joined; a word with letters in it, like MBAN01002312140012, is a key's shape and is not tested) that is a card number (13 to 19 digits passing the Luhn check) or a CLABE (18 digits with a right check digit); "other" refuses 13 digits or more. Changing the method clears the reference box. The server does not re-check this (it only limits length); a server-side check is its own follow-up.
  - Neither touches the drawer: expected cash counts cash only, the corte already lists transfer and other by method.
  - The open question of 2026-12-13 (a payment with no open shift) is answered as proposed: the tablet keeps refusing, with "No hay un turno de caja abierto. Abre el turno en Caja antes de cobrar."; a tablet can now open its shift in Caja (#175), so no drawer picker is built. A payment goes to this tablet's open shift, else the location's latest open one.
  - Not in this change: a manager PIN for a big tip (needs a contract field and the server's proof check; filed as its own issue).
  - New copy, proposed (Mexican Spanish, tú): DECISION "Transferencia", "Otro", "Clave de rastreo de la transferencia", "Qué es (por ejemplo, Vale 123)", "Escribe la clave de rastreo de la transferencia (hasta 30 letras y números). Nunca un número de tarjeta ni una CLABE.", "Escribe en pocas palabras qué es (hasta 30 letras y números, por ejemplo Vale 123)."
- Links: #173, `apps/app/src/local/paymentDocs.ts`, `apps/app/e2e/payments.spec.ts`.

### 2026-12-14 · The tablet's corte is the server's, number for number, from the same documents: #718

- Status: proposed
- Recorded by: ERMO's agent in the PR for #718; no review by a founder. Nothing here was answered by a founder.
- Why: the tablet's own corte was simplified (a sale counted where any payment was taken, courtesies and voids as 0, a payment reversed after the close dropped), so the printed paper could differ from the server's report for the same shift.
- What it means (proposed, recommended default): the tablet works out every number of `ShiftReport` by the server's rules (the shift of the closing payment, courtesies, kitchen voids, cancelled and reopened orders, `paid_not_in_sales`, `sales_paid_elsewhere`, the drawer a late payment goes to, a payment taken by the count and reversed after it stays in the money). The expected cash of an open shift, and the one a close is counted against, is worked out from the documents the same way, with the drawer rule for late payments. A closed shift's corte keeps the cash it was counted against (a pull drops a closed shift's orders, so the device cannot sum them again); what changed after the count is the server's `after_close`. Shared cases: `packages/api-contracts/vectors/shift_report.json`, built by the server's code. The long lists (`stray_payments`, `after_close`, `paid_into_closed`, `moved_sales`) stay the server's (#832).
- Links: issue #718, #832.

### 2026-12-14 · The server flags a shift close with no count, it never refuses it: #718

- Status: proposed
- Recorded by: ERMO's agent in the PR "Part of #718"; no review by a founder. Nothing here was answered by a founder.
- Why: a close already happened on a tablet. The tablet never sends one without denominations (see the #175 entry below), so a close with none is a device that did not count (rows that do not add up to `counted_cash` are not checked: a recount changes the total and keeps its rows). Refusing it would leave the shift open on the server for ever while the tablet shows it closed.
- What it means (proposed, recommended default): the server stores the close as sent and raises `totals_mismatch` on the shift (the flag is on the shift's document; listing such shifts for a manager is #732); it never refuses it (contract 03 section 5.2, v0.34.1). A counted empty drawer is a row with count 0.
- Links: issue #718, PR #714.

### 2026-12-15 · The tablet's corte lists strays, changes after the close and payments into a closed shift: #832

- Status: proposed
- Recorded by: ERMO's agent in the PR of #832; no review by a founder. Nothing here was answered by a founder: these are the recommended defaults.
- Owner: the POS (the corte on the tablet).
- Why: #718 made the numbers equal; the cashier still saw no list of what changed after the count or of payments that name no shift, which the paper corte should show offline.
- What it means (proposed, recommended default): the tablet lists `stray_payments`, `after_close` and `paid_into_closed` by the server's rules and the same cap of 50 rows (the rows that touch the counted cash first), proven on the shared cases including 52 and 70 row floods. It lists what it holds: a closed shift's orders leave the device after the drawer's reach, and the server's corte (which has them all) replaces it on sync. `moved_sales` stays the server's (it needs the receipts). The expected cash of a closed shift still keeps the cash it was counted against; a late payment or refund is listed, not summed again. The outbox count also counts shifts and cash movements not yet sent (`cashWaiting`, `cashRefused`, `cashElsewhere`), so the count of what stays on the device when it is unpaired includes them. No new copy: the lists print on the ticket as before.
- Links: issue #832, `apps/app/src/local/shiftLists.ts`, `apps/app/src/local/outbox.ts`.

### 2026-12-14 · A shift never closes with nothing counted: #175

- Status: proposed
- Recorded by: ERMO's agent in the PR of #175; no review by a founder.
- What it means (proposed, recommended default): the rule lives in `closeShift`, not only in the disabled button. A close with no count at all is refused; a drawer counted as "0" still closes.
- DECISION (copy, proposed): new error text "Cuenta el efectivo antes de cerrar." (`S.pos.errors.count_required`).

### 2026-12-13 · The cash drawer on the tablet: first slice of #175

- Status: proposed
- Recorded by: ERMO's agent in the first PR of #175 (branch `TM-175-cash-shifts-open-cash-in`); no review yet. Nothing here was answered by a founder.
- Why: a cashier must open a shift, move cash in and out and count the drawer with no network, and the expected cash must be exact (money rule 14).
- What it means (all proposed, recommended defaults):
  - The tablet works out the expected cash itself: float + cash payments (amount and tip) + cash in - cash out, with a correction as typed. The server recomputes it when the shift syncs; it is never shown before the count (a blind close).
  - A typo is never edited: the person types the amount that was right and the tablet saves a `correction` for the difference, which prints on the corte.
  - Opening and closing need `pos.shift`; a movement or a correction needs `pos.cash_movement`. A person without it is told to ask a manager; a manager's PIN on the spot is the next step.
  - The corte on the tablet is simplified: a sale counts in the shift where any of its payments was taken, courtesies and voids print as 0, cancelled and reopened orders are not counted. The money is exact. The full corte is a follow-up of #175.
  - Denominations counted: $1,000, $500, $200, $100, $50, $20 bills and $10, $5, $2, $1, $0.50 coins.
- DECISION (copy, proposed): the Spanish texts are in `apps/app/src/strings.ts` (`S.pos.cash` and the new `S.pos.errors`). The main ones: "Caja", "No hay un turno abierto", "Cuenta el efectivo que dejas en el cajón y ábrelo para empezar a cobrar.", "Fondo de caja", "Abrir turno", "Entrada de efectivo", "Salida de efectivo", "Corregir", "Corregir un movimiento", "Monto correcto", "Cerrar turno", "Contar el cajón", "Cuenta billetes y monedas. El sistema te dirá la diferencia cuando termines.", "Cerrar y ver el corte", "Turno cerrado", "Debía haber", "Contaste", "Sobra", "Falta", "Cuadra"; errors "Esta tablet ya tiene un turno abierto.", "No tienes permiso para hacer esto. Pide a un gerente que lo haga.", "Revisa el monto: debe ser en pesos y centavos, y mayor que cero.", "Elige el motivo.", "Ese ya es el monto que quedó registrado.", "Este turno ya está cerrado.".
- Links: `apps/app/src/local/shiftDocs.ts`, `shiftStore.ts`, `shiftReport.ts`, `apps/app/src/modules/pos/cash/`, `apps/app/e2e/cash.spec.ts`, issue #175.

### 2026-12-13 · Taking a payment on the tablet: first slice of #173

- Status: proposed
- Recorded by: ERMO's agent in the first PR of #173; no review yet. Nothing here was answered by a founder.
- Why: a waiter or cashier needs to charge an order with no network, and the sale must close to the centavo (`PRODUCT.md`, "Product Principles" 4).
- What it means (recommended defaults):
  - Cash and card (typed by hand) only. A payment names one check; it may be a part of what is due, so a bill is paid in parts or with two methods. The amount is never more than what is due (no over-payment: the change is out of it, contract rule 13).
  - The tip is chosen apart (no tip, a preset percent of the amount charged now, or an amount) and is stored on the payment, not in the sale. A part payment carries its own share, so a bill paid in parts never adds the percent twice; paying the whole check, the amount is the check's total (contract rule 16). A tip is at most 100 % of the check's total (so the last small payment of a table can carry the table's tip). Cash handed over left blank means exactly what is charged.
  - A card payment needs the last digits or an approval code (letters, digits, spaces, hyphens, at most 20; 13 digits or more are refused so a card number is never stored). A card payment with no reference could hide cash that was kept.
  - A dish change that would leave a check paid more than it costs is refused (`paid_over_total`): payments are never rewritten, a reversal comes later.
  - A payment goes into this tablet's open shift of the location, else the latest one opened. With no open shift the tablet refuses the payment and says to open the shift in Caja; nothing is saved. Opening a shift on the tablet comes with #175. Open question for ERMO: a waiter's cash then lands in another tablet's drawer (that register's expected cash goes up while the cash is with the waiter); the alternative is own-shift-only for cash or a drawer picker.
  - Paying does not close the order: a fully paid check shows paid, the order stays open until #174.
  - New copy, proposed (Mexican Spanish, tú): DECISION "Cobrar", "Por cobrar $X", "Forma de pago", "Efectivo", "Tarjeta", "Monto a cobrar", "Propina", "Sin propina", "Recibido", "Exacto", "Cambio $X", "Da de cambio $X", "Cobrado", "Falta cobrar $X", "Cobrar el resto", "La cuenta está pagada.", "Faltan $X para cubrir el cobro.", "Es más de lo que falta por cobrar.", "La propina no puede ser más que el total de la cuenta.", "Escribe los últimos 4 dígitos o el código de aprobación del voucher. Nunca el número de la tarjeta.", "Ese cambio dejaría la cuenta con más pagado de lo que cuesta. Cobra de menos o pide a un gerente que lo corrija.", "No hay un turno de caja abierto. Abre el turno en Caja antes de cobrar."
- Links: #173, `apps/app/src/local/paymentDocs.ts`, `docs/tamal/03-api-contract.md` section 4 rules 11 to 16.

### 2026-12-07 · Plausibility bounds on POS sales facts

- Status: proposed (provisional: the values are the agent's, for ERMO to confirm or change)
- Recorded by: PR #332 (branch `TM-291-closed-orders-to-sales`), author campolloram (Guillermo's agent); security review FIX FIRST (F4), fixed in round 2 on the same branch
- Why: the contract lets a device send a unit price up to 2^53 - 1 centavos and a quantity up to 10^12, and the totals engine caps an order only at 2^53 - 1. One such order makes a location's day, week and month sales and margins absurd. The bounds are well above what the target customers sell (independent restaurants and small chains: a day's sales are tens to hundreds of thousands of pesos) and well below anything that strains the readers.
- What it means: the projection holds an order's facts (gap `out_of_bounds`, order stored, no facts written) when a line's qty is above 9999 (the contract's `MAX_COUNT`, its limit for counts), a unit price is above 10^7 centavos (100,000.00 pesos: above any bottle or dish), a line's gross is above 10^8 (1,000,000.00 pesos), the ticket's total, tip or any payment is above 10^8 (one ticket of 1,000,000.00, an event at most), or the location-day's paid POS tickets would pass 10^9 (10,000,000.00 pesos). Each bound is inclusive and read as numeric, so no value a device sends overflows the check. Changing a value is one line in `app.pos_sales_bounds`; a held order is written by a re-project once the bound allows it. Separately, every row the readers sum is bounded at 10^10 centavos (`data-model.md`, "Sales readers never overflow int8").
- Links: `supabase/migrations/20261208200000_pos_sales_facts.sql` (`app.pos_sales_bounds`), `apps/api/tests/pos/test_sales_facts_bounds_db.py`, `packages/api-contracts/src/tamal_contracts/common.py` (`MAX_CENTS`, `MAX_COUNT`), issues #291, #310.

### 2026-12-07 · A payment reversed after the close keeps the sale and asks for a look

- Status: superseded by [pos-sync.md, 2026-12-07 · Flagged changes hold the sales facts at their last clean version](pos-sync.md#2026-12-07--flagged-changes-hold-the-sales-facts-at-their-last-clean-version) (until a manager clears the hold; this entry then describes the facts)
- Recorded by: PR #332 (branch `TM-291-closed-orders-to-sales`), author campolloram (Guillermo's agent); skeptic review (finding 5), fixed in round 2 on the same branch
- Why: the contract lets a payment of a closed order be reversed without a reopen (flagged `sync_conflict`: closed with something due). The ticket then counted in the day's sales at its full total with no payment behind it, and nothing said so. The items were served and their cost spent, so the sale and the item mix stay; the money did not stay, so the payments must not show it.
- What it means: a closed order is a `paid` ticket at the engine's total; its payments are the live ones only, and the ticket's `tip` is the live payments' tip. When the payments do not add up to the total (a reversal after the close, or a check paid twice), the order gets the gap `payments_differ` and the reconcile lists it; paying the rest (or reversing the extra) clears it. Whether such an order should count at all until a manager looks was settled by `pos-sync.md`, entry "Flagged changes hold the sales facts at their last clean version" (it is held until cleared).
- Links: `supabase/migrations/20261208200000_pos_sales_facts.sql` (`app.pos_sales_project`), `apps/api/tests/pos/test_sales_facts_bounds_db.py`, issue #291.

### 2026-12-07 · A voided POS line is worth its gross less its own discount in the sales facts

- Status: active
- Recorded by: PR #332 (branch `TM-291-closed-orders-to-sales`), author campolloram (Guillermo's agent); reviewed by skeptic and security agents in TM-291 rounds 1 to 5 and the final review (SHIP, `handoffs/issue291-final-review.md`); no review by Arturo (p0sin) yet
- Why: the totals engine gives a voided line `net` 0 (money rule 11), but cancellation reports value what was voided, as SR's voided lines carry it. A voided line no longer has a share of the order discount, since that share is spread over the lines that count.
- What it means: in `sale_line`, a voided POS line has `net` = its gross (`money.line_gross`) less its own discount (`money.discount_amount`), and `tax` = `money.tax_included(net, tax_rate)`: centavos, rounded once, by the engine's own functions and never recomputed in SQL. A paid ticket's amounts are the engine's order totals as they are. Readers never count a void line as a sale.
- Links: `apps/api/src/mermia_api/pos/sales_facts.py`, `apps/api/tests/pos/test_sales_facts.py`, issue #291.

### 2026-12-02 · Integer centavos, prices include IVA, one totals engine

- Status: active
- Decided by: both (T8 accepted in #119)
- Why: owners said their current POS does not close to the centavo with tips and split checks. Tamal must be boringly exact.
- What it means: money is an integer number of centavos everywhere, within plus or minus 2^53 - 1; no floats. Menu prices include IVA. One written algorithm for totals, implemented on the server and in the client with shared test cases. A split check always adds up to the order: leftover centavos go to the first checks.
- Links: `docs/tamal/01-architecture.md` T8, `docs/tamal/03-api-contract.md` section 4, PR #278 (commit 040b378), `PRODUCT.md` ("Product Principles" 4).

### 2026-12-02 · Quantities, unit prices, percentages and rates are decimal strings

- Status: active
- Decided by: both (contract v0.4)
- Why: no client ever rounds them through a float.
- What it means: `"1.5"`, `"34.1"` (percent points), `"0.16"` (a rate). A JSON number is refused, also a whole one. Unit prices are pesos per unit without IVA. Whole numbers of a POS document that are not money (modifier counts, check `seq`) stop at 9,999.
- Links: `docs/tamal/03-api-contract.md` section 1 rules 3 and 9, `CLAUDE.md` ("Tamal wire rules").

### 2026-11-30 · MermIA money conventions still apply to the database

- Status: active
- Decided by: both (carried from MermIA; `CLAUDE.md` "Conventions")
- Why: the schema and costing engine are reused.
- What it means: bigint centavos in the database; unit prices numeric pesos; `*_pct` in percent points (34.1 means 34.1 %); no floats; round once at the end. The LLM never computes money (see `ai-llm.md`).
- Links: `CLAUDE.md` ("Conventions", "Agent rules"), `docs/tamal/00-roadmap.md` ("Reused from MermIA").

### 2026-12-14 · Shifts flagged totals_mismatch are in the manager's review list: #732

- Status: proposed
- Recorded by: ERMO's agent in the PR of #732; no review by a founder. Nothing here was answered by a founder.
- Owner: the POS (the manager's sales review list, `/v1/sales/review`, as for a held shift of #293).
- Why: #718 flags a close with no count, but the list only showed `sync_conflict`, so nobody saw it.
- What it means (proposed, recommended default): the shift is a `shift` row with `held_because` `totals_mismatch` (a shift with both flags shows `sync_conflict`). The same `clear` settles it: the person picks the float and count that stand; one clearance removes both flags; the same roles and the same "not the person who closed it" rule apply. Contract v0.35.0. The mock keeps its one example shift (it answers the same shape). The tablet app has no screen for this list yet.
- DECISION (copy, proposed): `why_es` "El corte de esta caja no se contó billete por billete o sus montos no cuadran. Revisa el corte y confirma el monto correcto."
- Links: issue #732, PR #738 (follows PR #731).

### 2026-12-14 · A tip over 30 % of the check needs a manager: #858

- Status: proposed
- Recorded by: ERMO's agent in the PR of #858; no review by a founder. Nothing here was answered by a founder: the limit and the permission are the recommended defaults the issue proposed.
- Owner: the POS (`/v1/pos/*`, the payment sheet).
- Why: a tip is typed by hand and a card terminal never sees it, so a cashier could type any tip; a discount or a reversal already needs a manager's PIN.
- What it means (proposed, recommended default): the tips of one check together (its live payments, in the order taken, the new one included) over 30 % of the check's total, compared in whole centavos with no rounding, are a big tip. A person who holds `pos.discount` allows it on their own name; anyone else passes a manager's PIN (a holder of `pos.discount`), signed on the tablet for that payment and tip (`Payment.tip_approval`, contract section 5.7) and checked by the server like a discount's. `pos.discount` is the closest existing permission (the manager has it, the cashier and waiter do not; a tip is money given away like a discount is money not taken); no new permission. Up to 30 % nothing changes. The tablet refuses a big tip with neither; the server never does: it stores the payment and flags the order `permission_missing` (nobody who may allowed it) or `identity_unverified` (the proof does not check). The limit is a contract constant (`BIG_TIP_PCT`), not yet a setting: a per-location limit is a follow-up.
- DECISION (copy, proposed): sheet title "Propina grande"; text "La propina pasa del 30 % de la cuenta. Un gerente debe autorizarla con su PIN."; button "Cambiar la propina".
- Links: issue #858, contract v0.46.0, migration `20261216170000_pos_payment_tip_approval.sql`.

### 2026-12-15 · The big-tip rule reads sets, on the total when paid: #888

- Status: proposed
- Recorded by: ERMO's agent in the PR of #888; no review by a founder. Nothing here was answered by a founder: these are the recommended defaults.
- Owner: the POS (`/v1/pos/*`).
- Why: #858 summed the tips of a check in the order of the payments' `created_at`, so two tablets with clocks apart could flag the wrong payment; and it compared them with the check's total now, so a later void or split flagged a tip that was fine when taken.
- What it means (proposed, recommended default): a payment's tip is allowed when its taker or approver holds `pos.discount`; a check is held (`permission_missing`) when the tips nobody allowed are over 30 % of its total, whatever the clocks, the list order or the arrival order. The total is the higher of the check's total now and what its live payments applied to it (no new field): right for a check paid in full; a check paid only in part whose total then shrinks is still judged on the smaller total (it would need the total on the payment: left open on #888, proposed, recommended default: later). A tip taken or approved by a `pos.discount` holder is never counted against the 30 %, so a manager's 29 % beside a cashier's 29 % raises nothing (proposed, recommended default). Per-line verified mark for tip approvals (`identity_unverified` stays order-wide and sticky): proposed, recommended default: not now, no tablet shows a need. Per-location limit: proposed, recommended default: keep the 30 % contract constant for launch; per-location limit later.
- Links: issue #888, contract v0.50.1.

### 2026-12-15 · Caja says in words when the drawer sum is too big to close: #994

- Status: proposed
- Recorded by: ERMO's agent in the PR of #994; no review by a founder. Nothing here was answered by a founder: this is the recommended default.
- Owner: the POS (Caja, the tablet's shift screen).
- Why: when an open shift's cash passes the money cap, the tablet cannot work out what the drawer should hold; Caja stayed blank with no message (a follow-up of #970/#992).
- What it means (proposed, recommended default): Caja stays on screen with its movements and corrections, shows a red notice, and the "Cerrar turno" button is off, so a close never saves a capped number (as #992 decided). The way out is a manager reviewing the shift's cash payments (a mistyped amount), then fixing it with the tools the manager already has (a reversal or a movement correction). No new permission and no new server rule.
- DECISION (copy, proposed): notice "El efectivo de este turno suma más de lo que el sistema puede contar, así que no se puede cerrar. Pide a un gerente que revise los cobros en efectivo del turno: puede haber un monto mal escrito."
- Links: issue #994, PR #992.

### 2026-12-15 · The pay sheet never throws near the money cap: #999

- Status: proposed
- Recorded by: ERMO's agent in the PR of #999; no review by a founder. Nothing here was answered by a founder: these are the recommended defaults.
- Owner: the POS (the payment sheet).
- Why: the sheet added what the checks owe with a plain `+`, and a tip typed on a check whose tips are already near the cap made the sheet throw.
- What it means (proposed, recommended default): what the checks owe is added with `cappedSum` (a due of 0 or less is left out), so it stops at the cap and never loses precision. A tip typed so the tips of the check would pass the money cap is refused inline, the same way as a tip over the check's total; the waiter typed it, so refusing the typing is fine (no sale that already happened is refused). No new text: it uses the existing message.
- DECISION (copy, proposed): "La propina no puede ser más que el total de la cuenta."
- Links: issue #999, follow-up of #993 and #970.

### 2026-12-15 · Caja's too-big notice names the float, the payments and the movements; the close sheet shows it too: #1000

- Status: proposed
- Recorded by: PR #1003, author campolloram, merged by its author; no founder review (a skeptic agent reviewed it). Nothing here was answered by a founder: this is the recommended default.
- Owner: the POS (Caja, the tablet's shift screen).
- Why: the notice of #994 blamed only the cash payments, but the drawer sum also passes the cap through the opening float or a cash movement; and a close sheet already open when a sync pushed the sum past the cap showed a generic error instead of the notice.
- What it means (proposed, recommended default): the notice names the three parts of the sum. The close sheet, if open when the sum passes the cap, shows the same notice and its "Cerrar y ver el corte" button is off. Nothing else changes: the close still refuses, nothing is saved, no new permission and no server rule.
- DECISION (copy, proposed): notice, replacing the one of #994: "El efectivo de este turno suma más de lo que el sistema puede contar, así que no se puede cerrar. Pide a un gerente que revise el fondo, los cobros en efectivo y los movimientos de caja: puede haber un monto mal escrito."
- Links: issue #1000, PR #1003, follow-up of #994 and PR #997.

### 2026-12-17 · The corte of a closed shift says when the shift is held: #175

- Status: proposed
- Recorded by: the build lane for #175 (ERMO's agent, 2026-12-17). Nothing here was answered by a founder: this is the recommended default; ERMO can overrule it.
- Owner: the POS (Caja).
- Why: when the server holds a closed shift for a manager (`sync_conflict`), the cashier saw the corte with no word about it; only the opening form said it, and only for the last shift. The recount button just disappeared.
- What it means (proposed, recommended default): the closed-shift screen shows one line when the shift is held, to whoever sees it. No contract, server or permission change, no extra tap. The count shown is the one that stands (the kept close), as before.
- DECISION (copy, proposed): "Este turno quedó detenido: un gerente debe revisarlo. Tu conteo queda guardado."
- Rejected: hide the line from people who cannot recount (the cashier still needs to know why the drawer is not settled).
- Links: issue #175, `apps/app/src/modules/pos/cash/HeldNote.tsx`, `shiftRules.ts` `isHeld`. Already done on main, not rebuilt: manager PIN for cash movements (#1031, #1033), the two `-Number` negations (gone from `shiftDocs.ts` and `shiftRules.ts`).

### 2026-12-15 · Correction: who recorded the #994 entry (it follows the form of the README)

- Status: proposed
- Recorded by: PR #1003 (author campolloram, merged by its author; no founder review, a skeptic agent reviewed it), correcting the "Recorded by" line of the #994 entry above, which was not in the README's form. From `gh pr view 997 --json author,mergedBy,reviews`: PR #997, author campolloram, merged by campolloram; no review on the PR (the skeptic review was by an agent, not a founder). Nothing in that entry was answered by a founder. The entry's link "PR #992" should read PR #997 (#992 is the earlier cap decision it builds on).
- Why: the old line said "ERMO's agent in the PR of #994", which names no PR number, author, merger or review state.
- What it means: read the #994 entry as recorded by PR #997 as above; its text is unchanged (the log is append-only), only this entry corrects it. The notice's wording of #994 is replaced by the one in the entry above.
- Links: issue #1000, PR #997, PR #1003.

### 2026-12-17 · The held-shift line no longer says "Tu conteo": #1067

- Status: proposed
- Recorded by: the leftovers batch lane (issue #1067, ERMO's agent, 2026-12-17). Nothing here was answered by a founder: this is the recommended default; ERMO can overrule it.
- Why: the held-shift line of the #175 entry above shows to whoever opens the corte, a manager included, and "Tu conteo" reads off for a manager who did not count.
- DECISION (copy, proposed, recommended default): "Este turno quedó detenido: un gerente debe revisarlo. El conteo queda guardado." (before: "... Tu conteo queda guardado."). The #175 entry's text is unchanged (append-only); this entry replaces its wording.
- Links: issue #1067, PR #1065 (the #175 held-shift notice), `apps/app/src/strings.ts` `closedHeld`.
