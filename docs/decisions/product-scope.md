# Product scope

Owner: both founders.

## Now

Status (2026-12-07): Tamal is a POS and an ERP in one app; milestones M0, M1, M2, then v1.1+. M0 is mostly on main, M1 in progress.

- 2026-12-30: #2232 (on main once its PR merges): an invoice is linked to its order from its review, and one that brings a part of a typed delivery is saved in one step ([data-model](data-model.md)); point 7 of the TM-2070 entry no longer holds.
- 2026-12-30: comparing in Finanzas says "Datos desde el 15 nov" and no difference when the older period starts before the first sale, or before a location that opened since (#2233, contract and migration, on main once its PR merges).
- 2026-12-30: #2238 (in progress, branch `TM-2238`): Reportes shows up to 366 days (by day, week or month) with one request per period; the 92-day limit of TM-2062 is gone ([money](money.md)).
- 2026-12-30: #2237 (in progress, branch `TM-2237`): Reportes adds Forma de pago and aligns Platillo with the sales total.
- 2026-12-30: Finanzas flags missing payroll in either period and keeps the signed profit difference in neutral text (#2234, on main once its PR merges).
- 2026-12-30: Reportes in the office has Ventas (sales, bills, average ticket) and Cortes under the same dates as Finanzas (TM-2062, on main once its PR merges); no "Forma de pago" and at most 92 days until the API answers by payment and by day.
- 2026-12-25: Cuenta and Cobrado tell the waiter what to do when a guest asks for a factura (#1558, on main once PR #1561 merges); the real flow is the CFDI epic #215.
- 2026-12-26: the daily summary (#214) is a screen inside Finanzas: the last day with sales, two charts (where the sales went, the last seven days), what to review and a text to share; its phone notice waits for #213.
- 2026-12-07: M0 (contracts and foundations) is mostly on main: contract v0.4 (#278), ERP tables (#279), design system (#281), `/v1` skeleton (#301), demo restaurant (#299), POS flows wireframe (#303).
- 2026-12-19: the POS guests are optional chips inside the order; a free table opens straight on the menu (#1134, this PR).
- 2026-12-19: the waiter's phone order screen follows design section 7 (menu first, a bottom bar with Enviar and Cuenta always in view, one-row head; #1144, on main once its first PR merges); the floor tiles, the dish sheet and tablet portrait remain on #1144.
- 2026-12-19: after a split the "Cuentas" bar shows every part and Cobrar charges one part, not the whole table (#1164, on main once its PR merges).
- 2026-12-20: a tablet's ticket shows four or more lines, with the buttons on the selected line only, and the split button in the foot (#1191, #1190, on main once its PR merges).
- 2026-12-20: on a phone the ticket is a bar (what waits to go, the total, Enviar, Cobrar, Cuenta) that opens the order as a sheet, and the strips above the menu are one row each (#1144, on main once its PR merges).
- 2026-12-19: the cashier pays from the table's sheet with one-tap Exacto and bills built from what is due (#1136, on main once its PR merges).
- 2026-12-20: an occupied table opens straight on its order (no preview sheet); the cashier pays from the order screen's Cobrar (#1166, on main once its PR merges).
- 2026-12-07: M1 (POS core loop, inventory, costing, finance) is in progress. Open client PRs by Guillermo (#245 to #266) are not merged.
- 2026-12-13: the menu editor's first slice (dishes: list, create, edit, duplicate, archive) is on main (#679); the second slice (modifier groups, the groups a dish asks, "Agotado" per location) is on main once TM-158's second PR merges. Per-location prices and bulk prices (#134) are still open on #158. 2026-12-14: the third slice (the dish's tax rate and station) is on main once TM-158's third PR merges.
- 2026-12-14: the POS floor's "Para llevar" and "Venta rápida" buttons are on main once the TM-164 takeout PR merges; the number of guests is still open on #164. 2026-12-14: the optional guests field when opening a table is on main once the TM-164 guests PR merges.
- 2026-12-14: archived categories, focus when a form closes and two screen-reader fixes in the menu editor (#820, on main once its PR merges).
- 2026-12-14: a dish archived while its form is open closes that form (#806, on main once its PR merges). A late modifier-group answer likewise touches only its own form (#813, on main once its PR merges).
- 2026-12-14: a dish's price per location (the form's "Precio para") is on main once TM-820's PR merges (#820).
- 2026-12-14: the ERP "Costo por platillo" screen (list, table view, detail with price history; #191 first slice) is on main once TM-191's PR merges.
- 2026-12-14: the inventory "Existencias" screen (stock by storage area, "Bajo mínimo" filter, movements per ingredient) is on main once TM-185's first PR merges; tablet access and movements for the kitchen (#851) remain on #185.
- 2026-12-15: "Existencias" also opens on a PIN tablet for sessions that hold `inventory.read` (stock without costs); movements by date and movements for the kitchen (#851) remain on #185.
- 2026-12-16: "Enviar" returns to Mesas with a toast, can send only some dishes, asks before leaving with unsent dishes and asks "¿Salió la comanda?" after a printer timeout (#1038, on main once its PR merges); rerouting to another printer, rush and the rail's Mesas warning remain on #1038.
- 2026-12-30: Personal, Salón y mesas, Estaciones, Dispositivos, Impresoras and Ajustes have the redesign: what is added or changed opens in a panel, and a table's panel has its seats, its order and its QR code (#2071, on main once its PR merges).
- Next: M2 pilot readiness. Customer CFDI invoicing in M2 starts with a decision ticket (TM-216).
- Waiting on: price analysis (TM-223, open).
- 2026-12-14: pay-at-table QR is in launch scope (M2), decided by ERMO after meeting Arturo; epic TM-868, plan `docs/tamal/09-pay-at-table.md` (on main once TM-868's plan PR merges). Its twelve questions have recommended defaults, proposed (entries below). Nothing built; no provider account exists. Waiting on the founder steps of TM-868 (Stripe sales' answer, platform account, lawyer's check of the 2026-12-02 CNBV/Banxico rules).
- 2026-12-14: the QR codes of the tables ("Salón y mesas": show, print, generate a new one, turn off; #873) are on main once its PR merges. #900 and #901 (tools always shown, a manager reads the flag) are on main once their PR merges.
- 2026-12-07: the name and domain ticket TM-130 is closed (#130, 2026-12-07); the IMPI trademark filing is tracked outside GitHub by Arturo. `PRODUCT.md` "Undecided" still lists the domain and trademark as open; that text is stale.
- 2026-12-29: the redesign's base (colours, buttons, fields, sheets, logo) is in the app for every screen, and its mockup is in `design/rediseno` (#2052, on main once its PR merges); each screen is redone in its own ticket (#2053 to #2074).
- 2026-12-29: the redesign's moving pieces, `SlidePanel`, `SlideTabs` and `GrowBar` (`apps/app/src/ui`, described in `DESIGN.md`), are in the app and used on Finanzas › Gastos (#2053, on main once its PR merges); the screens that follow build on them.
- 2026-12-30: Menú reads as a printed menu, and a dish opens in a panel over it (`DishPanel`, tab "Datos") where "Agotado" is saved with the rest (#2065). The same panel has "Receta", with the cost and the profit always at its foot, and Costos opens it there (#2066, on main once its PR merges).

- 2026-12-29: the navigation has two sides, the office and the point of sale, with "Más" for what is set up once (#2054, on main once its PR merges).
- 2026-12-29: Costos shows cost and profit per dish as parts of the price without IVA, what leaves the most first, with no target or suggested price (#2064, on main once its PR merges); editing the recipe in its panel is #2066.
- 2026-12-30: Inventario orders by supplier with "Pedir" and adds what came with "Agregar", in panels over the page, and the Compras tab is gone (#2070, on main once its PR merges).
- 2026-12-30: Inventario shows each ingredient's stock against its minimum and maximum, and counts it and changes its levels in a panel (#2067, on main once its PR merges).
- 2026-12-30: a new ingredient is added in a panel with the pack it is bought in, its supplier, its storage area and what there is of it (#2068, on main once its PR merges); its supplier field shows where the API answers `/v1/suppliers`, which the real one does since #2223.
- 2026-12-19: the POS uses the same Forest Glaze look as the rest of the app (ERMO; #1124, on main once its PR merges); `docs/tamal/08-pos-design.md` keeps layout and tap rules, colors come from `DESIGN.md`.
- 2026-12-30: Gastos shows the total of the chosen dates split by category, with filters kept in the address, and an expense opens in a panel to change it (#2060, on main once its PR merges); creating and changing categories is #2057, and Costos fijos, Nómina and El mes take the same pieces in #2061.
- 2026-12-30: Ajustes has the restaurant's types of expense (name, fixed or variable, colour, active) and the colour of each concept in the charts; a type can also be made inside Nuevo gasto (#2057, on main once its PR merges). Only Costos draws with `chart_colors` so far; #2058 and #2060 follow.
- 2026-12-30: Costos fijos, Nómina and El mes have the format of Gastos: a total with its bar and one list; a payroll week counts whole in the month it ends in, and the week with nothing recorded goes first with its button (#2061, on main once its PR merges).
- 2026-12-30: Finanzas opens on a board (profit, sales, costs, margin, sales and profit over time, where the costs went) with one row of tabs, and the full account is a panel instead of the tab Desglose (#2058, on main once its PR merges).
- 2026-12-30: Resumen of Finanzas compares two periods when "Comparar" is pressed: "Antes", the difference in pesos and a dashed line (#2059, on main once its PR merges); the row of dates is `ui/DateRow`, for Reportes (#2062) too.
- 2026-12-17: the pre-check's QR is a one-time pay link per check, made by the server when the tablet prints it: contract v0.55.0 and the mock are on main once the TM-905 PR merges; the real route and the guest page are Arturo's (#871, #878, #881, #882).

## Open questions

### 2026-12-29 · The redesign on the POS screens

- ERMO chose Forest Glaze for the POS on 2026-12-19 (entry below). #2052 changes the shared tokens, so the POS changes look too; its layout and tap rules do not. Options: the POS takes the redesign, or it keeps its own values. Decides: ERMO, with Arturo. Not asked yet.

### 2026-11-30 · Customer CFDI invoicing in the MVP, and its provider

- The roadmap chose "an M2 epic that starts with a decision ticket". Decides: both. Tracked in TM-216 (`PRODUCT.md` "Undecided").

### 2026-11-30 · Price

- Target around $2,000 MXN a month, pending TM-223. Decides: both.

### 2026-12-03 · Pay-at-table QR

- Twelve open questions are listed in `docs/tamal/00-roadmap.md` ("Pay-at-table QR"). Decides: ERMO (idea owner), then both. Asked 2026-12-03 in #280.
- 2026-12-14: each now has a recommended default, proposed (entry "Pay-at-table QR: recommended defaults for the twelve questions"). Still open until the founders confirm them; the provider choice also waits on Stripe sales' answer (TM-868 founder story).

## Decisions

### 2026-12-30 · Reportes by payment method and dish (TM-2237)

- Status: active
- Decided by: Arturo (issue #2237, "Decisiones que aplican", separate tips and the refund date, and in chat on 2026-12-30 for "Vendidos"). The tablet behavior is proposed.
- Why: owners need sales by payment method and the same sales total in every table.
- What it means:
  - Point 5 of [TM-2062](#2026-12-30--reportes-ventas-and-cortes-by-dates-tm-2062) changes. Reportes offers "Forma de pago" for up to seven days with a separate "Propina" column.
  - Point 7 changes. "Platillo" now counts refunds on their own business date, like the sales total. "Vendidos" counts paid units sold in the selected dates less returns of those units in the same period. Refunding an earlier sale changes only the amount.
  - (proposed) Installed tablets keep the original "Lo más vendido hoy" ranking.
- Links: [#2237](https://github.com/ta-mal/tamal/issues/2237), [money rules](money.md#2026-12-30--sales-by-payment-method-and-the-day-of-a-dish-refund-tm-2237).

### 2026-12-30 · Finanzas does not compare with days before the first data (TM-2233)

- Status: active
- Decided by: Arturo (issue #2233, and in the session on 2026-12-30 for points 2 and 3, which replace the issue's "first sale, expense or payroll" and "the one that started last"). The points marked (proposed) are the TM-2233 branch's. ERMO has not reviewed any of it.
- Why: a restaurant that started on 15 November seems to sell twice as much in December, because November holds half a month.
- What it means:
  1. The server says since when there is data (`IncomeStatement.data_since`), so "no history yet" and "closed" stop reading the same. When the older period starts before it, the page says "Datos desde el 15 nov" and gives no difference. It never cuts the period by itself.
  2. A location has data since its first sale (Soft Restaurant's too). Its expenses and payroll set the date only when it has never sold. Recurring expenses never set it.
  3. With every location, one that opened later counts only in the periods in which it was already open: opening one in November does not block September against August. When its first data falls inside the older period, that period is partial and the page says so.
  4. (proposed) When the newer period has a location that the older one does not (November against October), the growth would be the new location's. The page says the date it started and gives no difference; each location can still be compared by itself.
  5. (proposed) A sale is one the statement counts. An open, held, left-out, cancelled or voids-only bill is not one, nor is an imported day of zeros.
  6. Nothing is compared against a period with no sales: it says "Sin ventas", whether it was closed or had only costs. The period on screen may have none and still be compared, because selling nothing after having sold is a real drop. "Sin datos" is for a period before the first data with nothing recorded, costs included.
  7. (proposed) One notice at a time: this one, then no sales, then missing costs, then payroll. The day counts are left out too, since nothing is compared.
  8. (proposed) Each figure says "Antes —" beside "Datos desde" and "Sin ventas". The date says its year unless it, both periods and today are of the same one.
- Links: #2233, #2059, #2234, `supabase/migrations/20261230180000_income_statement_data_since.sql`, `apps/app/src/modules/erp/finance/periods.ts`, `apps/api/tests/pos/test_income_statement_since_db.py`.

### 2026-12-30 · Finanzas warns of missing payroll when comparing periods (TM-2234)

- Status: active
- Decided by: Arturo (issue #2234). The points marked (proposed) are assumptions in the ticket.
- Why: missing payroll can make profit look higher and turn an incomplete comparison into an apparent improvement.
- What it means:
  1. Finanzas warns when either period lacks payroll, even for just one location. With comparison off, “Para revisar” stays as it was.
  2. (proposed) “Falta nómina” shows the dates of the affected period. If both lack payroll, one notice names both periods, current dates first, joined by “y”.
  3. (proposed) The board and “Cuenta completa” keep the signed profit difference without green or red while either period lacks payroll.
  4. (proposed) When missing costs limit the comparison to sales, only the costs notice appears.
- Links: #2234, #2059, `apps/app/src/modules/erp/finance/periods.ts`, `apps/app/e2e/finance-compare.spec.ts`.

### 2026-12-30 · Personal and the pages of "Más" in panels (TM-2071)

- Status: proposed; ERMO has not reviewed it
- Decided by: Arturo (2026-12-30, in chat, recorded by his agent): the true words about a table's code, and that "Imprimir códigos" asks before it closes
- Recorded by: ticket #2071 (Arturo), built by his agent, for the rest
- Why: these pages had a form open inside the page for each thing, and leaving could drop what was typed or a table's QR code.
- What it means:
  - A person, an area, a table, a station and a printer are added and changed in a `SlidePanel`. Archiving and "Dar de baja" keep asking where they were.
  - A table is a tile; its panel has number and seats, Subir and Bajar, its QR code and "Archivar mesa".
  - A table's panel shows its code, with its own "Imprimir", while the page holds it: until the person leaves Salón y mesas or changes the location. To print one table again, open it again: the other tables' codes are not touched. Every way of closing with a code on screen asks first and says so, and saving the table keeps the panel open.
  - A code that this page may have killed is dropped, not shown: when it is turned off, and when the answer to a new code or to turning it off is lost. One that another person replaced meanwhile is not noticed.
  - "Imprimir códigos" prints every table of the location. It uses the codes that the page holds and makes new ones for the rest; if some of those already had a code, it asks first and says how many will stop working. No text says "una sola vez".
  - Closing "Imprimir códigos" (its button, Escape, Back, a tap outside) asks first, each time, while it has codes.
  - Ajustes asks before leaving with something typed: another page, Salir, the system Back, a reload. "Volver sin guardar" leaves at once, as its name says. It asked nothing before.
  - A write with no answer says that nobody knows if it was stored, locks its fields and sends the same request again.
  - One write at a time in a panel: nothing is archived, and no code is made, while the form is being saved.
  - A panel with something typed saves over the row that it showed, even if the list under it was read again: another person's change is told before it is replaced.
  - Settings saved while a type of expense or a colour is open over the page leave the person there.
  - A change refused because someone else saved first keeps what was typed (before, Personal closed the form and Ajustes read everything again over it).
  - Below 1100 px Ajustes has two views at its top, "Restaurante" and "Tipos de gasto y colores".
- Links: https://github.com/ta-mal/tamal/issues/2071

### 2026-12-30 · A dish's recipe and its cost in the dish's panel (#2066)

- Status: active; the order of the save and the read before it are proposed defaults
- Decided by: Arturo (#2066: the tab, the live cost, the price and the new ingredient captured there); the details by the implementing agent
- Why: the cost has to be seen while it is typed, and what is seen must be what the server says after saving.
- What it means: the live cost follows `app.recipe_cost`: whole numbers, one rounding at the end, a preparation costed from its own recipe (its yield is not applied again). `fixtures/recipe_costs.json` holds both sides to the same centavos. With the recipe untouched, the API's own cost shows. One "Guardar" writes the dish, then the prices typed for ingredients without one, then the recipe. Before any of it the recipe and the prices are read again; if someone else changed them, or the cost is no longer the one on the screen (also when only the dish's price is typed), nothing is written and it is told. A line the API would refuse (its ingredient archived, its unit gone) is named before anything goes out, and that recipe shows no cost. What is known to be stored (the dish, each price with its amount, the recipe) is kept in one record (`stored.ts`), and every notice comes from it. If the recipe fails after the dish, the panel stays and says what was saved. Only `costing.read` asks the API for costs (without it no such request leaves); only `inventory.write` edits the recipe. An account without `catalog.write` still gets the read-only cost detail in Costos. The API has no version on a recipe, so one saved by someone else in the instant between that read and the save is replaced by a new version; and a recipe cannot be left empty, since the API needs one line.
- Links: #2066, #2064, #2065, `apps/app/src/modules/admin/useDishRecipe.ts`, `recipeRules.ts`.

### 2026-12-30 · Reportes: Ventas and Cortes by dates (TM-2062)

- Status: active; point 3 superseded by [Sales by business day, up to a year (TM-2238)](money.md#2026-12-30--sales-by-business-day-up-to-a-year-tm-2238)
- Decided by: Arturo (issue #2062, "Decisiones que aplican"); the points marked (proposed) are the TM-2062 branch's.
- Why: Finanzas says what was left; Reportes says what was sold, to whoever holds `reports.read`, with no profit.
- What it means:
  1. Two tabs, Ventas and Cortes, under one row of dates, the one of Finanzas: a choice made in one page is there in the other. "Comparar" is only in Ventas and reaches the figures and the charts, never the table.
  2. Sales are with IVA and less dish refunds, as the corte says them ("con IVA" is written beside them). Finanzas says them without IVA, so the two pages do not match by design.
  3. The API gives no figures by day. The page asks for one `group_by=hour` per day or week drawn and adds up the totals, at most 14 requests, so at most 92 days are seen; longer periods, "Este año" from April included, say so (proposed). So "Mes" does not come up yet.
  4. By hour, dish or waiter the API answers up to 7 days; a longer period says so and nothing is asked for.
  5. "Forma de pago" is not offered: `GET /v1/reports/sales` refuses it, and answering needs a rule for tips, change and refunds (proposed: a server ticket).
  6. The figures, the charts and the table on screen are of the same moment: when a table comes with another total, the figures are read again. Periods of different length say the difference in bills per day with one decimal.
  7. The dish table counts a refund on the day of its bill and the figures on the day it was given back, as the API does. With a refund of an earlier day's bill the two totals differ.
  8. Cortes shows those of the dates, 30 at a time (proposed); it opens on the last 7 days while nobody has chosen a period, so last night's is there on a Monday. The empty section "Pedidos" is gone.
  9. With several branches Reportes shows one, the first at the start: the API has no total for all (proposed).
- Links: #2062, #2063, #2059, `apps/app/src/modules/erp/reports/`, `apps/app/src/modules/erp/periods.ts`, `useDates.ts`.

### 2026-12-30 · What a copied dish takes, and how "Agotado" is saved with the dish (#2065)

- Status: active; the list of what a copy takes, and stopping a repeated name, are proposed defaults
- Decided by: Arturo (#2065: the panel, duplicating, "Agotado" saved with the rest); the details by the implementing agent
- Why: tablets sell from this menu, so a save must not undo what a tablet did, and a copy must not carry what names one dish only.
- What it means: "Duplicar" opens a new dish with the data of the first; nothing is made until it is saved. It takes the category, kind, price, minimum and open price, IVA, station, modifiers, position, weight rules, description and allergens. It leaves the SKU, the kitchen name (`short_name`, which the kitchen ticket prints instead of the name; it was copied before), the sold-out mark, the recipe and the dish's own cost target. With several locations the station does not go either: the API refuses one on a dish for all, and the form has no station there yet (#158). A new name equal to another dish's (accents and capitals aside) is refused by the form, not by the API; a dish that already repeats a name can still be saved. `is_available` is sent only when the person changed it, and the mark is read again just before: a tablet's mark does not move the dish's version, so the API would accept a stale one. If it is another, the form says so and writes nothing. A mark made between that read and the save is still lost; closing that needs the server. When the answer to a save, a copy or an archive does not come, the panel reads the server before it saves again or closes, and says what it found.
- Links: #2065, #772, #1967, `apps/app/src/modules/admin/DishPanel.tsx`, `menuForm.ts`.

### 2026-12-30 · A new ingredient in one panel, with its pack (TM-2068)

- Status: active
- Decided by: Arturo (issue #2068); the readings marked (proposed) are the TM-2068 branch's.
- Why: an ingredient is bought by the box and used by the millilitre; adding one should not send anybody to three other screens.
- What it means:
  1. The unit can be a measure or a pack. A pack says what it holds, and a box of cans or bottles what each of those holds. Stock is kept in the base unit and the pack is what it is ordered and received by.
  2. A supplier or a storage area with the same name, in any capitals, accents or spaces, is not made again: the panel offers the one there is.
  3. The first amount is stored as an `opening_balance` movement, not as a count, so it never reads as surplus or shortage (proposed).
  4. The cost stays required, as before the redesign, and is asked per the chosen unit (proposed).
  5. After a request with no answer the fields stay locked and Guardar sends the same requests with the same keys, so nothing is made twice (proposed).
- Links: #2068, `design/rediseno/d3.html#inventario`, `apps/app/src/modules/erp/inventory/NewIngredientPanel.tsx`.

### 2026-12-29 · The two sides on a paired tablet (#2054, proposed)

- Status: proposed
- Recorded by: the PR of #2054; the ticket does not say it and neither founder has confirmed it
- Why: a PIN starts in the point of sale, so "Volver" would name a page they were never on; and the printers belong to the tablet and must open with no network.
- What it means: until a PIN has been in the office, the button to it reads "Negocio"; afterwards, "Volver". A paired tablet keeps Impresoras in its point of sale; an account has it in "Más".
- Links: #2054, `docs/tamal/05-app-shell.md` section 2.

### 2026-12-29 · The office and the point of sale are two sides of the navigation (#2054)

- Status: active
- Decided by: Arturo (#2054, "Decisiones que aplican")
- Why: selling and running the business are different jobs, and one list of sixteen places served neither.
- What it means: an owner starts on Finanzas (before, the manager's side opened on Dispositivos: `architecture.md`, "App shell on main's client", 2026-12-13) and finds Punto de venta at the bottom of the rail; there, "Volver" goes back to the page they left. What is set up once is in "Más"; Compras is a tab of Inventario. Permissions do not change: whoever saw a screen still sees it. A PIN still starts in the POS. The rail is 88 px at every width, without the groups and sub-sections of #1110.
- Links: #2054, #1110, `docs/tamal/05-app-shell.md` sections 2 and 3.

### 2026-12-30 · Inventario orders and adds from the same page (TM-2070)

- Status: active
- Decided by: Arturo (issue #2070); the readings marked (proposed) are the TM-2070 branch's.
- Why: ordering and receiving are small acts done while looking at the shelves; a page of their own loses the place.
- What it means:
  1. "Pedir" lists what each supplier sells, what is missing first with the quantity written. An order moves no stock.
  2. "Agregar" has Pedidos (receive an order, all of it or a part), Sin pedido (one ingredient, no order) and Compras (the invoices and purchases of the old tab). No notice of orders at the top of the page.
  3. The tab Compras is gone; the review of an invoice still takes the whole page, as Contar does (proposed).
  4. Who reads purchases and cannot write them (support) gets one button, "Compras", to read orders and purchases (proposed).
  5. An answer that never came locks what was typed and sends the same request again with the same key.
  6. (proposed) Before an order or a receipt is saved, what another person can have changed is read again; if it did, nothing is sent and the panel says what (review of TM-2070). Between that read and the write somebody can still get in: the server does not take the amounts the person was looking at.
  7. (proposed) An invoice that brings a part of a typed delivery asks too, and saying it is the same does not save it: the delivery is cancelled by hand first and the rest is received again. The API only replaces a whole delivery (#2232).
- Links: #2070, `apps/app/src/modules/erp/purchasing/`, `apps/app/e2e/purchase-orders.spec.ts`.

### 2026-12-30 · Inventario shows the level of each ingredient (TM-2067)

- Status: active
- Decided by: Arturo (issue #2067); the readings marked (proposed) are the TM-2067 branch's.
- Why: what matters of the storeroom is how far each ingredient is from running out, not what it is worth.
- What it means:
  1. The bar is full at the maximum and has a line at the minimum: green, yellow up to 40 % over the minimum, red under it. With no maximum there is no bar. Costs leave the list and stay in the panel.
  2. A stock below zero reads "Por contar" and "—" on the Inventario screens and in "Pedido sugerido". The API, the ledger and the panel's last movements keep the real numbers.
  3. A full shelf is never yellow, so with the minimum equal to the maximum it is green or red; a minimum of 0 warns of nothing (proposed).
  4. The count in the panel starts empty and empty is no count, so opening it to change a level never counts (proposed). It is the same quick count as "Contar".
  5. A minimum over the maximum is refused in its field; before, saving took the maximum out.
- Links: #2067, `design/rediseno/d3.html#inventario`, `apps/app/src/modules/erp/inventory/`.

### 2026-12-29 · Costos shows cost and profit per dish, with no target (TM-2064)

- Status: active
- Decided by: Arturo (issue #2064); the readings under "What it means" marked (proposed) are the TM-2064 branch's.
- Why: not every dish should leave the same, a soft drink is not judged as a cut of meat; the screen shows facts and the assistant interprets them.
- What it means:
  1. Each dish has a bar of two parts, cost and profit, in percent of its price without IVA. The cost is the API's `food_cost_pct` to one decimal and the profit is 100 less that, so the two always add up; with a cost above the price they read 180% and -80% and the bar is all cost (proposed).
  2. The order is by profit in pesos (`margin`); a loss goes after, and a dish with no cost last.
  3. The target, "Margen bajo", the suggested price and the ways to reach the target leave the list and the dish's panel. The stored target, the alerts and Inventario > Recetas keep theirs.
  4. "Sin costo" is a dish with no recipe and "Incompleto" one whose recipe has an unpriced ingredient. `DishCost` says `missing` for both, so the screen also reads `GET /v1/recipes` (same permission). The filter "Sin receta" counts only the first (proposed).
  5. The colour of the cost is `chart_colors.dish_cost`. The ten palette colours are the tokens `--palette-*`.
- Links: #2064, `design/rediseno/d3.html#costos`, `apps/app/src/modules/erp/costing/`. Supersedes "Dish costing screen: order, marks and wording" (2026-12-14).

### 2026-12-30 · Types of expense and colours in Ajustes (TM-2057)

- Status: active
- Decided by: Arturo (issue #2057); the readings under "What it means" marked (proposed) are the TM-2057 branch's.
- Why: what one business calls rent another calls "local"; each restaurant names its expenses and gives them a colour without asking for help.
- What it means:
  1. A colour is one of the palette's ten, by name; there is no free picker. A new type starts on the colour used least, the same rule as the API's (proposed).
  2. A type is deactivated, never deleted: its expenses keep its name and colour. "Sin categoría" keeps its name and stays active; its colour and kind can change.
  3. Capitals and accents do not make another name: "renta" is refused when there is "Renta". Only the app says so; the API compares the exact text (proposed).
  4. It is beside the settings form, not inside it, and each panel saves by itself (proposed).
- Links: #2057, `apps/app/src/manager/ExpenseColors.tsx`, `apps/app/src/modules/erp/finance/expenses/CategoryPanel.tsx`.

### 2026-12-29 · What is quick opens in a panel over the page (#2053)

- Status: active
- Decided by: Arturo (#2053, "Decisiones que aplican")
- Why: every redesigned screen uses the same panel, tabs and bars; made once, no screen invents its own.
- What it means: a short task opens in `SlidePanel` over the same page and saving leaves the page where it was; sections and choices use `SlideTabs`; bars use `GrowBar`. CSS and the browser's own animations, no animation library; everything is immediate with `prefers-reduced-motion`. `DESIGN.md` has the times. A panel moves while it comes in, so a tap in its first 0.34 s can be lost: that is why the windows of Finanzas only faded (#1520) and the POS sheets stay still (#1332). The sheets not redone yet keep that.
- Links: #2053, #1520, #1332, `DESIGN.md` (Components, Motion), `apps/app/src/ui`.

### 2026-12-30 · Costos fijos, Nómina and El mes in the format of Gastos (TM-2061)

- Status: active
- Decided by: Arturo (issue #2061, "Decisiones que aplican"); the points marked (proposed) are the TM-2061 branch's.
- Why: the three pages were cards and notes of different kinds; the owner wants the total, what it is made of, and the list.
- What it means:
  - Costos fijos: what the costs running today add up to a month, by category; each with its start, what it charges a day and a month. (proposed) One that has not started, or is not monthly, is listed under "Fuera del total".
  - Nómina: one month at a time, a colour per period. A period counts whole in the month it ends in. The week with nothing recorded is first, and "Capturar" opens the form with its dates.
  - El mes: payroll, fixed costs and expenses in one list that adds up to the bar. The fixed costs are the income statement's figure for the days so far, less the expenses recorded in the same category: the API gives no figure per cost, so (proposed) two costs of one category are one row with both names.
  - (proposed) El mes and Resumen can show a different payroll for one month: El mes counts whole weeks, the statement spreads each period over its open days.
  - (proposed) "Para revisar", "No te falta nada" and "Agregar costo fijo" leave El mes; the branch filter stays only there, because the other two never had one.
- Links: #2061, #2060, `design/rediseno/d3.html`, `apps/app/src/modules/erp/finance/expenses/`.

### 2026-12-30 · Gastos: a total split by category, and filters (TM-2060)

- Status: active
- Decided by: Arturo (issue #2060, "Decisiones que aplican"); the points marked (proposed) are the TM-2060 branch's.
- Why: three figures in a row read as a sum; one bar that is the total shows what it is made of.
- What it means:
  1. Dates and payment method change the total and the bar; the category filters the list and its total, and the bar stays whole with the rest faded. A category's colour is its own `color`.
  2. Under 1 % reads "<1%". The other percents are whole and add up to 100, or to at most 99 beside a "<1%", so none is said to be all of it (proposed).
  3. The API has no sum of expenses by category without the fixed costs, so the screen reads every page (200 each) of the dates before it shows a figure (proposed; a sum by category in the API would be a contract change).
  4. The parts keep the order of the categories, not of the amounts, so a part never jumps when a filter changes (proposed).
  5. Whoever holds `finance.write` opens an expense from the list to change it, with the rules `PATCH /v1/finance/expenses/{id}` already had: one from the drawer changes only its category and note (proposed).
- Links: #2060, #2056, `design/rediseno/d3.html#gastos`, `apps/app/src/ui/CategoryBar.tsx`, `apps/app/src/modules/erp/finance/expenses/`.

### 2026-12-30 · Finanzas: comparing two periods (TM-2059)

- Status: active; point 5 superseded by [Finanzas does not compare with days before the first data (TM-2233)](#2026-12-30--finanzas-does-not-compare-with-days-before-the-first-data-tm-2233)
- Decided by: Arturo (issue #2059); the points marked (proposed) are the TM-2059 branch's.
- Why: a comparison is useful when somebody asks for it, and only if both sides are alike.
- What it means:
  1. "Comparar" is off on opening. Pressed, it unfolds the other period; "Quitar" folds it and the page is as before.
  2. Both periods are a shortcut or two dates. A period that starts on the 1st and lasts more than a week goes against the same dates; any other, against the same weekdays. One still running goes against the same days gone by.
  3. Periods of different length compare by total when both are as many whole months (November against October); otherwise per day, and the page says so. The division is rounded once, at the end.
  4. Each figure says "Antes" and the difference in pesos. Only the profit has colour. The sales before are a dashed line.
  5. With nothing recorded in the other period it says "Sin datos" and gives no difference. The API answers zeros both for "no history" and for "closed", so the two read the same (proposed; a date of the first data in the API would tell them apart).
  6. With costs missing on one side (sales imported from Soft Restaurant) only the sales are compared (proposed).
  7. The other period sits in a second line under the first: one line does not hold both with the location and "Nuevo gasto" on a tablet (proposed).
- Links: #2059, #2058, #2062, `apps/app/src/ui/DateRow.tsx`, `apps/app/src/modules/erp/finance/periods.ts`.

### 2026-12-30 · Finanzas: Resumen is a board (TM-2058)

- Status: active
- Decided by: Arturo (issue #2058, "Decisiones que aplican"); the points marked (proposed) are the TM-2058 branch's.
- Why: the first look has to say what was left, sold and spent, with no advice and no comparison nobody asked for.
- What it means:
  1. Every figure of the board, its panels and the full account comes from one read of the income statement. The costs are its sales minus its profit. The dashboard only adds the tickets and the dishes, and its failure does not take the figures away. The blocks round to pesos; the ring and the panels, read as a sum, say the centavos.
  2. `?vista=desglose` opens Resumen with the full account.
  3. Nothing is compared until it is asked for in "Comparar con". How it is compared: the entry of TM-2059.
  4. The chart goes by day up to 14 days, by week while it touches at most 14 calendar weeks (Monday to Sunday, as the API cuts them; 98 days can touch 15) and by month beyond, so there are never more than 14 points and each can be tapped on a phone (proposed). A week and a part of a month are named by their dates ("28–30 dic"), so a short one is not read as a fall; today is "Hoy".
  5. The percents of the costs follow the rule of TM-2060 ("<1%", whole, adding up to 100). When one cost is below zero (the counts found more than they lacked) none says a percent and the ring is plain (proposed).
  6. Terminales stays as a sixth tab, because #2058 does not name a place for it (proposed).
- Links: #2058, #2056, #2059, `design/rediseno/d3.html#finanzas`, `apps/app/src/modules/erp/finance/`.

### 2026-12-29 · The POS takes the redesign too (#2052, proposed)

- Status: proposed
- Decided by: Arturo (#2052, which asks for the new look on Mesas; on 2026-12-29 he decided to merge it without waiting for ERMO); ERMO has not confirmed it
- Why: the POS and the ERP share one set of tokens, so a different look on the POS would need its own values.
- What it means: the POS changes colours, buttons and fields with the rest of the app; the layout and tap rules of `docs/tamal/08-pos-design.md` stay. If confirmed, it supersedes "The POS uses the same Forest Glaze look as the rest of the app" (2026-12-19).
- Links: #2052, the open question of the same date above, `docs/tamal/08-pos-design.md`.

### 2026-12-29 · The redesign replaces Forest Glaze in the ERP and the brand (#2052)

- Status: active
- Decided by: Arturo (#2052, "Decisiones que aplican")
- Why: the green frame weighed more than the content, and gradients, glass, module colours and a second typeface competed with the figures.
- What it means: a flat dark green rail (#064E3B), white sheets with no shadow on #F3F6F3, one maize accent (#FFD24A), buttons with an edge that sink when pressed, and a field that marks its own border while you type. A chosen option is #064E3B; the primary green is for actions. Sales are blue and profit is green, except in the daily chart on the dark green card of Finanzas, which waits for that screen's own ticket. Figures use Plus Jakarta Sans with digits of one width; Geist Mono leaves the app. The logo is the tamal in three quarters with a coral bow, also as favicon and install icons. The mockup in `design/rediseno` is the reference; `DESIGN.md` has the rules.
- Links: #2052, `DESIGN.md`, `design/rediseno/d3.html`, `apps/app/src/styles/tokens.css`.

### 2026-12-19 · After a split, the bar shows every part and Cobrar charges one part (#1164, proposed)

- Status: proposed
- Decided by: nobody yet; the blind test found two bugs and this is the recommended default, with no departure from design section 6
- Why: with the table split, the "Cuentas" bar hid "Parte 2" in a 64 px column, and the big green Cobrar still said the whole table ($185.00 while Parte 1 was $92.50), so the cashier did not know what it would charge.
- What it means: on a tablet the parts sit side by side between "Cuentas" and "Cambiar división", each as two lines (name, then amount and state) with its Imprimir; more parts than fit scroll sideways, the next one peeking out. At 1100 px or less the word "Cuentas" is kept for screen readers only, so two parts fit a 1024 px tablet. The order screen's Cobrar charges the first part that still owes (the one the pay sheet opens on): it says that part's amount with a small "Parte 1 de 2" under it (new text: none beyond the existing part names; the phone's narrow button leaves the name out), and moves to the next part once one is paid. A table that is not split keeps "Cobrar $total". Amounts are each check's own due; nothing is divided or added on the screen. Tap count is unchanged (#1165 asks for fewer split taps; not part of this change).
- Links: issue #1164, `apps/app/src/modules/pos/order/payTarget.ts`, `ChecksStrip.tsx`, `Ticket.tsx`, `apps/app/e2e/split-bar.spec.ts`.

### 2026-12-19 · The waiter's phone order screen: menu on top, a bar at the bottom (#1144, proposed)

- Status: proposed
- Decided by: nobody yet; `docs/tamal/08-pos-design.md` section 7 (approved by ERMO 2026-12-15) gives the layout, and these are the choices the design leaves open, recommended defaults
- Why: on a 390 x 844 phone the order screen was the tablet page stacked: Enviar sat under the whole menu, the lines showed about one row, and the "enviado" notice covered Mesas.
- What it means: on the phone the order is the menu with the ticket under it, as tall as its lines, and its foot (total, Enviar, Cuenta) is a bar at the bottom of the screen, in view without scrolling; the lines scroll on their own and Anular is in view. The head is one row (back arrow, table, Mover o unir, Cancelar cuenta as icons; the connection chips are hidden while an order is open, they stay on Mesas). The "enviado" notice sits over the tab bar, never on Mesas. The bar is in view for an open order on 390 x 844 and 390 x 667; a reopened band or payments strip above the menu (or a cashier's Cobrar on a short phone) makes the panel scroll instead of cutting it. This slice does not yet do the design's "bar opens the order as a sheet"; a tall order scrolls its lines inside the ticket.
- Links: issue #1144, `apps/app/src/modules/pos/orderPhone.css`, `apps/app/e2e/phone-layout.spec.ts`.

### 2026-12-19 · Guests are optional: a free table opens straight on the menu (#1134)

- Status: active
- Decided by: ERMO decided 2026-12-19, in the supervisor chat (a question with the answer "Skip it, optional"), recorded by his agent. It replaces the issue's proposal of the chips shown every time.
- Why: like Toast, opening a table is one tap onto the menu; the waiter says how many people only if she wants to, never as a step. The earlier text field needed the keyboard and a sheet.
- What it means: a free table has no sheet (the old "Abrir pedido" sheet is gone). On the order screen a row "¿Cuántas personas?" with chips 1 2 3 4 5 6 and "+" (one more, from 7, up to 99) sits under the bar until the first send; a tap sets the count, a tap on the chosen chip clears it, ignoring it is fine. After the first send the count is folded into the title ("Mesa 7 · 4 pers."). Before the order exists the tap is held and goes in with the first dish; after, it is saved on the order with its own `guests` clock and no event. No contract or database change: `guests` was already optional (`Order.guests: Count | None`, `pos_order.guests`, `pos_sales.guests`), and the reports already return no guests figure for a day where any ticket lacks a count (never a partial sum shown as complete). New Spanish text: "¿Cuántas personas?", "Más personas" (read aloud), "1 persona" ... "6 personas" (read aloud), "Las personas son un número del 1 al 99."
- Links: #1134, `docs/tamal/08-pos-design.md` sections 5.1 and 11 (answer 6), `apps/app/src/modules/pos/order/GuestChips.tsx`.

### 2026-12-19 · The POS uses the same Forest Glaze look as the rest of the app

- Status: active
- Decided by: ERMO (in chat, recorded by his agent). He first picked cobalt on the look picker, then changed to Forest Glaze the same day.
- Why: one look across the whole app; the POS and the ERP share `DESIGN.md` and `apps/app/src/styles/tokens.css`.
- What it means: the POS follows Forest Glaze (#1108 `DESIGN.md`, #1119 the look in the app). `docs/tamal/08-pos-design.md` keeps the layout and tap rules; colors, fonts, radii and buttons come from `DESIGN.md` and `tokens.css`. The mockups in `docs/tamal/pos-design/` show the earlier cobalt colors and are for layout only.
- Links: #1124, PR #1108, PR #1119, `docs/tamal/08-pos-design.md`.

### 2026-12-17 · The pre-check's QR is a one-time pay link per check (#905)

- Status: active for the choice itself (decided by ERMO); the details below marked proposed are the lane's defaults
- Decided by: ERMO, 2026-12-17, in chat (his answer "One-time link (Recommended)" to the question in #905); not yet confirmed by Arturo
- Why: the table's token is shown once to the back office and the server keeps only its hash, so a tablet cannot print it; storing it on tablets would put a table secret on every device.
- What it means: when a tablet prints the pre-check of a check, it asks the server for a link made for that check (`POST /v1/pos/orders/{order_id}/checks/{check_id}/pay-link`, contract v0.55.0); the QR holds `https://tamal.app/p#<token>`. No table secret is stored on a tablet. The amount is the server's net due, never the tablet's. One live link per check (a newer pre-check ends the earlier link); it is spent by the first checkout started with it (a checkout that ends unpaid gives it back: "one-time" is one payment, not one try; proposed) and expires after 3 hours (proposed). Offline, or on any refusal, the pre-check prints as today with no QR; when pay at the table is on at the location, it adds one short line (proposed). The real guest page and provider flow stay with #871, #878, #881, #882.
- Copy (proposed): DECISION: under the QR "Escanea para pagar" and "tamal.app"; when the QR cannot be made: "Sin QR por ahora: pide a tu mesero que te cobre."
- Links: issue #905, `docs/tamal/09-pay-at-table.md` section 1, `docs/tamal/03-api-contract.md` section 9, `packages/api-contracts/src/tamal_contracts/qr_pay.py` (`CheckPayLink`), `apps/mock-api/src/tamal_mock_api/routes_qr_office.py`.

### 2026-12-14 · Pay-at-table QR: recommended defaults for the twelve questions

- Status: proposed (recommended defaults; no founder has answered)
- Recorded by: ERMO's agent, planning lane for TM-868.
- Why: the roadmap left twelve questions open; the work cannot be split into stories without a default for each. Provider facts come from public sources only (research of 2026-12-14); no sign-up was done.
- What it means (details and reasons in `docs/tamal/09-pay-at-table.md`):
  1. Provider: Stripe Connect, Standard accounts, direct charges, hosted Checkout (3.6 % + MX$3.00 + IVA per payment, paid by the restaurant). Fallback: Mercado Pago split payments. Waits on Stripe sales confirming that a Mexico platform can onboard Mexican restaurants this way.
  2. Google Pay: yes, at launch.
  3. Card without a wallet: yes, at launch.
  4. Tips on the guest's screen: yes, the restaurant's presets, "otra cantidad" capped at the check's total, and "sin propina".
  5. Split and partial: the guest pays one whole check; a split made by the waiter gives several checks, paid in parallel. Custom partial amounts after launch.
  6. The waiter sees "Pagando por QR…", then "Pagado por QR · amount + tip"; the waiter closes the table, the server never does.
  7. CFDI: the page says to ask the waiter; self-service later with the M2 CFDI epic.
  8. Refunds: full refunds only, started by a manager in Tamal; dashboard refunds are recorded and flagged.
  9. One QR per table; the token finds the open order on that table now and follows a move or a merge within the location.
  10. No commission: only the provider's fee.
  11. Arturo adds a guest-page pattern to `DESIGN.md`.
  12. `PRODUCT.md` lists the guest as a user and pay-at-table in the MVP (this PR).
- Also proposed in the plan: authorize-then-capture with one active checkout per check, a freshness gate before a checkout starts, server-made payment facts merged like a push (`architecture.md`, "Pay at the table: hosted checkout, provider adapter, server-made payment facts").
- Links: TM-868, `docs/tamal/09-pay-at-table.md`, `docs/tamal/03-api-contract.md` section 9.

### 2026-12-14 · Pay-at-table QR moves into launch scope (M2)

- Status: active
- Decided by: ERMO (in chat, recorded by his agent), 2026-12-14, after meeting Arturo.
- Why: ERMO's decision after the founders' meeting of 2026-12-14; no further reason was recorded with it.
- What it means: pay-at-table is an epic of M2 · MVP pilot-ready (TM-868), no longer a v1.1 candidate. It is turned on per location, so the pilot can start without it if the provider or legal steps are late. The guest page stays the only guest-facing screen. Supersedes "Pay-at-table QR is a v1.1 candidate, an exception to 'no customer-facing screens'" (2026-12-03) on timing; the exception itself stands.
- Links: TM-868, `docs/tamal/00-roadmap.md` ("Pay-at-table QR"), `docs/tamal/09-pay-at-table.md`.

### 2026-12-14 · Dish costing screen: order, marks and wording (TM-191, proposed)

- Status: superseded by [Costos shows cost and profit per dish, with no target](#2026-12-29--costos-shows-cost-and-profit-per-dish-with-no-target-tm-2064)
- Recorded by: TM-191 (ERMO's agent); recommended default, not yet seen by either founder.
- Why: the issue asks for a list "ordered by margin", a highlight above the target food cost %, estimated and missing costs marked clearly, and a spreadsheet-like view.
- What it means: Costos > "Costo por platillo" lists every dish from `GET /v1/costing/dishes`, the ones that leave the most first and the ones with no cost last; sorting, search, category and "only above the target" are done on the screen over what the API returned, and the screen computes no cost. A dish above its target gets a chip with words, never colour alone. "Lista" (tappable rows, phone first) and "Tabla" (every column, scrolls sideways) are two views of the same rows. A dish opens to the API's detail (`GET /v1/costing/dishes/{id}`), its ingredients with their share, and the price history (`GET /v1/ingredients/{id}/price-history`) of the three that weigh most. The section "Precios de insumos" is still a placeholder.
- Copy: “Costo por platillo”, “Deja más”, “Deja menos”, “Solo los que pasan del objetivo”, “Arriba del objetivo (30 %)”, “Sin costo” (no recipe or an unpriced ingredient), “Estimado” (an old or guessed price), “Lista” / “Tabla”, “Para llegar al objetivo, véndelo en $115.00.”, “De dónde sale el costo”, “Historial de precios de los insumos más caros”.
- Links: #191, #187, `apps/app/src/modules/erp/costing/`, `apps/app/src/modules/costingStrings.ts`.

### 2026-12-14 · Menu editor: a dish archived while its form is open closes that form (#806, proposed)

- Status: proposed
- Recorded by: TM-806 (ERMO's agent); recommended default, not yet seen by either founder.
- Why: an archive answer can arrive late, after the same dish was opened again; the form then stayed open and "Guardar cambios" would have edited a dish that left the list.
- What it means: when a dish is archived, its form closes whichever opening it is, and the notice says it was archived. Text typed in that reopened form is dropped, since the dish is gone. A form of another dish is left as it is.
- Copy: no new text; the notice “X” se archivó. already exists.
- Links: #806, #805, #786, `apps/app/src/modules/admin/MenuEditor.tsx`.

### 2026-12-14 · Menu editor: a late modifier-group answer touches only its own form (#813, proposed)

- Status: proposed
- Recorded by: TM-813 (ERMO's agent); recommended default, not yet seen by either founder. Same rule as the dishes (#785, #806).
- Why: a group's save, create or archive answer can arrive after another form was opened; it used to close whatever form was open and drop what was typed there.
- What it means: an answer closes only the form that asked, even when the same group (or a second "new group") was opened again meanwhile. An archived group's form closes whichever opening it is. A form of another group stays as it is.
- Copy: no new text; the notices already exist.
- Links: #813, #806, #785, `apps/app/src/modules/admin/ModifierEditor.tsx`.

### 2026-12-14 · Menu editor: "Guardar cambios" after the copy's location is picked (TM-799, proposed)

- Status: proposed
- Recorded by: TM-799 (ERMO's agent); recommended default, not yet seen by either founder. Refines the TM-772 copy below.
- Why: after a location was picked, "Guardar cambios" with nothing changed still said to pick the location.
- Copy (proposed): "Ya elegiste la sucursal. Presiona “Duplicar” para hacer la copia."
- Links: #799, `apps/app/src/strings.ts`.

### 2026-12-14 · Menu editor: texts after a refused copy and for who can make a category (TM-772, proposed)

- Status: proposed
- Recorded by: TM-772 (ERMO's agent); recommended default, not yet seen by either founder. Refines the TM-765 copy below.
- Why: after a refused "Duplicar" the picker appeared, a manager picked a location and pressed "Guardar cambios", and got "No cambiaste nada." and no copy; and admins, not only owners, can make a category.
- Copy (proposed): after a refused copy, "Tu cuenta no puede crear platillos para todas las sucursales. Elige en cuál va la copia y presiona “Duplicar” otra vez."; "Guardar cambios" with nothing changed then says "Para hacer la copia, elige la sucursal y presiona “Duplicar” otra vez."; the category refusal ends "Pídele a un dueño o administrador que la cree."
- Links: #772, `apps/app/src/modules/admin/ItemForm.tsx`.

### 2026-12-14 · Menu editor: a dish's price per location (TM-820, proposed)

- Status: proposed
- Recorded by: TM-820 (ERMO's agent); recommended default, not yet seen by either founder.
- Why: the contract already prices a dish per location (`MenuItemUpdate.location_id`, `GET /v1/menu/items/{id}?location_id=`), but the form wrote one price for all of them. No contract change.
- What it means: with more than one location, an existing dish's form shows "Precio para", defaulting to "Todas las sucursales" (the price is written with no location, as before). Picking a location reads the dish as that place sells it, replaces the price shown with that place's, renames the field "Precio con IVA en <sucursal>" and saves the price with `location_id`. A place with no price of its own shows the price it sells at today (the all-locations one); saving a different number gives it its own. Switching place discards an unsaved price typed for the previous one. If the read fails the form returns to "Todas las sucursales". Under "Todas las sucursales" the price shown is one place's (the API answers an unscoped read with one of them), so a price typed there is always written to every location, even if it equals the one shown. A new dish's price stays for every location (set per place afterwards). With one location nothing changes. Name, category and groups are the dish's, never per location.
- Copy (proposed): "Precio para", "Todas las sucursales", "El precio nuevo vale en todas las sucursales.", "Solo cambia el precio en <sucursal>. Las demás sucursales no cambian.", "Precio con IVA en <sucursal>", "“<platillo>” se guardó: $45.00 en Polanco."
- Links: #820, #158, `apps/app/src/modules/admin/ItemForm.tsx`, `apps/app/e2e/menu-location-price.spec.ts` (the mock has one location and one price per dish, so the test answers the per-location calls itself).

### 2026-12-14 · Menu editor: a manager limited to several locations picks the dish's location (TM-765, proposed)

- Status: proposed
- Recorded by: TM-765 (ERMO's agent); recommended default, not yet seen by either founder.
- Why: `POST /v1/menu/items` takes one optional `location_id`, not a list, so there is no single request that makes a dish for "my three locations". Looping one request per location would make several dishes with one name (and half of them after a failure). A manager limited to several locations is still refused a dish for every location (TM-743). No contract change.
- What it means: after that refusal (403, account limited, several locations in sight) the form shows a required "Sucursal del platillo" list and sends nothing until one is picked; the dish is then made for that location, with its own idempotency key. A copy ("Duplicar") works the same. With one location in sight the form still retries for it by itself (TM-743). A new category is every location's and the contract has no location on it, so a limited account's refusal (403) says who can make it instead of "No tienes permiso". One dish for each of several locations means doing it once per location.
- Copy (proposed): "Tu cuenta no puede crear platillos para todas las sucursales. Elige en cuál se venderá." (the list: "Sucursal del platillo", "Elige una sucursal") and "Una categoría nueva es de todo el restaurante y tu cuenta solo ve algunas sucursales. Pídele a un dueño que la cree."
- Links: #765, #743, `apps/app/src/modules/admin/ItemForm.tsx`.

### 2026-12-14 · Menu editor: a manager limited to one location makes dishes for that location (TM-743, proposed)

- Status: proposed
- Recorded by: TM-743 (ERMO's agent); recommended default, not yet seen by either founder.
- Why: a manager limited to one of several locations got a 403 on every new dish or copy, because a dish with no location is sold at every location and needs a scope over all of them (a manager whose locations cover every location of the restaurant is accepted). The server already accepts a create with a `location_id` (the location's own dish). No contract change.
- What it means: a new dish or copy is first sent as before (for every location). Only when the server answers 403, the account is limited (`Me.all_locations` false) and it sees exactly one location, the same dish is sent again with that `location_id`, and the notice says it is only there. The server decides, so a one-location restaurant's manager keeps making dishes for every location, and an account that sees every location never sends a `location_id`. A manager limited to several, but not all, locations still gets the server's refusal (TODO #765 in `MenuEditor.tsx`). Kept as it is: choosing "Como el restaurante" sends a null only when the person picks it (an unchanged dish sends nothing); the item shows its effective rate, so the form cannot tell a dish already on the default, and the server treats the null as the same. Tax and station per location stays under TODO #158 (a larger feature). Costs and recipes are Arturo's and untouched.
- Copy (proposed): "“<platillo>” quedó en el menú, solo en <sucursal>." and "Se creó “<platillo>”, solo en <sucursal>. Cámbiale lo que haga falta."
- Links: #743, #742, #158, `apps/app/src/modules/admin/`.

### 2026-12-14 · Menu editor: a dish's tax rate and station

- Status: proposed
- Recorded by: TM-158, third slice (ERMO's agent); recommended default, not yet seen by either founder.
- Why: a dish's IVA and the station its ticket prints at are the two settings a kitchen cannot start without; both already exist in the contract, so only the form was missing. No contract change.
- What it means: the dish form has an "IVA" choice: "Como el restaurante" (the tenant default; saving it sends a null, which puts the rate back to the default), "IVA 16 %", "IVA 8 %", "Sin IVA (0 %)", and a dish's own rate when it has another one (so saving never changes it). Rates travel as decimal strings ("0.16"), never numbers; the price already includes IVA and nothing is computed on the screen. A dish with an unchanged rate sends nothing. The "Estación" choice lists the active stations ("Ninguna: no se imprime" clears it). Tax and station are per location on the server, so both fields show only when the person sees exactly one location, and what they save is written for that location (`location_id` on an edit; a new dish never carries one, so it is sold at every location, now and later). With several locations the form leaves both alone (TODO #158, tax and station per location). Costs and recipes are Arturo's ERP and stay out. The mock now clears a null tax rate to the default, as the real API does.
- Copy (all proposed): "IVA", "Como el restaurante", "IVA 16 %", "IVA 8 %", "Sin IVA (0 %)", "El precio de arriba ya lleva el IVA incluido.", "Estación", "Ninguna: no se imprime", "Estación archivada", "Dónde se imprime el ticket de este platillo."
- Links: #158, `apps/app/src/modules/admin/`.

### 2026-12-14 · Stock screen: by storage area, "Bajo mínimo" includes negative, movements for those who see costs (#185, proposed)

- Status: proposed
- Recorded by: ERMO's build lane for #185 (recommended defaults; nobody has answered yet)
- Why: #185 asks for stock by storage area with on hand, minimum and value, a "bajo mínimo" filter, a mark on negative stock and the movements behind a number. The API gives `status` as `below_min` or `negative` (two values), and movements need `costing.read` while stock needs only `inventory.read`.
- What it means:
  - The screen is the manager's side only (it needs the signed-in account); a PIN tablet still shows the placeholder (the tablet has no account to call `/v1/inventory/*`).
  - Quantities are shown exactly from the API's decimal strings: grams from 1,000 become "kg", millilitres "l", at most 2 decimals ("Hay 11.75 kg").
  - Filter "Bajo mínimo (n)" keeps `below_min` and `negative`, since a negative row also needs reordering. "Todo (n)" shows every row.
  - Negative stock gets the chip "En negativo" and the text "Salió más de lo que se registró. Casi siempre es una compra que no se capturó, una receta con más cantidad de la real o un conteo pendiente."
  - Tapping an ingredient opens its movements, newest first (kinds in Spanish: "Saldo inicial", "Compra", "Venta", "Merma", "Ajuste por conteo"...), with "Todos suman <the exact sum of the movements>."
  - Without `costing.read` the movements are not shown and the row says "Los movimientos los ve quien tiene acceso a los costos. Pídele al dueño que los revise contigo." Proposed API change in #851.
  - Rows with no storage area (or an archived one) show under "Sin almacén activo".
- Links: #185, #851

### 2026-12-14 · Takeout and quick sale start from the floor (#164, proposed)

- Status: proposed, the recommended default. Neither ERMO nor Arturo has answered it; ERMO's lane brief of 2026-12-11 asked for product choices as proposed.
- Recorded by: the TM-164 takeout PR, author campolloram (Guillermo's agent). Arturo has not reviewed it.
- Why: #164 asks for a takeout button and a quick-sale button on the floor. The channels `takeout` and `counter` already exist in the contract.
- DECISION (proposed): (1) two buttons sit above the areas: "Para llevar" (channel `takeout`) and "Venta rápida" (channel `counter`, no table: bakery, bar). (2) Like a table, the order is created with its first dish; leaving the screen before that saves nothing. (3) Both appear under "Sin mesa" on the floor and are paid like any order. (4) Number of guests is not asked yet. (5) New Spanish text, quoted: "Pedido sin mesa" (group name for screen readers), "Para llevar", "Venta rápida".
- What it means: no migration, no contract change, nothing new to push. The order title is "Para llevar" or "Venta rápida".
- Links: issue #164.

### 2026-12-13 · The POS floor screen: tables by area and the order card (#164, proposed)

- Status: proposed, the recommended default. Neither ERMO nor Arturo has answered it; ERMO's lane brief of 2026-12-11 asked for product choices as proposed.
- Recorded by: the TM-164 PR, author campolloram (Guillermo's agent). Arturo has not reviewed it.
- Why: #164 is the POS home screen. This first slice shows what exists (areas, tables, their state, the open order of each table) from the tablet's own database and stops before creating or sending orders (#165, #166).
- DECISION (proposed): (1) a table shows the furthest state of its open orders: "Libre", "Abierta", "Cuenta pedida" (a pre-check printed and nothing added since), "Pago parcial" (any payment on it). (2) Orders with no table (takeout, quick sale, or a table archived since) are listed under "Sin mesa". (3) Tapping a table opens its order card (lines, total, paid, due); a table with several orders asks which first; a free table only says it is free. (4) Archived areas and tables are not shown. (5) New Spanish text, quoted: "Libre", "Abierta", "Cuenta pedida", "Pago parcial", "Todas", "Sin mesa", "N de M mesas ocupadas", "por cobrar", "N de M libres", "Esta área todavía no tiene mesas.", "No hay pedidos para llevar ni ventas rápidas abiertas.", "Todavía no hay mesas", "Un gerente puede crear las áreas y las mesas en Administración.", "No se pudieron abrir las mesas de esta tablet", "Deja abierta solo una pestaña de Tamal y recarga la página.", "Esta tablet aún no tiene las mesas", "Conéctala a internet una vez para descargar las mesas y los pedidos.", "Mesa libre.", "Abrir un pedido desde aquí llega pronto.", "Esta mesa tiene más de un pedido abierto. Elige uno.", "Volver a la mesa", "Lo que pidieron", "Todavía no tiene platillos.", "Atiende <nombre>", "Total", "Pagado", "Por cobrar", "N sin enviar", "N pers.".
- What it means: no migration, no contract change. "Mine" filter, opening a table, takeout and quick-sale buttons are #165 and #166.
- Links: issue #164, replaces the approved but unmergeable PR #260.

### 2026-12-03 · Pay-at-table QR is a v1.1 candidate, an exception to "no customer-facing screens"

- Status: superseded by [2026-12-14 · Pay-at-table QR moves into launch scope (M2)](#2026-12-14--pay-at-table-qr-moves-into-launch-scope-m2) (timing only; the exception stands)
- Decided by: ERMO (the roadmap states it: "decided by ERMO, 2026-12-03"). PR #280 was authored and merged by campolloram; reviewed by p0sin (approved).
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

### 2026-12-13 · Menu editor: modifier groups, groups on a dish and "Agotado"

- Status: proposed
- Recorded by: TM-158, second slice (ERMO's agent); recommended default, not yet seen by either founder.
- Why: a dish with choices (tortilla, extras, size) cannot be sold without its modifier groups, and a kitchen that runs out of something must stop selling it at once.
- What it means: Menú has two tabs, "Platillos" and "Modificadores". A group has a name, a minimum and maximum to pick (minimum 1 or more makes it required) and options, each with an extra price in pesos (empty is free, a minus sign takes off; sent as integer centavos). Options can be moved, added and removed (a removed option is deactivated by the API, never deleted). A group is archived after a question (the API refuses while an active dish still uses it, and says so). A dish ticks the groups it asks; they are asked in the order ticked. "Marcar como agotado" / "Volver a vender" sets `is_available` at one location (a picker shows only with more than one location). The mock now remembers groups (list, read, update, archive, version conflict, and the devices' snapshot and pull).
- Copy (all proposed): "Platillos", "Modificadores", "Nuevo grupo", "Crear grupo", "Nombre del grupo", "Mínimo por elegir", "Máximo por elegir", "Obligatorio", "Opcional", "Agregar opción", "Precio extra de la opción N", "Agrega al menos una opción con nombre.", "¿Archivar “X”?", "Si algún platillo activo todavía lo usa, no se podrá archivar: quítaselo primero. Lo ya vendido no cambia.", "El grupo “X” quedó creado.", "Modificadores que se preguntan", "Se preguntan en el orden en que los marques.", "Agotado", "Marcar como agotado", "Volver a vender", "Agotado hoy: no se puede vender.", "A la venta.", "“X” quedó agotado.", "“X” se vende otra vez."
- Links: #158, `apps/app/src/modules/admin/`.

### 2026-12-13 · Menu editor: first slice is dishes, with a name, a category and a price

- Status: proposed
- Recorded by: TM-158 (ERMO's agent); recommended default, not yet seen by either founder.
- Why: the interviews said slow product setup delayed launches; a dish must be creatable in under 30 seconds.
- What it means: Menú > "Platillos y modificadores" lists dishes (search, category filter), creates one asking only name, category and price (with IVA, typed in pesos, sent as integer centavos), edits those three, duplicates ("Duplicar", the copy is named "<name> (copia)" and keeps category, price, tax, station, groups and weight rules but not the SKU) and archives after a question. A new category can be made inside the form. Not in this slice: modifier groups, per-location prices, "agotado", the bulk price table (#134), station and tax fields.
- Copy (all proposed): "Nuevo platillo", "Crear platillo", "Guardar cambios", "Duplicar", "Archivar", "¿Archivar “X”?", "Ya no se podrá vender, pero sigue en los reportes de lo que ya se vendió.", "“X” quedó en el menú.", "Precio con IVA", "Elige una categoría", "Escribe un precio en pesos, con hasta dos decimales."
- Links: #158, `apps/app/src/modules/admin/`.

### 2026-11-30 · Not doing

- Status: active
- Decided by: both
- Why: scope for the MVP.
- What it means: delivery app integrations, self-service kiosk, customer-facing display (except the pay-at-table page), loyalty, marketing, payroll calculation, formal accounting, automatic orders sent to suppliers.
- Links: `docs/tamal/00-roadmap.md` ("Not doing").

### 2026-12-14 · Guests when opening a table are optional, 1 to 99

- Status: proposed (recommended default)
- Decided by: proposed by the lane; not yet confirmed by a founder
- Why: the issue asks for the number of guests "(optional)"; it must not slow a waiter down, and the order's `guests` field takes a whole number.
- What it means: tapping a free table shows "Personas (opcional)" above "Abrir pedido". Blank means not said; a whole number from 1 to 99 is kept on the order; anything else disables "Abrir pedido" and says why. Takeout and quick sale do not ask. The guests are saved with the order when its first dish is added, with no network needed.
- Copy (proposed): "Personas (opcional)", "Escribe un número de personas del 1 al 99, o déjalo vacío."
- Links: #164, `apps/app/src/modules/pos/floor/FloorSheet.tsx`.

### 2026-12-14 · Guests typed on a table another device opened first go onto that order

- Status: proposed (recommended default)
- Decided by: proposed by the lane; not yet confirmed by a founder
- Why: when two tablets open the same free table, the second one's first dish joins the first one's order; the guests the waiter typed should not vanish without a word.
- What it means: if the joined order has no guests, the typed number is set on it (with its own clock, so sync merges it like any guests change). If it already has guests, they are kept and the typed number is dropped. Also: the first dish's seat chooser offers one seat per typed guest before the order exists, and Enter in the guests field opens the order. No new text.
- Links: #819, #164, `apps/app/src/local/orderStore.ts`.

### 2026-12-14 · Menu editor: a dish in an archived category, focus and screen-reader text

- Status: proposed (recommended default)
- Decided by: proposed by the lane; not yet confirmed by a founder
- Why: a dish still in an archived category showed "Elige una categoría" in its form and no category in its row; closing a form or removing an option row dropped the keyboard focus; option-row errors and the order of ticked modifier groups were not read to a screen reader.
- What it means: the form lists an archived category only for the dish still in it, marked "(archivada)", and the row shows its name. When a dish form closes, focus goes to that dish's row, or to "Nuevo platillo" if it is gone. Removing an option row moves focus to the next row (the one before when it was last), or to "Agregar opción". A re-read after a version conflict no longer writes the re-read price to every location by itself.
- Copy (proposed): "<categoría> (archivada)", "Se pregunta en el lugar 2" (read to a screen reader, not shown).
- Links: #820, `apps/app/src/modules/admin/MenuEditor.tsx`, `ItemForm.tsx`, `ModifierGroupForm.tsx`, `GroupPicker.tsx`.

### 2026-12-14 · Table QR codes in "Salón y mesas": shown once, hidden when QR pay is off

- Status: superseded by [2026-12-14 · Table QR tools always shown; a manager reads the QR-on flag](#2026-12-14--table-qr-tools-always-shown-a-manager-reads-the-qr-on-flag) (the QR-off and unreadable-setting rules only)
- Decided by: proposed by the lane; not yet confirmed by a founder
- Why: the server shows a table's token once (contract v0.47.0: only its hash is kept), so a code can be shown or printed only right after it is made. The issue says to hide the tools while pay at the table is off. `GET payment-account` needs `settings.manage`, which managers lack.
- What it means: each table row has "Código QR". Open, a table with no code offers "Generar código"; one made in this session shows its QR (with the table name and `tamal.app` under it, never the token as text); one made earlier says it cannot be shown again. "Generar uno nuevo" asks first and the old code dies at once; "Desactivar código" asks first. "Imprimir códigos" makes a code for every table whose code is not in hand, asking first when that kills a sticker already stuck on a table, then opens a sheet (one sticker per table, browser print). Codes live only in the screen's memory: never stored, logged or put in a URL. QR pay off: only a line saying so, no tools. The setting unreadable (403): tools shown with a warning. Open: #900, #901.
- Copy (proposed): "Código QR", "Generar código", "Generar uno nuevo", "El código anterior dejará de funcionar. ¿Continuar?", "Sí, generar uno nuevo", "Desactivar código", "¿Desactivar el código de Mesa 4?", "El código pegado en la mesa dejará de funcionar y los clientes no podrán pagar con él.", "Imprimir códigos", "Códigos QR para imprimir", "Para imprimir hay que generar un código nuevo en N mesas que ya tenían uno. Los códigos anteriores de esas mesas dejarán de funcionar. ¿Continuar?", "Escanea el código con la cámara de tu celular para ver tu cuenta y pagar. No necesitas descargar nada.", "El pago por QR está encendido en esta sucursal.", "El pago por QR está apagado en esta sucursal, por eso aquí no se muestran códigos.", "Esta mesa tiene un código activo, pegado en la mesa. Por seguridad no se puede volver a mostrar: genera uno nuevo para verlo o imprimirlo."
- Links: #873, #900, #901, `apps/app/src/modules/admin/TableQrPanel.tsx`, `docs/tamal/09-pay-at-table.md` section 12.

### 2026-12-14 · Table QR tools always shown; a manager reads the QR-on flag

- Status: proposed (recommended default)
- Decided by: proposed by the lane; not yet confirmed by a founder (it replaces the QR-off and unreadable-setting rules of [2026-12-14 · Table QR codes in "Salón y mesas": shown once, hidden when QR pay is off](#2026-12-14--table-qr-codes-in-salón-y-mesas-shown-once-hidden-when-qr-pay-is-off))
- Why: turning QR pay on needs a token on every table (`tables_without_token`, `09-pay-at-table.md` section 12), but the tools were hidden while it was off, so nobody could make the first codes (#901). A manager has `catalog.read` but not `settings.manage`, so `GET payment-account` answered 403 and the screen could not tell on from off (#900).
- What it means: "Salón y mesas" always shows the QR tools. While QR pay is off a note says the codes will not work yet, so owners print the stickers first and then turn it on. The screen reads the flag from the new `GET /v1/locations/{id}/qr-pay` (`catalog.read`, contract v0.48.0: only `location_id` and `qr_pay_enabled`, never the account). Writes stay with `settings.manage`. The "unknown" state and its warning are gone.
- Copy (proposed): "El pago por QR está apagado en esta sucursal. Puedes imprimir los códigos ahora; funcionarán cuando se encienda." (a manager cannot turn it on, so the note does not say "tú")
- Links: #900, #901, `apps/app/src/modules/admin/TableQrPanel.tsx`, `packages/api-contracts/src/tamal_contracts/qr_pay.py`.

### 2026-12-15 · Stock screen on a PIN tablet: stock without costs, movements stay with `costing.read`

- Status: proposed (recommended default)
- Decided by: proposed by the lane; not yet confirmed by a founder
- Why: #185 left the stock screen to people signed in with an account. A kitchen cook or a manager on the tablet holds `inventory.read` by PIN and has no reason to sign in elsewhere to see what is low.
- What it means: "Inventario > Existencias" opens on a tablet for a PIN session that holds `inventory.read` (owner, admin, manager, kitchen, support), by the server's answer to `GET /v1/me`, never the tablet's own list. It reads `/v1/inventory/stock` and the storage areas with the PIN session's token, for the tablet's own place only. A PIN session never holds `costing.read`, so it shows no values and no shelf total (the API sends them null), and a tapped row shows the existing note about movements (#851 may change that). Other sections and cost screens stay "en construcción" on a tablet. When the PIN session ends the tablet locks with "Escribe tu PIN de nuevo." (existing copy). Movements by date stay open on #185.
- Copy (proposed): no new text; the screen's existing Spanish is used as is, including "Los movimientos los ve quien tiene acceso a los costos. Pídele al dueño que los revise contigo."
- Links: #185, #851, `apps/app/src/shell/tabletErp.ts`, `apps/app/src/modules/erp/index.tsx`.

### 2026-12-15 · POS design approved with 12 answers

- Status: decided
- Decided by: ERMO (he owns the POS design and approves it alone), 2026-12-15
- Why: `docs/tamal/08-pos-design.md` (#866) had 12 open questions, each with a recommendation; he approved the design with all 12 recommended answers.
- What it means:
  1. "Enviar" returns to Mesas.
  2. Waiters may collect at the table: a location setting, off by default.
  3. Card reference optional for card, still required for transfer.
  4. A default option in required choices: yes, after the MVP.
  5. Courses: not in the MVP.
  6. Guests: optional chips.
  7. Seats: off by default.
  8. Icon side menu on POS devices (76 px, names in small text under the icons): yes.
  9. Undo instead of confirm: yes.
  10. The PIN identifies the manager only once every manager PIN has the same length and no two match; until then the name picker stays.
  11. "Lo más pedido" tab: yes.
  12. "Mi turno": yes, read-only.
- Links: #866, `docs/tamal/08-pos-design.md` section 11.

### 2026-12-15 · Order screen: the ticket's buttons never move; the greeting shrinks on a tablet (#953, proposed)

- Status: proposed (recommended default)
- Decided by: proposed by the lane; not yet confirmed by a founder
- Why: a dish tap and then "Cobrar" missed: the ticket grew as the dish landed and "Cobrar" slid down (184 px measured in Firefox), so nothing opened. The design (`docs/tamal/pos-design/02-pedido.html`) keeps the foot at the bottom of a ticket whose lines scroll.
- What it means: from a tablet up, the order screen fills the window: the menu and the ticket scroll on their own and the ticket's foot (Enviar, Cuenta, Cobrar) stays in one place whatever the number of lines. To give the ticket room, the "Hola, nombre" line and the place line are hidden on the order screen (the heading stays for screen readers; "Con internet" and "Al día" stay). The panel is a little tighter while an order is open; the ticket's foot puts the sums (notes, discount, total, paid) above the buttons, the sums scroll if the room is short, and on a wide ticket Cuenta and Cobrar sit side by side under Enviar. Below 400 px of room the panel scrolls instead. On a phone the ticket is a fixed-height block under the menu; the phone's own order layout (`06-celular.html`) is not built here.
- Copy (proposed): no new text.
- Links: #953, #898, `apps/app/src/modules/pos/order.css`, `order/Ticket.tsx`.

### 2026-12-15 · Order screen: the strips above the menu share rows on a tablet (#960, proposed)

- Status: proposed (recommended default)
- Decided by: proposed by the lane; not yet confirmed by a founder
- Why: on a 1024x768 tablet, a reopened check (reopened band, payments strip, Dividir) pushed the ticket down: "Cobrar" was held still by #956 but its bottom was below the window until the waiter scrolled. The design (`docs/tamal/pos-design/02-pedido.html`) puts Dividir in the header bar; moving it there is a larger change, so this takes the smaller one.
- What it means: from a tablet up, the band, the QR notes, the payments strip and Dividir sit in one wrapping row (`pos-order-strips`) with tighter padding and 48 px buttons (the design's minimum target); the payments scroll inside their strip past one row (a second payment peeks out). The ticket's floor is 440 px. Enviar, Cuenta and Cobrar are fully in view on 1024x768 with a reopened check. Dividir moving to the header bar stays open.
- Copy (proposed): no new text.
- Links: #960, #953, `apps/app/src/modules/pos/order.css`, `order/OrderScreen.tsx`.

### 2026-12-15 · Order screen: the list of split checks scrolls inside its strip on a tablet (#977, proposed)

- Status: proposed (recommended default)
- Decided by: proposed by the lane; not yet confirmed by a founder
- Why: with 3 or more checks of a split table, the list grew and pushed "Cobrar" below the window on a 1024x768 tablet (also before #960).
- What it means: from a tablet up, the checks list is capped at a row and a bit (64 px, like the payments list) and scrolls inside its strip; Enviar, Cuenta and Cobrar stay fully in view and don't move. The phone is unchanged.
- Copy (proposed): no new text.
- Links: #977, #960, `apps/app/src/modules/pos/order.css`.

### 2026-12-15 · Salón y mesas: the QR line and its buttons when the status is old or failed (#996, proposed)

- Status: proposed (recommended default)
- Decided by: proposed by the lane; not yet confirmed by a founder
- Why: the line is sized for its usual error text, so a long server message could wrap and push the list under a tap; and after a failed or slow reload the "Código QR" and "Imprimir códigos" buttons stayed live on a list of codes that may be out of date (printing could replace stickers stuck on tables without warning).
- What it means: when the QR status cannot be read, the line shows the server's message only if it is no longer than the usual text; otherwise the usual text. While the status is asked again, and while it stays failed, "Imprimir códigos", the other tables' "Código QR" buttons and the open table's "Generar código", "Generar uno nuevo" and "Desactivar código" are disabled (grey, same place, never hidden); the open table's own "Código QR" button still closes its panel. They come back when the answer arrives or "Intentar de nuevo" works. No layout change.
- Copy (proposed): no new text. DECISION: the usual text stays "No se pudo cargar el estado de los códigos QR."
- Links: #996, #995, #987, `apps/app/src/modules/admin/TableQrPanel.tsx`, `apps/app/src/modules/admin/tableQr.ts`.

### 2026-12-16 · Enviar a cocina: back to Mesas, send only some, leaving unsent, "¿Salió la comanda?" (#1038, proposed)

- Status: proposed (recommended default); it follows `docs/tamal/08-pos-design.md` section 5.3 as ERMO approved it (2026-12-15)
- Decided by: proposed by the lane; the POS design is approved by ERMO, the exact words below are not yet confirmed
- Why: fewest taps for the waiter. After "Enviar" the waiter is done with that table; a forgotten comanda and an unknown print result were the two ways a ticket went wrong.
- What it means: when every ticket came out, the order closes onto Mesas and a toast says where it went for 5 s with "Volver a la mesa". A circle at the left of each unsent dish (shown when two or more are unsent) holds it back; the button then says how many go and how many stay, and the held dish stays unsent. Leaving by "Volver a las mesas" with unsent dishes asks once. A `timeout` (the printer may have printed) opens a sheet: "Sí, salió" marks the dishes sent and prints nothing; "Reimprimir" prints a copy (REIMPRESIÓN, header "Si no llegó la primera, prepárala") and marks the dishes sent once it comes out; a copy that times out asks again. A save that fails after a ticket printed no longer ends the send: the other stations still go, and the next send marks the lines sent without printing that ticket again. The sent time on the order screen reads in the location's time zone, as the printed ticket does.
- Copy (proposed): DECISION: toast "Mesa 7: enviado a Cocina y Barra" with "Volver a la mesa"; button "Enviar 2 · 1 se quedan" (sending, staying); circle names "No enviar {dish} todavía" / "Enviar {dish}"; leave sheet "Hay 3 platillos sin enviar" (one: "Hay 1 platillo sin enviar") with "Enviar" / "Dejar sin enviar"; sheet "¿Salió la comanda de Cocina? No sabemos si se imprimió." with "Sí, salió" / "Reimprimir"; copy header "Si no llegó la primera, prepárala".
- Not done (stay in #1038): leaving by the rail's Mesas does not ask; a "send only some" tile pill "2 sin enviar" on Mesas is the existing unsent pill; printing outside the shared command chain; rerouting to another printer (#167); rush; native drivers (H2).
- Links: issue #1038, `apps/app/src/local/orderStore.ts` (`sendOrder`, `confirmSent`, `reprintUnsure`), `apps/app/src/modules/pos/order/OrderScreen.tsx`, `apps/app/src/modules/pos/SentToast.tsx`, `apps/app/e2e/send.spec.ts`.

### 2026-12-18 · The pre-check never harms the QR already on the table (#1073)

- Status: proposed (recommended default)
- Decided by: nobody yet; the tablet's own edge cases left from #905, built to the 2026-12-17 rule that a newer link ends the earlier one
- Why: a waiter who reprints the pre-check must not end the QR a guest holds unless the new paper really comes out with a new QR.
- What it means: the tablet puts the order on the server before asking for the link (so the amount is what the table owes; an order that cannot be sent gets the short "Sin QR por ahora" line and no new link). It cancels its request when the 4-second wait ends, so a slow server cannot make a link later. It asks the printer whether it would take the job first, and an offline printer makes no link. No new Spanish text.
- Links: issue #1073, `apps/app/src/local/payLink.ts`, `apps/app/src/local/orderStore.ts`. Left to Arturo's route (#905 follow-ups): a request that reached the server before the cancel still makes a link.

### 2026-12-17 · The pay link works until the check is paid: one payment, not one try (#905)

- Status: active
- Decided by: ERMO 2026-12-17, in chat (his answer "Works until paid (Recommended)"); not yet confirmed by Arturo
- Why: a guest whose card is declined, or who cancels or lets the checkout time out, should be able to try again with the same printed QR instead of asking the waiter for a new pre-check.
- What it means: the link printed on the pre-check means one payment. A checkout that ends unpaid (declined, cancelled or timed out) gives the link back, so the guest can retry with the same QR. Once any checkout on the link is paid, even late (after an earlier try timed out and another try started), the link stays spent for good: no later unpaid checkout gives it back. This replaces the "proposed" note on "one payment, not one try" in the 2026-12-17 entry above.
- Links: issue #905, PR #1072, `docs/tamal/03-api-contract.md` section 9, `packages/api-contracts/src/tamal_contracts/qr_pay.py` (`CheckPayLink`), `apps/mock-api/src/tamal_mock_api/routes_qr_pay.py` (`_Link.paid`, `_end`).

### 2026-12-18 · After a reroute, the toast says which printer the ticket is at (#1070, proposed)

- Status: proposed
- Decided by: nobody yet; ERMO did not answer within 15 minutes, so this is the recommended default
- Why: after a ticket is rerouted the waiter goes straight back to Mesas and the green note is gone, so she may not know the comanda is at another printer.
- What it means: the 5-second toast names the printer. Old: "Mesa 7: enviado a Cocina". New: "Mesa 7: la comanda de Cocina salió en Impresora Barra" (with other stations: "Mesa 7: enviado a Barra. La comanda de Cocina salió en Impresora Barra"). Also: a rerouted ticket saved by a later send now records `print_rerouted` too.
- Links: issue #1070, `apps/app/src/modules/pos/SentToast.tsx` (`sentText`), `apps/app/src/strings.ts`.

### 2026-12-19 · Cash in few taps: Cobrar on the table sheet, one-tap Exacto and bills from what is due (#1136, proposed)

- Status: proposed
- Decided by: nobody yet; ERMO asked for "as little friction and as few clicks as possible" (2026-12-19) and the benchmark of Toast and PoloTab gave the target, so this is the recommended default
- Why: from Mesas a cashier needed 4 taps for an exact cash payment (table, Seguir pedido, Cobrar, Cobrar $X) and 5 with change; Toast and PoloTab take about 2 and 3 once on the check.
- What it means: the table's sheet shows **Cobrar $X** (only with `pos.pay`, only while something is due) next to **Seguir pedido**, and opens the pay sheet on the order. In the pay sheet each cash button pays in the same tap (design 6.1): **Exacto**, then three amounts built from what is charged: the next multiples of $50 and $100 above it, then the next bill, so $210 gives `$250 · $300 · $500` (the design's fixed `$500 · $1,000` is replaced by these). A bill shows "Da de cambio $X" in the large figure until **Listo**. An **Exacto** that closes the check, with the receipt printed and nothing to tell, shows "Cuenta cerrada" for 1.2 s and returns to Mesas by itself (the design's toast "Mesa 7 cobrada" is not built; the closed notice is the confirmation). If the receipt or the kitchen ticket fails, the sheet stays with its retry. The Recibido field and Cobrar $X stay for odd amounts. Counts from Mesas: exact 3 taps (table, Cobrar, Exacto), with change 4 (table, Cobrar, bill, Listo); 2 and 3 from the table's sheet.
- Links: issue #1136, `docs/tamal/08-pos-design.md` 6.1, `apps/app/src/modules/pos/pay/PaySheet.tsx`, `apps/app/src/modules/pos/pay/quickCash.ts`, `apps/app/src/modules/pos/floor/FloorSheet.tsx`.

### 2026-12-20 · An occupied table opens straight on its order; the preview sheet and its Cobrar $X go (#1166, proposed)

- Status: proposed
- Decided by: nobody yet; design 5.1 (approved by ERMO 2026-12-15) says "the preview sheet goes", so this builds it, with one departure below
- Why: adding a round to an open table took 5 taps (table, Seguir pedido, dessert group, dish, Enviar); the tile already shows amount, time, unsent count and waiter. Toast and PoloTab take 1 tap back into an occupied table.
- What it means: one tap on a table with one open order opens its order screen, for every role. A table with several orders still asks which, and picking one opens it at once (the "Volver a la mesa" step is gone). Orders with no table (Para llevar) keep their card sheet. Departure: the table sheet's **Cobrar $X** (#1136) is gone for tables, because the order screen already has **Cobrar $X** for people with `pos.pay`: the cashier's count from Mesas is the same (table, Cobrar, Exacto = 3). Adding a round: 3 taps (table, dish, Enviar).
- Links: issue #1166, `docs/tamal/08-pos-design.md` 5.1, `apps/app/src/modules/pos/floor/FloorScreen.tsx`.

### 2026-12-20 · On a tablet the ticket shows four or more lines; only the selected line shows its buttons (#1191, #1190, proposed)

- Status: proposed
- Decided by: nobody yet; the blind test (round 3) found one visible line on a 1280x800 tablet and a split bar cut at the edge, and the issue asked for four lines and buttons on the selected line only, so this is the recommended default
- Why: the guest chips, the buttons of every line, the totals and the foot left about one line of room; Toast and PoloTab show the whole check.
- What it means: on a tablet (721 px and wider) a line is one row of words; a tap on a line selects it (the newest dish is selected until another is tapped) and only that line shows its buttons, as one 48 px row: the stepper, **Descuento**, the pencil (**Cambiar** is its icon, its name is spoken) and the bin; a sent line shows **Descuento** and **Anular** side by side. One tap more than before to act on a line that is not the newest. **Dividir cuenta** (**Cambiar división**, **Ver división**) moves to the foot, beside **Descuento a la cuenta**, so the strip above the menu is only the parts, which wrap onto a second row (more than four scroll sideways) and none is cut; "IVA incluido" sits beside "Total". The part under **Cobrar** no longer touches its word. The phone is unchanged. Departure from design 5.5, which puts Dividir in the order header or the table actions: the header has no room for it at 1024 px.
- Links: issues #1191 and #1190, `docs/tamal/08-pos-design.md` 5.1, 5.3, 5.5, `apps/app/src/modules/pos/order/Ticket.tsx`, `apps/app/src/modules/pos/orderTablet.css`.

### 2026-12-20 · On a phone the ticket is a bar that opens the order as a sheet (#1144, proposed)

- Status: proposed
- Decided by: nobody yet; design section 7 (approved by ERMO 2026-12-15) says the phone order is a bottom bar and a sheet, and blind-test rounds 2 and 3 found the menu squeezed to a sliver under the ticket
- Why: with lines on the order the ticket took more than half of a 390x844 screen and left about 1.5 rows of dishes; the bands above the menu (reopened, payments, Dividir) took another 340 px.
- What it means: at 720 px and narrower the ticket is a bar ("4 sin enviar", the total) over Enviar, Cobrar and Cuenta; tapping the bar opens the lines, totals and discounts as a sheet over a scrim (close with the X, the scrim or Escape). Departures from section 7: the bar has two rows, not one, so Cuenta and Cobrar stay one tap; "Dividir cuenta" moves from the strip into the sheet (one tap more on a phone); the payments and reopened bands are one row beside their button. New copy: "N sin enviar", "Ver pedido: ...", "Cerrar pedido".
- Links: issue #1144, `docs/tamal/08-pos-design.md` section 7, `apps/app/src/modules/pos/order/Ticket.tsx`, `apps/app/src/modules/pos/orderPhone.css`.

### 2026-12-20 · A landscape tablet's ticket keeps four lines in every state (#1191, #1190, round 4, proposed)

- Status: proposed
- Decided by: nobody yet; blind round 4 found 1 to 3 lines after a send, a split or a payment, so this is the recommended default
- Why: the payments strip and the parts strip sat over both columns and took their height from the ticket; the send notice and the paid rows took the rest.
- What it means: on a landscape tablet (961 px and wider) the ticket is the right column from the order's bar to the bottom of the screen, and the strips share the left column with the menu, so a split or a payment costs the menu some room, never the lines (the menu scrolls). A reopened check's band keeps the full width above both columns. In the foot, **Pagado** and **Por cobrar** share one row, the notice's small print is 12 px, and on a 1024 px tablet a part's **Imprimir** is its icon (its name is spoken) and the payments strip drops its title. The part under **Cobrar** is 13 px, semibold, in the button's own colour. No new copy. The phone and the portrait tablet are unchanged. Departure from the mockup `02-pedido.html`, which draws no strips: they follow the design's rule of the ticket in one column at full height.
- Links: issues #1191 and #1190, `docs/tamal/08-pos-design.md` 1.7 and 7, `apps/app/src/modules/pos/orderTablet.css`, `apps/app/e2e/ticket-lines.spec.ts`.

### 2026-12-20 · D1: Waiters can charge at the table, as a per-location setting "Los meseros pueden cobrar"

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer)
- Why: Toast Go and PoloMini take the card at the table; a waiter cannot charge in Tamal today.
- What it means: a per-location setting, off by default, planned for M2. It needs both devs: Arturo must agree, because it touches payments and permissions.
- Links: issue #1250, `handoffs/pos-benchmark-toast-polotab.md` section 8.6 (D1), TM-1251.

### 2026-12-20 · D2: Courses (hold and fire) are not in M1 or M2

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer)
- Why: a small restaurant can split a round with "send only some", which covers the common case.
- What it means: no course field and no hold-and-fire in M1 or M2. Revisit when a pilot asks.
- Links: `handoffs/pos-benchmark-toast-polotab.md` section 8.6 (D2), TM-1251.

### 2026-12-20 · D3: A kitchen display screen is planned for v1.1

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer)
- Why: printers already work offline on the local network; a kitchen screen is a deliberate gap, not a pilot blocker.
- What it means: the KDS waits for v1.1 after the pilot. If a pilot restaurant has no printer, this can move to M2.
- Links: `handoffs/pos-benchmark-toast-polotab.md` section 8.6 (D3), TM-1251.

### 2026-12-20 · D4: Marking a dish agotado from the POS needs a manager PIN every time

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer)
- Why: Toast asks for a manager passcode to 86 an item; no new waiter permission.
- What it means: the POS marks a dish agotado only after a manager PIN, inline, each time; the mark syncs to all tablets.
- Links: issue #1244, `handoffs/pos-benchmark-toast-polotab.md` section 8.6 (D4), TM-1251.

### 2026-12-20 · D5: Table-less orders take an optional free-text name, with no card pre-authorization

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer)
- Why: a name on a bar or takeout order is enough to tell orders apart; card pre-authorization needs a payment provider.
- What it means: an optional name chip on a table-less order, shown on its card; never required. No card pre-authorization in M1 or M2.
- Links: issue #1246, `handoffs/pos-benchmark-toast-polotab.md` section 8.6 (D5), TM-1251.

### 2026-12-24 · TM-1451: Enviar names its stations; the no-printer notice names the right one; the hold box has a word

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer)
- Why: the blind round 10 test found a waiter guessing where Enviar goes, a notice that always said "cocina", a phone banner of two chips with no sentence, and an unlabeled ticked box.
- What it means: a second line on the Enviar button (so no screen gets taller) says "a Barra y Cocina" (the stations of the dishes that go now, in the stations' order) and, before the tap, flags a station with no printer on this device: "Barra sin impresora" (some) or "Sin impresora: Barra y Cocina" (all). After a send with no ticket, the notice ends "avísale a barra a mano" (the stations that did not print; "aquí no hay una impresora conectada" replaces "esta tablet ..."). A phone's collapsed bar, where the notice is only station chips, says "Enviado, no se imprimió" in place of "2 artículos". The box at the left of an unsent dish says "Enviar" (ticked) or "Espera" (not ticked) under it, and its accessible name is "Enviar <dish>" in both states. No extra taps; no contract change.
- Links: issue #1451, `docs/tamal/08-pos-design.md` sections 5.3 and 7, `handoffs/blind-r10/tester-report.md`.

### 2026-12-25 · TM-1506: the cash hand-in screens after blind round 11 (rows, Corregir, Bloquear, corte)

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer)
- Why: the blind round 11 test found hand-in rows crushed behind "Recibir" (#1506), a "Corregir" that appended digits and needed 5+ taps (#1508), a "Bloquear" that said nothing of the cash a waiter holds (#1509), and a corte and receipt that did not say who (#1510).
- What it means: (1) #1506: "Por entregar" and "De un corte cerrado" rows start under their heading; on a phone the words take the whole row and the buttons sit under them. The tablet rows were already roomy since #1502. (2) #1508: the note on a receipt another drawer also took now reads "Otro cajón también recibió este efectivo. Si no está en este cajón, quítalo." with one button "Quitar de este cajón" (a correction to $0.00 with the receipt's own reason; a person without the cash permission gets the sheet already filled in and only types a manager's PIN). Every "Corregir" opens with the amount selected (typing replaces it) and the movement's own reason chosen. (3) #1509: "Bloquear" with cash to hand over opens the same sheet as for open tables, with "Traes $137.00 por entregar. Dáselo al cajero antes de salir." and "Ver mi turno" (with open tables too the button stays "Ver mis mesas"); it never blocks ("Salir así"). (4) #1510: a receipt in Caja reads "Entrada Entrega de mesero de Ana"; a corte closed by another person than who opened it prints "Cerró <name>"; under "Cuadra" the result says "Quedan $137.00 por entregar de meseros (Ana). No cuentan en el cajón."; "Traes $X por entregar" on Mi turno shows the amount as big as "Mis ventas". No extra taps (Quitar: 1 instead of 5+); no contract change.
- Links: issues #1506, #1508, #1509, #1510, `docs/tamal/08-pos-design.md` sections 5.9, 6.1 and 11, `handoffs/blind-r11/tester-report.md`.

### 2026-12-25 · TM-1558: what a waiter does when a guest asks for a factura

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer)
- Why: waiter loop round 6 found that no screen says what to do when a guest asks for a factura with an RFC; after "Listo" the table is free and the waiter guesses. Making facturas from Tamal is planned later (CFDI epic #215).
- What it means: one quiet secondary line on the "Cuenta" sheet and on the "Cobrado" sheet once the check is paid: "¿Pide factura? Aún no se hace desde Tamal. Anota su RFC y correo, y avisa a un gerente antes de que se vaya." No extra taps. It is replaced by a real "Factura" action when the CFDI flow ships (`# TODO: #215` in the code). The round-6 idea of a "charge the card on the terminal first" line was not built: the pay design (`08-pos-design.md` section 6.1) has no hint spot on the card choice, and the reference field's own hint is already there.
- Links: issues #1558, #215, `handoffs/waiter-loop/round-06.md`.

### 2026-12-26 The daily summary is one screen of Finanzas (#214)
- Decided by: Arturo
- Why: owners asked for yesterday already digested; a table of figures is Finanzas' own job.
- What it means: money comes from one read of the income statement by day, so it cannot differ from Finanzas; a day without sales has no summary, the last one with sales is offered. The notice (with #213): 8:00, amounts shown on a locked phone unless the person hides them.
- Links: issues #214, #213.
