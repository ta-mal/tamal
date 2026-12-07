# Product scope

Owner: both founders.

## Now

- 2026-12-07: M0 (contracts and foundations) is mostly on main: contract v0.4 (#278), ERP tables (#279), design system (#281), `/v1` skeleton (#301), demo restaurant (#299), POS flows wireframe (#303).
- 2026-12-07: M1 (POS core loop, inventory, costing, finance) is in progress. Open client PRs by Guillermo (#245 to #266) are not merged.
- Next: M2 pilot readiness. Customer CFDI invoicing in M2 starts with a decision ticket (TM-216).
- Waiting on: price analysis (TM-223), trademark filing (TM-130).

## Open questions

1. **Customer CFDI invoicing in the MVP, and its provider.** Roadmap chose "an M2 epic that starts with a decision ticket". Decides: both. Tracked in TM-216 (`PRODUCT.md` "Undecided").
2. **Price.** Target around $2,000 MXN a month, pending TM-223. Decides: both.
3. **Pay-at-table QR**: twelve open questions listed in `docs/tamal/00-roadmap.md` ("Pay-at-table QR"). Decides: ERMO (idea owner), then both. Asked 2026-12-03 in #280.

## Decisions

### 2026-12-03 · Pay-at-table QR is a v1.1 candidate, an exception to "no customer-facing screens"

- Status: active
- Decided by: ERMO
- Why: requested by ERMO. A guest scans a table QR, sees the open bill and pays with Apple Pay. It needs the POS orders and payments of contract v0.4, so it applies only to restaurants on Tamal's own POS.
- What it means: not scheduled; the M1 and M2 epics come first. The guest payment page is the only guest-facing screen allowed; other guest-facing screens stay on "Not doing". `PRODUCT.md` still has to add the guest as a user once it is scheduled.
- Links: PR #280, `docs/tamal/00-roadmap.md` ("Pay-at-table QR").

### 2026-11-30 · Tamal is a POS and an ERP in one app, with AI as a helper

- Status: active
- Decided by: both (founders' planning meeting)
- Why: in 7 interviews nobody lacked sales data. They lacked inventory by recipe, real profit, price alerts, ordering lists and leak detection. MermIA was an assistant on top of someone else's POS.
- What it means: two modules of one app over one database. A sale discounts inventory by recipe, every dish has a cost, and the owner sees real profit. No tied hardware and no commission on sales. Target customers: independent owners and small chains (2 to 10 locations).
- Links: `docs/tamal/00-roadmap.md` ("What changed"), `PRODUCT.md`, `CLAUDE.md` ("Pivot, 2026-11-30").

### 2026-11-30 · Milestones M0, M1, M2, then v1.1 and v1.2+

- Status: active
- Decided by: both
- Why: the roadmap's four findings: capture is the bottleneck; passive alerts beat a chat; owners are 40 to 50+; no tied hardware.
- What it means: M0 contracts and foundations; M1 the core loop; M2 pilot-ready (purchasing, inventory control, alerts, customer CFDI, releases on five targets). v1.1 is "Dime qué hacer" (AI recommendations, multi-branch, WhatsApp channel, subscription billing). v1.2+ is "Opera solo".
- Links: `docs/tamal/00-roadmap.md` ("Milestones").

### 2026-11-30 · Alerts in the app and push in the MVP; WhatsApp in v1.1

- Status: active
- Decided by: both (roadmap choice between the interview write-up and the meeting)
- Why: no dependency on WhatsApp business verification for the pilot.
- What it means: alerts and the daily summary are in-app and push. The WhatsApp channel waits for v1.1.
- Links: `docs/tamal/00-roadmap.md` ("Where the two sources disagree").

### 2026-11-30 · Not doing

- Status: active
- Decided by: both
- Why: scope for the MVP.
- What it means: delivery app integrations, self-service kiosk, customer-facing display (except the pay-at-table page), loyalty, marketing, payroll calculation, formal accounting, automatic orders sent to suppliers.
- Links: `docs/tamal/00-roadmap.md` ("Not doing").
