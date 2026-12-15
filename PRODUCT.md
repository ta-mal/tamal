# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

One React + TypeScript app, wrapped with Capacitor (iOS, Android) and Tauri (macOS, Windows) and also served in the browser (decision T3 in `docs/tamal/01-architecture.md`). The design language is the web app's; the native shells add printing and local storage, not a native look.

## Users

Restaurants in Mexico: independent owners and small chains (2 to 10 locations). Three people use one app, and what each sees depends on their role (T2, T7):

- **Waiters and cashiers** take orders, send them to the kitchen and charge, on a tablet or phone the restaurant shares, logged in with a 4 to 6 digit PIN. They work in the middle of service: in a hurry, standing, sometimes with dirty hands and in poor or bright light.
- **Owners and managers** run the back office (inventory, costs, purchases, expenses, real profit, alerts) with their own account, on a computer and on a phone; the ERP is designed for both, not phone-first with a stretched desktop or the reverse. Owners are typically 40 to 50+ and want things simple, visual, and with a view that looks like Excel.
- **Kitchen staff** count stock and record waste, by PIN, often in a storeroom or walk-in with bad wifi.
- **Guests** (since 2026-12-14, pay-at-table) scan the QR on their table on their own phone, see the open bill, add a tip and pay, with no login and no app. It is the only screen a guest sees (`docs/tamal/09-pay-at-table.md`).

## Product Purpose

Tamal is a POS and an ERP for restaurants: two modules of one app over one database, with AI as a helper. A sale on the POS discounts inventory by recipe, every dish has a cost, and the owner sees real profit (sales minus cost of goods, fixed costs and payroll), not gross margin.

It exists because the restaurants interviewed (November 2026, 7 businesses) did not lack sales data; they lacked everything around it, which lived in spreadsheets, notebooks, Drive and an external advisor. Success for the MVP: one real restaurant runs a full week on Tamal, and we know what it is worth to them.

## Positioning

- **No tied hardware and no commission on sales.** It runs on tablets, phones and computers the restaurant already has, with network ticket printers; owners resent equipment that is useless if they switch.
- **The POS and the ERP are one thing.** Inventory, costing and profit come from the sales the same app took, so nobody re-types them.
- **Capture without typing.** Supplier invoices by CFDI XML, supplier notes by photo (capped per plan), counts on a phone.
- **"The software pays for itself."** The app shows losses it detected (variance, waste, price jumps) in pesos.

## Operating Context

- A POS that stops when the wifi does is not a POS: the POS is offline-first and syncs later; if the main device fails, any paired phone continues (T6). The ERP is online-only, except the count screen.
- Sensitive POS actions (void, discount, reopen) record who did them and which manager authorized them with a PIN.
- Kitchen and bar tickets print on network ESC/POS printers.
- Alerts are passive and in the app, plus a daily summary for the owner: nobody has time to ask questions during service.

## Capabilities and Constraints

- **MVP (milestones M0 to M2):** POS orders, kitchen routing, payments, split bills and cash shifts; menu, floor and staff setup; ingredients, recipes and stock that discounts itself; dish costing; expenses, payroll and real profit; suppliers and purchases (CFDI XML, photo capture); counts, variance and waste; alerts and the daily summary; releases on iOS, Android, Mac, Windows and web; pay at the table by QR (Apple Pay, Google Pay, card; no commission, only the payment company's fee).
- **Later (v1.1+):** AI recommendations ("Dime qué hacer"), multi-branch, anti-fraud views, upsell at the POS, a WhatsApp channel, forecasting, a supplier marketplace.
- **AI never produces a number** (T10). In the MVP it only reads a photo of a supplier note into a draft a person confirms.
- **Money:** integer centavos, prices include IVA, one totals engine that closes to the centavo with tips and split checks (T8).
- **Undecided:** the final domain and trademark (TM-130), customer CFDI invoicing in the MVP and its provider (TM-216), the price (target around $2,000 MXN a month, pending the price analysis TM-223).

## Brand Commitments

- **Name:** Tamal (formerly MermIA). The final domain is still open.
- **Mascot:** a cartoon tamal. The AI assistant is "el tamalito".
- **Voice:** Mexican Spanish in everything customers see, and Tamal talks to them as **tú**: close and direct, like a good manager ("Se te acabó el aguacate en Centro"). El tamalito may use light humor. Code and technical docs stay in English.
- **Feel:** both modules must feel modern, snappy and fluid, with animations. The POS is fast and simple for a waiter in the middle of service. The ERP shares the POS's style, but its modules and structure are clearly different because it has many more sections, and it works as well on a desktop as on a phone.

## Evidence on Hand

- The November 2026 interviews (7 businesses), summarized in `docs/tamal/00-roadmap.md`: what they need and how many of the 7 asked for it. Restaurants and people are never named.
- The demo restaurant "Taquería El Güero" (fictional) in `packages/fixtures`, used by the mock API and the local database.
- No logo, mascot artwork, customers, testimonials, case studies or pilot results exist yet. Do not invent them.

## Product Principles

1. **Capture is the product.** If entering data is work, the ERP fails; every screen earns its place by removing typing.
2. **Service never waits.** The POS works offline, answers instantly, and never refuses a sale that already happened.
3. **Tell, don't make them ask.** Problems arrive as alerts in pesos, not as reports to dig through.
4. **Exact to the centavo.** Money is never approximate, and AI explains numbers but never makes them up.
5. **One app, two jobs.** Same system and feel for the waiter and the owner; each module is shaped by its own job.

## Accessibility & Inclusion

WCAG 2.2 AA throughout, plus rules for the service floor: text readable without reading glasses for owners of 40 to 50+, large POS touch targets usable in a hurry and with dirty hands, nothing that depends on color alone, and screens that stay legible in low light and in bright sun.
