# 00 - Tamal roadmap

Date: 2026-11-30. Replaces `docs/kickoff/07-roadmap.md` and `08-mvp-4-week-plan.md` (the MermIA
phase 1 plan: a WhatsApp agent fed by exports from another POS).

Sources: the founders' planning meeting of 2026-11-30 and the November 2026 interviews with
restaurant owners and managers (7 businesses). This repo is public, so no restaurant or person
is named here or in the tickets.

## What changed

MermIA was an assistant on top of somebody else's POS. Tamal is the POS **and** the ERP:
two modules of one app over one database, with AI as a helper.

Why: in the interviews nobody lacked sales data. What they lacked was everything around it,
and it lived in spreadsheets, notebooks and an external advisor:

| # | What they need | How many of 7 |
|---|---|---|
| 1 | Inventory that discounts itself by recipe when something is sold, and theoretical vs. real | 6 |
| 2 | Real profit (sales - cost - fixed costs - payroll), not gross margin | 5 |
| 3 | An alert when an ingredient goes up, and the dish recosted by itself | 5 |
| 4 | Minimum stock and an order list grouped by supplier | 5 |
| 5 | Finding leaks (theft, collusion, incomplete purchases) | 4 |
| 6 | Capture without a dedicated person (the system dies if nobody feeds it) | 4 |
| 7 | Waste valued in pesos | 4 |
| 8 | Recommendations to act on, not only data | 4 |
| 9 | Cash-register mistakes that can be corrected with a trail | 3 |
| 10 | One place instead of POS + Excel + Drive + advisor | 6 |

Four findings shape the design:

1. **The bottleneck is capture, not analysis.** If entering data is work, the ERP fails.
2. **Passive alerts beat a chat.** Nobody has time to ask questions during service.
3. **Owners are 40 to 50+.** Simple, on a phone, visual, with a view that looks like Excel.
4. **No tied hardware and no commission on sales.** Owners resent buying equipment that is
   useless if they switch.

## Milestones

Each one is a GitHub milestone. Epics are issues labelled `epic`; their stories are sub-issues.

### M0 · Contracts and foundations

Both devs unblocked. One schema, one API contract, a mock API, the design language and the
client stack decision.

- Contracts v0: one schema and one API for POS and ERP
- Rebrand to Tamal and repo foundations
- Design system and brand (starts here: `design.md`)
- First pieces of the app platform and the backend platform

### M1 · MVP core loop

**A sale on the POS discounts inventory by recipe, every dish has a cost, and the owner sees
real profit.**

- POS: take orders and send them to the kitchen
- POS: payments, split bills and cash shifts
- Menu, floor and staff setup
- Inventory: ingredients, recipes and stock that discounts itself
- Costing: what each dish costs and what it should sell for
- Finance: expenses, payroll and real profit
- Backend platform: one API service

### M2 · MVP pilot-ready

Everything a real restaurant needs to run a week on Tamal.

- Purchasing: suppliers, receipts and capture without typing (CFDI XML, photo with a cap)
- Inventory control: counts, variance and waste
- Alerts and the daily summary (in the app)
- CFDI invoicing for customers (needs a founder decision)
- App platform: releases on iOS, Android, Mac, Windows and web
- Pay at the table by QR (TM-868; see "Pay-at-table QR" below)
- Pilot readiness

### v1.1 · "Dime qué hacer"

AI recommendations (price, supplier, portion, discontinue; target-margin pricing),
multi-branch consolidation and transfers, anti-fraud views, upsell at the POS and menu
engineering, purchase history with expiry dates and FIFO, the WhatsApp channel and
subscription billing. (The pay-at-table QR was a candidate here; since 2026-12-14 it is in M2.)

### v1.2+ · "Opera solo"

Tasks and reminders, the purchase calendar, seasonal min/max and forecast (needs a year of
history), chat with the assistant, time clock, year-over-year, import connectors for other POS
systems.

### Later

Supplier marketplace: first a base of restaurants, then distributors. Interim idea: an agent
that researches prices weekly. Hard parts already flagged: logistics, liability, supplier data.

### Pay-at-table QR (launch scope, M2 · MVP pilot-ready)

Requested by the founder, 2026-12-03. **Moved into launch scope by ERMO on 2026-12-14, after
meeting Arturo** (milestone M2, epic TM-868). The restaurant prints a QR per table and sticks
it on the table. A guest scans it, sees that table's open bill live from the POS, adds a tip
and pays with Apple Pay, Google Pay or a card. The POS marks the bill paid by itself. The
plan is `docs/tamal/09-pay-at-table.md`.

- **Who it is for:** only restaurants on Tamal's own POS. It needs the live open bill and a
  payment record, which are the `pos_order`, `pos_check` and `pos_payment` documents of
  contract v0.4 (`docs/tamal/02-data-model.md` §3.7). A Soft Restaurant-only customer has
  neither, so the feature does not apply to them.
- **When:** in M2, after the POS payments epic (TM-171) it builds on. It can be turned on per
  location, so the pilot may start without it if the provider or legal steps are late.
  This guest-facing payment page is a deliberate exception to
  "customer-facing display" in "Not doing" (decided by ERMO, 2026-12-03); other guest-facing
  screens stay on the Not doing list.
- **Depends on:** POS orders, checks and payments live (M1); a payment provider with Apple
  Pay; a public, unauthenticated guest page; a way to push a paid event to the POS.

Open questions. Each has a recommended default (proposed, 2026-12-14) in
`docs/tamal/09-pay-at-table.md` section 14 and `docs/decisions/product-scope.md`, "Pay-at-table
QR: recommended defaults for the twelve questions"; the founders confirm them:

1. Which payment provider in Mexico: fees and payout timing.
2. Google Pay too, since most guests in Mexico use Android?
3. Card payment without a wallet?
4. Tips: asked on the guest's screen?
5. Split bills (the contract already has an equal split) and partial payments by several
   guests at the same table.
6. What the waiter sees when a table pays.
7. Invoice (CFDI) requests from the guest.
8. Refunds.
9. QR tied to a table or to a location, and what happens when tables are merged or moved.
10. Commission: PRODUCT.md promises no commission on sales, so as written Tamal takes no cut of QR
    payments; only the payment company's fee applies. Confirm before pricing.
11. Guest page design: DESIGN.md has no pattern for a guest-facing page yet.
12. PRODUCT.md: add the guest as a user and this feature under v1.1+ once scheduled.

### Not doing

Delivery app integrations, self-service kiosk, customer-facing display (exception: the pay-at-table QR payment
page, see above), loyalty, marketing,
payroll calculation, formal accounting, automatic orders sent to suppliers.

## Where the two sources disagree, and what this roadmap chose

| Topic | Interview write-up | Meeting | Chosen |
|---|---|---|---|
| Alert channel | WhatsApp in the MVP | WhatsApp or in-app, both fine | In-app and push in the MVP; WhatsApp in v1.1. No dependency on business verification for the pilot. |
| Customer invoicing (CFDI) | In the MVP: nobody switches off their POS without it | Not mentioned | An M2 epic that starts with a decision ticket. |
| Photo capture | In the MVP | A paid tier with a usage cap | In M2, with the cap built in from the first version. |
| Suggested order list | In the MVP | v1.2+ mentions the purchase *calendar* | The list is in M2 (fixed min/max); the calendar stays in v1.2+. |

## Who does what

- **Guillermo**: the app platform (one app, four stores, offline sync) and the POS, front to
  back, including the `/v1/pos/*` endpoints.
- **Arturo**: design (`design.md`, tokens, UX flows), the API platform, and the ERP: catalog,
  inventory, purchasing, costing, finance and alerts.
- **Both**: the contract. A change to `packages/api-contracts` needs both approvals.

The meeting fixed "Arturo: design and ERP backend" and "Guillermo: POS frontend". Two areas
were left open and are assigned here as a starting point: the POS endpoints (to Guillermo,
because the sync client and the sync server are one problem) and the ERP screens (mostly to
Arturo, who designs them; a few read-only ones to Guillermo to balance the load).

## Reused from MermIA

The schema (tenants, locations, row-level security, menu, sales facts, ingredients, recipes,
suppliers, purchases), the costing engine, the CFDI 4.0 parser, the recipe template importer,
the pending-change and audit log machinery, and the cost alert rules. Parked: the WhatsApp
agent, the LLM eval harness, the parsers for another POS's exports (they come back as import
connectors in v1.2+).
