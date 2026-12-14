# 09 - Pay at the table by QR (plan)

Date: 2026-12-14. Status: **plan, proposed.** The scope is decided: ERMO, 2026-12-14, after
meeting Arturo, moved pay-at-table from a v1.1 candidate into launch scope (milestone
**M2 · MVP pilot-ready**). Every design choice below is a recommended default until the
founders confirm it (`docs/decisions/product-scope.md`, "Pay-at-table QR: recommended defaults
for the twelve questions"). Epic: TM-868. Nothing is built, and no payment provider account
exists yet.

## 1. What the guest does

1. Scans the QR stuck on the table (the same QR is also printed on the pre-check ticket).
2. Sees the table's open bill, live from the POS: dishes, amounts, discounts, total, what is
   already paid and what is due. No login, no app.
3. If the waiter split the bill, picks their check. Picks a tip (the restaurant's presets, or
   "otra cantidad", or none).
4. Pays on the provider's hosted page: Apple Pay, Google Pay or a card.
5. Sees "Pagado" with the amount and a short code to show the waiter, and can get the
   provider's emailed receipt.

The waiter's tablet shows "Pagado por QR" on that check within a few seconds.

## 2. Pieces

```
guest phone ──► guest page + /v1/guest/*  (API service, no login, table token)
                     │ reads the server copy of the order
                     │ starts a checkout ──► provider adapter ──► hosted checkout (provider's domain)
                     ▼
               qr_checkout row ◄── provider webhook /v1/webhooks/payments/{provider}
                     │ on capture: a Payment fact, merged like a push (merge_push)
                     ▼
               pos_order (server copy) ──► GET /v1/pos/sync/pull ──► tablets
```

- **Guest page.** A small static web page served by the API service under the product domain
  (`https://tamal.app/m#<token>`: the token sits in the URL fragment, which browsers never send
  to a server or in a `Referer`; the page sends it to the API in a `Tamal-Table-Token` header),
  plus JSON endpoints under `/v1/guest/*`. Spanish (es-MX),
  phone first, no cookies needed, no third-party scripts on our page.
- **Table token.** One per table: 128 random bits, base64url (22 characters), in the QR URL.
  The database stores only its SHA-256, like device tokens (`02-data-model.md` §3.6). An admin
  can rotate it (new token, old one dead at once) or revoke it; archiving the table revokes it.
- **Provider adapter.** One interface (section 6) with a Stripe implementation first and a fake
  for tests; Mercado Pago can be added behind the same interface.
- **Webhook handler.** Verifies the provider's signature, stores the raw event once, and turns
  a captured payment into a `Payment` fact in the order (section 5).
- **Tablet.** Merges the pulled order as it does today and shows the QR state (section 7).

## 3. Reading the open bill live, and a stale server copy

The guest page never talks to a tablet. Tablets push their orders (contract section 5) and the
guest page reads the **server's merged copy**, polling `GET /v1/guest/bill` every 5 seconds
while the page is open (the contract already says real-time is a pull every few seconds).

The server copy can be stale: a tablet offline, or a push still in its outbox, holds lines or
payments the server does not have. Two rules handle it.

**Freshness gate (before any money moves).** The server lets a guest start a checkout only
when every POS device of the location seen in the last 30 minutes (`pos_device.last_seen_at`,
not revoked) has synced in the last 90 seconds. Otherwise the page still shows the bill,
marked "Puede no estar al día", and replaces the Pay button with "Pide la cuenta a tu
mesero". Refusing to *start* a checkout is allowed: no sale or payment has happened yet, so
"the server never refuses a sale that already happened" is not touched. The numbers are
settings with these defaults.

**What a stale copy can still cause, and how each case ends:**

| Case | Result | Who fixes it |
|---|---|---|
| Lines added offline after the guest paid | The check has something due again; the tablet shows "Pagado por QR $X · falta $Y" | The waiter charges the rest |
| A cashier charged on a tablet whose push had not arrived, and the guest paid too | The check is paid more than it owes: `sync_conflict` (contract section 5.2), listed as "Cobrado dos veces" | A manager refunds one payment (section 9) |
| A line voided or discounted offline after the guest paid | Same as above: paid more than owed | A manager refunds the difference (full refund + charge again at launch) |
| A tablet dead for more than 30 minutes with unsynced lines | It drops out of the gate; its lines arrive when it comes back | As the first row |

No case loses money silently: every one ends with the server's normal flags and amounts.

## 4. Guarding against paying twice

Five layers, from cheapest to last resort:

1. **One active checkout per check.** A unique partial index on `qr_checkout (check_id) where
   state in ('open', 'authorized')`. A second guest at the same table sees "Alguien de tu mesa
   ya está pagando esta cuenta" and the page follows that checkout's state. Different checks of
   a split are paid in parallel.
2. **The tablet sees it.** Starting a checkout appends an order event `qr_checkout_started`
   (data: checkout id, check id, amount, tip, hold end); it ends with `qr_checkout_ended`
   (data: checkout id, outcome). Events are append-only and merge by id, so this rides the
   normal pull. While a checkout is active on a check, the tablet's payment sheet warns:
   "Un cliente está pagando esta cuenta por QR. ¿Cobrar de todos modos?" (warn, never block:
   the tablet may be offline).
3. **A hold with an end.** A checkout lives at most 10 minutes; then the server expires the
   provider session through the adapter and appends `qr_checkout_ended` (outcome `expired`).
4. **Authorize, then capture.** The checkout authorizes the card (manual capture). When the
   provider reports the authorization, the server re-reads the merged order: if the check
   still owes at least the checkout's amount, it captures; otherwise it **cancels the
   authorization**, the guest is never charged, and the page says "Tu cuenta cambió. Revisa el
   total y vuelve a intentar." This closes the race between a guest and a cashier whose push
   reached the server first.
5. **Flag and refund.** A double charge the server could not see (the cashier's payment was
   still offline) ends as `sync_conflict` "paid more than it owes" and a manager refunds.

Amount integrity: the server computes the amount from its copy (the check's `due`). The guest
chooses only which check and the tip; the provider session amount is set by the server.

## 5. The webhook becomes a payment fact

- **Checkout row.** `qr_checkout`: `id` (UUIDv7), `tenant_id`, `location_id`, `order_id`,
  `check_id`, `payment_id` (UUIDv7, generated when the checkout is created), `amount`, `tip`,
  `provider`, `provider_account_id`, `provider_checkout_id`, `provider_payment_id`, `state`
  (`open`, `authorized`, `captured`, `cancelled`, `expired`, `failed`), `hold_until`,
  timestamps. One row per attempt.
- **Events stored once.** `payment_provider_event` keeps each verified provider event by its
  provider event id (unique), so a repeated webhook is a no-op.
- **The fact.** On capture the server builds a `Payment` with the checkout's `payment_id`,
  `check_id`, `method: qr`, `amount` (applied to the check, without tip), `tip`,
  `reference` (the provider payment id), `created_at` (the provider's capture time),
  `created_by` (the location's system actor "Pago con QR") and `device_id` (the location's
  system device "QR"). It adds it to the stored order and runs the same `merge_push` a device
  push runs. Because the payment id is fixed per checkout, a repeated or late webhook unions
  to the same fact: idempotent by id, as contract section 5.1 requires.
- **Never refused.** The fact is stored whatever the order looks like: closed, cancelled,
  merged away, or the check no longer in the split ("never drop a check that a payment points
  at" keeps it). The server's flags say what a person must look at. Money that already moved
  is never dropped.
- **Shift.** A QR payment names the location's latest open shift at capture time; with none
  open, the location's latest opened shift, where it reads as a payment after the close
  (section 5.5 rule 3). It is not cash, so no drawer's expected cash moves; its tip is listed
  by method so the manager can pay card-like tips out.
- **Lost webhooks.** A reconcile job asks the provider about every `open` or `authorized`
  checkout older than its hold, and the guest page's return URL asks too. Both end in the same
  handler.
- **Sync to tablets.** The order's `updated_at` moves, so the next pull carries it.

## 6. Provider adapter

```
PaymentProvider
  onboarding_link(location) -> url            # restaurant connects or creates its account
  account_status(account_id) -> ready | pending | restricted
  create_checkout(account_id, amount, tip, currency, checkout_id,
                  success_url, cancel_url, expires_at) -> provider_checkout_id, url
  expire_checkout(account_id, provider_checkout_id)
  capture(account_id, provider_payment_id, idempotency_key)
  cancel_authorization(account_id, provider_payment_id, idempotency_key)
  refund(account_id, provider_payment_id, amount, idempotency_key) -> provider_refund_id
  fetch_payment(account_id, provider_payment_id) -> normalized state
  parse_webhook(headers, raw_body) -> ProviderEvent   # verifies the signature or raises
```

`ProviderEvent` is normalized: `authorized`, `captured`, `failed`, `expired`, `refunded`,
`refund_failed`, `dispute_opened`, each with the provider's ids and amounts in centavos.
Every call that creates money movement carries an idempotency key derived from the checkout
or refund id.

**Stripe (first).** Connect with Standard accounts and **direct charges**: the charge is made
on the restaurant's own Stripe account, Tamal takes no application fee, and Tamal is never in
the money flow. Hosted Checkout with `capture_method=manual`; Apple Pay and Google Pay appear
on Stripe's own domain, so no Apple Pay domain registration is needed while we stay on hosted
Checkout. Pending: Stripe sales must confirm that a Mexico platform can onboard Mexican
Standard accounts with direct charges, and the Connect fee for it (founder story).

**Mercado Pago (fallback).** OAuth-linked seller accounts with no marketplace fee, Checkout Pro.
Known limits from the research: Apple Pay on the web only in Safari after commercial enablement,
no Google Pay found, sellers need KYC level 6. The interface does not change.

## 7. What the waiter sees

- While a checkout is active: the order card and the check show "Pagando por QR…".
- After capture: the check shows "Pagado por QR · $580.00 + propina $58.00", a toast says
  "Mesa 4 pagó por QR", and the check's status is `paid` by the money rules (nothing typed).
- **Closing the table stays with the waiter.** The server never closes an order. When nothing
  is due, the floor shows the table as "Pagada · por cerrar" and the order offers "Cerrar mesa"
  in one tap; the waiter may still add a dessert first. An automatic close is a later setting.
- A double charge shows "Cobrado dos veces" on the order and in the manager's held list.
- The receipt: the guest has the on-screen receipt and the provider's email; the waiter can
  print one from the tablet as for any payment.

## 8. Tips

- The guest page shows the restaurant's `PosSettings.tip_presets_pct` computed on the check's
  `total` with money rule 16, plus "otra cantidad" and "sin propina".
- A custom tip is capped at the check's total, so the "tips more than the total" flag of
  contract section 5.2 cannot be raised from the guest page.
- The tip is charged with the bill into the restaurant's provider account and recorded on the
  `Payment` (`tip`). How staff get it is the restaurant's practice, as with card tips today;
  the shift report lists QR tips by method.

## 9. Refunds

- **At launch: full refunds only, started in Tamal.** A manager opens the order and taps
  "Reembolsar" on a QR payment (online only; `pos.void` and a manager PIN proof, the same as
  a reversal). If the order is closed, it is reopened first (contract section 5.2, v0.43.1).
  The server calls `refund` and, when the provider confirms, writes the payment's `reversal`
  with the manager as `by` and reason `qr_refund`. The provider keeps its own fee.
- A refund made in the provider's dashboard still arrives by webhook: the server writes the
  reversal with the system actor and reason `provider_refund`, and flags the order for a look.
- A dispute (chargeback) is stored and raises an alert; no reversal until it is lost.
- Partial refunds need a new contract fact (a reversal is whole): after launch.

## 10. No card data in Tamal

- Card numbers and wallet tokens are entered only on the provider's hosted page. Tamal stores
  provider ids, amounts and states, nothing else. This keeps PCI scope at the smallest level
  (SAQ A), still attested yearly by each restaurant with its provider.
- Logs and Sentry-like tools never record request bodies of the webhook route beyond ids, and
  never the table token (section 11).

## 11. Security

- **Token guessing.** 128 random bits cannot be enumerated. An unknown, rotated or revoked
  token gets the same answer as a malformed one ("Este código ya no es válido"), in the same
  time (lookup by hash).
- **Rate limits.** Guest reads: 60 a minute per IP and 30 a minute per token. Checkout starts:
  5 a minute per token, 20 an hour per IP. An IP with more than 20 unknown tokens in 10 minutes
  is blocked for 15 minutes. Limits are generous because guests share carrier IPs.
- **Bill privacy.** The guest sees the restaurant's name, the table label, the lines (name,
  quantity, modifiers, amount), discounts, IVA, total, paid and due. Never staff names
  (`assigned_to`, `created_by`), line or order notes, voided lines, device ids, other payers'
  references or methods (only "Pagado $X"), or anything of an order that is not open on that
  table now. After the order closes, the token shows nothing but "Gracias"; a payer sees their
  own receipt through a `receipt_key` (128 random bits) that only their browser received when
  the checkout started.
- **Tenant isolation.** The guest endpoints run without a user session. They call database
  functions that take the token hash and return only that table's bill, under a role that can
  do nothing else; no general service-role queries in that path.
- **Webhooks.** Signature checked on the raw body with the provider's secret (from the secret
  store, never in code), a 5-minute replay window, dedupe by event id, and the handler trusts
  only the amounts it reads back from the provider.
- **URL hygiene.** The token lives in the URL fragment and a request header, so access logs,
  proxies and the provider's `Referer` never see it; `Referrer-Policy: no-referrer` anyway, the
  header is redacted from logs, strict CSP and HSTS.
- **QR sticker swap** (a fake sticker sends guests to a phishing page). The domain is printed
  under the QR, stickers are tamper-evident, and the pre-check ticket carries the same QR.
- **Paying someone else's bill** with a photographed QR moves money in, not out; a manager
  refunds on request. The token can be rotated at any time.

## 12. Rollout

- A location turns pay-at-table on in its settings only when: its provider account is
  `ready`, every paired device reports an app version that knows `method: qr` and the two new
  event kinds (an older app refuses unknown values when it reads a pulled order), and its
  tables have tokens. The setting is off by default.
- The pilot may start without QR if the founder steps are not done in time.

## 13. Contract sketch

Prose only; the models change in the contract story (both devs approve). See
`03-api-contract.md` section 9.

## 14. Answers to the twelve roadmap questions (recommended defaults, proposed)

| # | Question | Recommended default |
|---|---|---|
| 1 | Provider | Stripe Connect Standard, direct charges, hosted Checkout (3.6 % + MX$3.00 + IVA per payment, paid by the restaurant). Fallback: Mercado Pago. Waits on Stripe sales' answer. |
| 2 | Google Pay | Yes, at launch (same rate on Stripe). |
| 3 | Card without a wallet | Yes, at launch (same hosted page). |
| 4 | Tips on the guest's screen | Yes: presets from `tip_presets_pct`, "otra cantidad" capped at the total, "sin propina". |
| 5 | Split bills and partial payments | Launch: the guest pays one whole check; a split made by the waiter gives several checks, paid in parallel. Custom partial amounts: after launch. |
| 6 | What the waiter sees | "Pagando por QR…", then "Pagado por QR · amount + tip"; the waiter closes the table (section 7). |
| 7 | CFDI from the guest | Launch: the page says "¿Necesitas factura? Pídela a tu mesero". Self-service later, with the M2 CFDI epic. |
| 8 | Refunds | Full refunds only, started by a manager in Tamal; dashboard refunds are recorded and flagged (section 9). |
| 9 | QR per table or per location; merges and moves | Per table. The token finds the open order on that table now; an order moved to another table moves with it; an order merged away follows `merged_into_order_id` within the location. No per-location QR. |
| 10 | Commission | None. Standard accounts with direct charges: only the provider's fee, paid by the restaurant. |
| 11 | Guest page design | Arturo adds a guest-page pattern to `DESIGN.md` (phone first, Spanish, Tamal's brand, no login). |
| 12 | `PRODUCT.md` | Done in this PR: the guest is a user, and pay-at-table is in the MVP list. |
