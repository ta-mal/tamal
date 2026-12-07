# Invoices and CFDI

Owners: Guillermo for the supplier CFDI import (built under MermIA as MR-36); Arturo for ERP purchasing. Customer CFDI invoicing is a separate, undecided M2 epic (`product-scope.md`).

## Now

- 2026-12-07: on main: the CFDI 4.0 supplier invoice parser (#108, 2026-11-07), tolerance wording (#111), and CFDI lines turned into price proposals (#110, merged 2026-12-04). Nothing writes a price until an approver confirms.
- 2026-12-07: not done: keeping the invoice record (`purchase_doc`, `purchase_line` rows), issue #112, which needs a migration. The "Done when" of MR-36 needs a real invoice from a pilot.
- Open bug-class gap: issue #285 (same-day invoice that matches the current price).

## Open questions

1. **Issue #285: a later same-day invoice that equals the price on record is invisible to the same-day check.** Example: price on D-1 is 215; an 18:15 invoice at 215 on day D files nothing; then an 08:00 invoice at 210 is proposed and, when approved, makes 210 the price for D. Also: no tie-break for same-second invoices (for example by CFDI UUID); if a later pending proposal that holds an earlier invoice expires or is rejected, the earlier price is proposed only when that invoice is re-sent. Options: defer (recommended) or fix now. The fix needs invoice times stored, which ties to #112. Decides: ERMO. Asked: 2026-12-03. Discussed: issue #285.

## Decisions

### 2026-11-07 · Supplier invoices become price proposals, never direct writes

- Status: active
- Decided by: "the owner" per PR #110, confirmed 2026-11-07 (no name in the PR; merged 2026-12-04)
- Why: a price changes dish costs, so a person approves it.
- What it means:
  - Each invoice line is matched to an ingredient (supplier alias, else ingredient name), converted to the base unit (g, ml, pza) and, when the price moved, filed as an `ingredient_price.set` pending change. The price is written only through `apply_pending_change`.
  - Unmatched lines: one summary line, nothing to tap.
  - An invoice older than the current price is skipped ("ya tengo un precio más reciente").
  - Itemized IEPS is left out of the cost with a warning until a pilot accountant confirms; discounts are subtracted.
  - No RFC appears in `pending_change.diff`, audit rows or import notes. A person issuer (4-letter RFC) is shown as first word plus initial.
  - A newer invoice (by date and time) supersedes older pending CFDI proposals; one pending change per ingredient; expiry 24 hours; the approver is the tenant's `can_approve`.
  - An invoice for another buyer RFC is rejected. Credit notes, payments and USD are refused by the parser.
- Links: PR #110 (decisions 1, 8, 9, 12 and the defaults), PR #108, issue #36, issue #112.

### 2026-11-07 · `PurchaseIn.buyer_rfc` added to the batch contract

- Status: active
- Decided by: agent; PR #110 asked p0sin for approval (the merge rule then in force)
- Why: the loader compares the invoice's buyer RFC with `tenant.rfc` and never stores or shows it.
- What it means: the field is in `LOADER_ONLY`; the batch schema snapshot and golden were regenerated.
- Links: PR #110 ("Contract change").
