# Invoices and CFDI

Owners: Arturo for ERP purchasing, including the CFDI XML import into a draft purchase (#202; also #199, #201). Guillermo for the parked MermIA supplier-CFDI code (MR-36 parser, #108, #110). Customer CFDI invoicing is a separate, undecided M2 epic (`product-scope.md`).

## Now

Status (2026-12-30): suppliers are written on the real API (#2223); goods typed by hand and then invoiced come in once (#1469); the suggested order goes by each ingredient's own supplier (#2070); supplier CFDI lines become price proposals (#110); keeping the invoice record moved to #201; the same-day gap is open (#285).

- 2026-12-30: #2232 (on main once its PR merges): the review of an invoice asks "¿Es de este pedido?" when one of its supplier, or of none, is pending with something of it, and "Sí, es lo mismo" also works when the invoice brings a part of what was typed. Entry in [data-model](data-model.md).
- 2026-12-30: #2070: the suggested order uses the ingredient's own supplier, else the one of its last purchase, and never an archived one; invoices and purchases are in Inventario > Agregar > Compras; the review of an invoice also asks about a delivery of several goods, once (on main once its PR merges). Open: a supplier made by hand while its invoice is a draft ends up twice (needs a change to `app.confirm_purchase`).
- 2026-12-30: #2223: `/v1/suppliers` is on the real API (list, read, create, change, archive; on main once its PR merges), with no Proveedores page: a supplier is made from the ingredient's form (#2068) and from invoices. Entry below.
- 2026-12-26: #1469: the review of an invoice asks whether goods typed by hand are the same (entry below); a draft uploaded again at another location is not saved from the first one; cancelling says which stock stays because it was counted since. Open in #1469: itemized IEPS, undoing a count that is not the last, the purchases list by dates.
- 2026-12-26: #204: the suggested order, per supplier, from Inventario (`GET /v1/purchasing/reorder-suggestions`), shared by WhatsApp or copy.
- 2026-12-24: #202 (in progress, branch `TM-202-supplier-invoices`, contract v0.86.0): in Compras an uploaded XML becomes a draft purchase; confirming it adds stock, costs and expenses, and cancelling takes them back (`money.md`, "An invoice line can be saved as an expense"). The XML is not kept.
- 2026-12-07: on main: the CFDI 4.0 supplier invoice parser (#108, 2026-11-07), tolerance wording (#111), and CFDI lines turned into price proposals (#110, merged 2026-12-04). Nothing writes a price until an approver confirms.
- 2026-12-07: not done: keeping the invoice record (`purchase_doc`, `purchase_line` rows). Issue #112 was closed as not planned on 2026-12-01 and continues in #201 (owner Arturo). The CFDI import into a draft purchase is #202 (open, Arturo). The "Done when" of MR-36 needs a real invoice from a pilot.
- Open bug-class gap: issue #285 (same-day invoice that matches the current price).

## Open questions

### 2026-12-03 · A later same-day invoice that equals the price on record is invisible (#285)

- Example: price on D-1 is 215; an 18:15 invoice at 215 on day D files nothing; then an 08:00 invoice at 210 is proposed and, when approved, makes 210 the price for D. Also: no tie-break for same-second invoices (for example by CFDI UUID); if a later pending proposal that holds an earlier invoice expires or is rejected, the earlier price is proposed only when that invoice is re-sent.
- Options: defer, or fix now. The fix needs invoice times stored, which ties to #201 (formerly #112). Arturo's review of #110 said "Open edge cases moved to #285, fine as follow-up". No recommendation or decider is recorded in #285. Discussed: issue #285.

## Decisions

### 2026-12-30 · Suppliers are written from the back office; still no Proveedores page: TM-2223

- Status: active
- Decided by: Arturo, 2026-12-30 (issue #2223, "Decisiones que aplican", with its assumptions). The points marked * are his agent's choice.
- Why: "Nuevo insumo" (#2068) and the order by supplier (#2070) need to choose and make suppliers, and the routes answered only in the mock. It reverses Arturo's decision of 2026-12-24 not to build #200's API (recorded only in that issue's comments); the other half of that one stands: Proveedores is not in the menu.
- What it means:
  - Two active suppliers do not share a name, whatever its capitals, accents or spaces: `409`, on a create, a rename and a return from the archive. Those already repeated stay, and can be edited and archived. Names are compared as an invoice's texts are, so parentheses do not count either.
  - The rule is in the functions, under the tenant's inventory lock that a confirmed invoice also takes, and not a unique index*: invoices make suppliers by RFC, so two companies with one name exist and may come again, and an index would stop the migration or an invoice.
  - Archiving is never refused. Purchases, orders, expenses and ingredients keep the supplier, and its next invoice is still filed under it, archived. An archived one holds no name: if another is then made with it, an invoice of that name whose RFC is on neither finds two, picks none and makes its own, as it always did with two.
  - Linking an ingredient to a supplier that is not the restaurant's is `404` (it was `422`); to an archived one, still `422`.
  - The audit rows say that the RFC, the contact, the phone or the notes changed, not their text*.
  - `delivery_days` takes the seven days, as the contract says*: the table's check allowed at most six.
- Links: issues #2223, #200, #202; `supabase/migrations/20261230160000_supplier_writes.sql`, `apps/api/tests/pos/test_suppliers_route_db.py`.

### 2026-12-26 · The same goods, typed by hand and in an invoice, come in once

- Status: active
- Decided by: Arturo, 2026-12-26, in the TM-1469 work session: option A of the sketch (one question per entry typed by hand), the notice in "Llegó mercancía" and the 3 days.
- Why: people note what arrived and get the invoice later; saving both doubled the stock.
- What it means:
  - While an invoice is reviewed, what was typed by hand at that location, of the same ingredient and dated up to 3 days before or after the invoice, is asked about, whatever its quantity. It cannot be saved without an answer.
  - "The same": the invoice stays and the entry typed by hand is cancelled in the same transaction (`PurchaseConfirm.same_goods`: all or nothing), with no undo. "Came apart": both stay.
  - Only an entry with one ingredient is asked about: cancelling one with more would take out what the invoice does not have.
  - The other way around, "Llegó mercancía" says when an invoice of the last 3 days brought that ingredient. It does not block.
  - Known limit: if the ingredient was counted between the two, the invoice adds to that count. The app asks for a new count.
  - An invoice uploaded again at another location moves its draft there; confirming it from the first one answers `409` (`404` to a person who does not see the other location) and saves nothing.
  - If somebody else saved the invoice first, nothing typed by hand is cancelled: `409`.
- Links: issue #1469; contract v0.139.0 in `contracts-api.md`.

### 2026-12-26 · Suggested order: what to ask for and from whom

- Status: active
- Recorded by: the TM-204 work (issue #204); the owner approved the screen design ("por proveedor").
- Why: the order should need no setup: what was last bought says who sells it.
- What it means:
  - Only ingredients under this location's minimum. Up to the maximum (without one, up to the minimum), rounded up to whole purchase units; stock below zero counts as zero.
  - The supplier is that of the last confirmed purchase with a supplier, this location's before another's; cancelled and draft purchases do not count. `ingredient.default_supplier_id` is not read.
  - Changes to the list are not saved on the server; "Compartido hoy" is kept on the device only.
- Links: issue #204.

### 2026-11-07 · Supplier invoices become price proposals, never direct writes (owner-confirmed decisions 1, 8, 9, 12)

- Status: active
- Decided by: "the owner", confirmed 2026-11-07 for decisions 1, 8, 9 and 12 of PR #110 (no name in the PR). Recorded in PR #110 by campolloram, merged by campolloram on 2026-12-04; reviewed by p0sin (changes requested three times, then approved 2026-12-03).
- Why: a price changes dish costs, so a person approves it.
- What it means (the confirmed decisions only; see the next entry for the rest):
  - Each invoice line is matched to an ingredient (supplier alias, else ingredient name), converted to the base unit (g, ml, pza) and, when the price moved, filed as an `ingredient_price.set` pending change. The price is written only through `apply_pending_change`.
  - Unmatched lines (decision 1): one summary line, nothing to tap.
  - An invoice older than the current price (decision 8) is skipped ("ya tengo un precio más reciente").
  - The invoice record (`purchase_doc`, `purchase_line`) is not kept in MR-36 (decision 12); it became a follow-up (#112, now #201).
  - Itemized IEPS (decision 9) is left out of the cost with a warning until a pilot accountant confirms; discounts are subtracted.
- Links: PR #110 (decisions 1, 8, 9 and 12), PR #108, issue #36.

### 2026-11-07 · Agent defaults in PR #110: not confirmed by the owner

- Status: active
- Recorded by: PR #110, author campolloram, merged by campolloram; reviewed by p0sin (approved 2026-12-03). These are agent defaults, not confirmed by the owner.
- Why: the PR lists them apart from the owner's decisions.
- What it means:
  - A newer invoice (by date and time) supersedes older pending CFDI proposals; one pending change per ingredient; expiry 24 hours; the approver is the tenant's `can_approve`.
  - No RFC appears in `pending_change.diff`, audit rows or import notes. A person issuer (4-letter RFC) is shown as first word plus initial.
  - An invoice for another buyer RFC is rejected. Credit notes, payments and USD are refused by the parser.
- Links: PR #110 ("Other defaults"), issue #112 (closed, continues in #201).

### 2026-11-07 · `PurchaseIn.buyer_rfc` added to the batch contract

- Status: active
- Recorded by: PR #110, author campolloram, merged by campolloram; reviewed by p0sin (approved 2026-12-03, after asking for his approval of this contract change)
- Why: the loader compares the invoice's buyer RFC with `tenant.rfc` and never stores or shows it.
- What it means: the field is in `LOADER_ONLY`; the batch schema snapshot and golden were regenerated.
- Links: PR #110 ("Contract change").
