# 08 - POS design: fewest taps for the waiter

Date: 2026-12-14. Ticket: #866. Status: **approved by ERMO, 2026-12-15** (he owns the POS
design and approves it alone), with the 12 answers in section 11. Every POS screen follows this file.

Mockups: `docs/tamal/pos-design/index.html` (open it from the file system; no build, no network).

**Look (ERMO, 2026-12-19):** colors, fonts, radii and buttons come from `DESIGN.md` and
`apps/app/src/styles/tokens.css`, the same as the rest of the app (since #2052, the redesign; its
use on the POS waits for ERMO's yes, see the decision log, product-scope). The layout and
tap rules in this file stay as written. The mockups show the earlier cobalt colors and are for
layout only; do not copy their colors.

This file builds on what exists and does not replace it:

- `DESIGN.md` is the visual system (tokens, sheets, buttons) and its
  section "POS Flows (TM-135)" chose **tiles with shortcuts**: a tile face adds the dish,
  **+ Extras** and **Nota** sit under it. This file keeps that choice and goes further on taps.
- `docs/tamal/05-app-shell.md` is the frame (rail, phone bar, the two layouts).
- `docs/tamal/03-api-contract.md` section 5 is the law for what a device may write. Every flow
  here fits it; where a flow would need a contract change it says so, it is decided in
  section 11, and the contract change is a separate ticket.

## Contents

1. Principles
2. What the research found (Toast, Polo)
3. Information architecture
4. Tap counts: today, proposed, Toast, Polo
5. Waiter flows, one by one
6. Cashier flows (pay, shift close)
7. Layout per device
8. Components
9. States: offline, syncing, held, errors
10. Copy (Mexican Spanish)
11. Decided questions (ERMO, 2026-12-15)
12. What a build agent must not do
13. Sources

---

## 1. Principles

Eight rules. A screen that breaks one needs a written reason.

1. **The common case is one tap.** Opening a table, adding a plain dish, sending to the kitchen
   and returning to an open table are one tap each. Anything rarer may cost more, never less
   clear.
2. **No confirm dialogs for reversible things.** Moving a table, handing it to another waiter
   and adding a dish happen at once and offer **Deshacer** for 5 seconds. A confirm step is kept
   only where money leaves or the kitchen wastes food (void, discount, reversal), and there the
   manager's PIN is the confirmation.
3. **The tap that chooses is the tap that does.** Picking the last required option adds the
   dish; tapping a quick-cash bill takes the payment; tapping the target table moves the order.
   No "Agregar", "Aplicar" or "Confirmar" after a choice that has only one possible outcome.
4. **Never ask what the device already knows.** The waiter is the person logged in; the check is
   the only open check; the amount is what is due; the manager is the one whose PIN was typed.
5. **Optional things never block.** Guests, seats and notes are offered, never required.
6. **The sale always completes on the device.** No screen waits for the internet. Offline is a
   yellow chip, never a modal (contract section 5, `01-architecture.md` T6). The one wait is the
   kitchen printer on the restaurant's own network after "Enviar" (`07-printing.md` §3): the
   button says "Imprimiendo en Cocina…" and gives up after 8 seconds (proposed; section 9).
7. **Words, not colour alone, and nothing smaller than 13 px** (DESIGN.md), except the 12 px
   names under the rail and phone bar icons, which DESIGN.md allows. Every primary action is
   56 px tall; every target is at least 48 px each way. On a tablet's Mesas tile the key lines
   (who and guests, "En cocina N min", the wait, the total) are 16 px and the state word 14 px
   (TM-1965, proposed, recommended default (waiter loop r86); `docs/decisions/pos-sync.md`).
8. **The same action has the same name everywhere.** "Enviar" sends to the kitchen, "Imprimir
   cuenta" prints the bill, "Cobrar" takes money, "Cambiar de mesa" moves an order. The toast after an action repeats its verb
   ("Enviado a Cocina y Barra").

## 2. What the research found

Public material only (help centers, product pages, reviews); no sign-in, no trial, no app
download. Counts marked *est.* are inferred from published steps, not stated by the vendor.

### Toast (United States, the reference for table service)

- **Layout.** Terminal: floor plan, tap a table, then the check on the left and the menu on
  the right; Hold, Send and Stay at the foot of the check; split, guests, void and reprint in an
  overflow menu. Handheld (Toast Go, phone-sized): the menu first, the check stacks above it as
  items are added, Print and Pay always visible, Split and Discount in the overflow menu.
- **Tap savers worth taking.** Tapping a table opens it (1 tap, no sheet). **Send** fires and
  returns to the floor; **Stay** fires and stays. Required modifiers prompt by themselves;
  optional ones sit at the foot of the screen. **Fast cash** buttons sized to the amount due.
  Split by seat is one tap when seats were entered. Moving a check onto an occupied table
  offers to merge, so merge is a by-product of move. Manager passcode appears inline when the
  person lacks the permission, then the flow continues.
- **What reviewers say.** Praise: easy to train new servers ("everything is where it needs to
  be"), ease of use rated above older systems, many tutorials. Complaints: too many taps to reach
  some items (nested menus), clock-out takes five steps, a learning curve for people from older
  systems, Wi-Fi risk on handhelds.
- **Offline.** After about 40 s offline, ordering and cash keep working and kitchen printers on
  the local network still print; other terminals do not see the orders; closing a shift and
  declaring tips are blocked.

### Polo (PoloTab, Mexico)

- **What it is.** A Mexican POS with its own terminal (PoloPOS), a handheld (PoloMini) that is
  waiter order pad ("comandero"), card terminal and guest screen at once, and a kitchen display.
  The phone app is for owners' reports only.
- **Tap savers worth taking.** The guest picks the tip on the handheld before tapping the card;
  tables carry a zone prefix (M1, T1, P1) so a short label says where they are; required
  modifier groups prompt before the item is added; the shift close sends a summary by WhatsApp.
- **Vocabulary it uses** (useful for our copy): Mesas, Comandas, Comandero, Modificadores
  (requeridos), Propina, Movimiento de caja, Arqueo, Corte, Inicio y Cierre de operaciones.
- **What reviewers say.** No public reviews exist yet (0 on G2, Capterra, GetApp and the Spanish
  comparison sites); the vendor claims staff learn it "en menos de 15 minutos". Public help pages
  do not describe split, transfer, merge or reprint step by step, so Polo's column in section 4
  is mostly "not published".
- **Offline.** On the local network, orders, cash, comandas and printing keep working and sync
  later; cards (outside its own terminal with a SIM), delivery apps and CFDI need internet.

### What this means for Tamal

- Tamal already matches the best on adding a plain dish (1 tap) and sending (1 tap).
- Tamal loses taps today at the **edges of every visit**: a sheet before a free table opens, a
  sheet before an occupied table opens, a separate tap back after sending, a sheet to add a note
  to a plain dish, typing the cash received, and three to four steps to move, merge or hand over
  a table from inside the order.
- Both products put **a phone-sized device in the waiter's hand** (Toast Go, PoloMini). Tamal
  needs no extra hardware for that: the same app runs on the waiter's own Android phone paired
  to the location (T7). Section 7 designs it.

## 3. Information architecture

```
Bloqueo (PIN) ──► Mesas ─┬─► Pedido (mesa) ──► Cobrar (cajero, o mesero si se permite)
                         │        │  ├─ hoja: Extras · Nota · Opción obligatoria
                         │        │  ├─ hoja: Dividir
                         │        │  ├─ hoja: Descuento / Anular  (PIN de gerente)
                         │        │  └─ al salir con platillos sin enviar: Enviar / Dejar
                         ├─► Acciones de mesa (⋯ o mantener presionada): Imprimir cuenta ·
                         │       Dividir · Cambiar de mesa · Unir · Cambiar mesero
                         ├─► Para llevar · Venta rápida (sin mesa)
                         ├─► Para llevar pagados (Entregar, + Agregar; #1817)
                         ├─► Cuentas cerradas (reimprimir, reabrir con PIN)
                         └─► Mi turno (mesero)            Caja (cajero): turno, movimientos, corte
```

- **Mesas is home.** A paired POS device opens on Mesas after the PIN. A waiter sees **Mis
  mesas** first (their open tables, oldest first), then the area's map with only the free tables
  tappable and the other waiters' tables dimmed with their initials; each table appears once. The
  toggle **Todas** shows every table at full strength (for a manager or a waiter covering).
  **Abiertas** (TM-1890, proposed) lists only the open tables as rows, the one open the longest
  first, each with the table, who has it, the time open and the total; one tap opens it.
- **Waits per waiter (manager only; "espera-por-mesero", approved by ERMO 2026-12-27, waiter
  loop r48, #1813).** A thin strip under "Mis mesas / Todas" holds one chip per signed-in waiter
  (proposed, recommended default "todos-en-tira", waiter loop r81, #1948; it was one chip per
  waiter with open tables): those with open tables first, the longest wait first, "Ana · 3 mesas
  · 18 min máx"; those signed in today with none read "Pepe · 0", faded, at the end (a tap says
  "Pepe no tiene mesas abiertas"), first names only. A chip turns amber at the same
  mark as the tiles' "En cocina" (10 min). One tap on a chip shows only that waiter's tables,
  the longest wait first; the same chip again clears it. Only a person who holds `pos.void` (as
  the server's `/v1/me` says) sees the strip; a waiter's Mesas is unchanged. For everyone, a
  table whose dish nobody sent reads "sin enviar · 28 min" in the clock's place, amber at the
  same mark, so the quietest delay is not invisible. A dish held on purpose ("En espera") does
  not count toward these waits or the kitchen's, but it has an age of its own (TM-2169, proposed,
  recommended default (waiter loop r133), "en-espera-edad"): the tile reads "1 en espera · 12 min",
  counted from when the rest of that order was sent; it turns amber once every sent dish of that
  order is Listo or served, and then a chip "Mandar 1 en espera" sends the held dishes to Cocina
  in one tap.
- **The kitchen's pace (manager only; proposed, recommended default, waiter loop r72, #1915).**
  The first chip of that strip reads "Cocina: 3 atrasadas · prom. 14 min", red while any open
  ticket of a kitchen station is "atrasada" (sent 10 minutes ago or more, the tiles' mark), "Cocina:
  al día · prom. 7 min" otherwise; "prom." is the average from Enviar to Listo of the tickets marked
  Listo in the last hour, left out when there are none. One tap opens Cocina showing only the late
  tickets; Cocina's header says the same count ("3 atrasadas", a button that shows them or all).
- **Pedido is one screen** with the menu and the order side by side (tablet) or the menu with a
  bottom bar (phone). Every other screen is a sheet over it, so the waiter never loses the table.
- **Table actions live on the table.** A long press on a table tile (or the **⋯** button on the
  tile, for those who do not long-press) opens the table's actions. The same actions also sit in
  the order header. Nothing about a table needs the waiter to open it first.
- **After an idle lock or Bloquear, the same person's PIN returns to the screen that was open**
  (Bloquear: TM-2046). A waiter who was mid-order is back on that order. "Soy otra persona" and
  any other person's PIN always land on Mesas, never on someone else's order.
- **A PIN typed while the tablet's clock is wrong still opens the POS** (#1798 "seguir-vendiendo",
  2026-12-28, proposed, recommended default). The server will not give the session its
  back-office token (it was stamped on the wrong clock); the person stays in and sells, and only
  what needs the token waits: Ventas de hoy is off the rail, Caja's "Hoy trabajan" does not show,
  the back office is not offered. A note under the greeting stays on every screen: "La hora de
  esta tablet está mal (adelantada 30 h). Corrígela en Ajustes > Fecha y hora. Mientras tanto
  puedes vender, pero algunas pantallas no abren." 0 extra taps to keep selling. Once the clock is
  right the tablet asks the same person's PIN once ("La hora ya está bien. Escribe tu PIN de
  nuevo para abrir todas las pantallas.") and returns to the open screen, as after an idle lock.
  A wrong PIN, or a session the server does not take, locks as before.
- **Table actions on the phone** use the same **⋯** button on each of "Mis mesas" rows; long press
  is a shortcut, never the only way.
- **POS mode rail.** On a paired POS device the rail shrinks to icons (76 px) so the menu gets
  the width; names show under the icons at 12 px, as the phone bar does. Owner and manager
  sessions on a laptop have the office's 88 px rail (#2054). (Open question 8.)

## 4. Tap counts

The person is already logged in. Rows 1, 2, 11 and 17 to 19 start on Mesas; rows 3 to 10 and 12
to 16 start inside the order; the cashier's rows 20 to 25 start with the order open (opening it
from Mesas adds 2 taps today and 1 proposed, as row 2). A digit typed on a pad counts as one tap;
a PIN is written "+PIN" (4 to 6 digits, submits itself on the last digit). A sheet that closes by
itself after its last choice costs nothing to close; one that needs "Listo" counts that tap.
"Today" is `main` on 2026-12-14 (`apps/app/src/modules/pos`). The last two columns are research
(the two products of section 2), best cases; *est.* means inferred; "n/p" means not published.

| # | Flow | Today | Proposed | Toast | Polo |
|---|---|---|---|---|---|
| 1 | Open a free table and add a plain dish | 3 | **2** | 2 *est.* | 3 *est.* |
| 2 | Go back into an occupied table | 2 | **1** | 1 | 1 *est.* |
| 3 | Add a plain dish | 1 | 1 | 1 to 3 | 1 *est.* |
| 4 | Add a dish with a required choice (tortilla: maíz o harina) | 3 | **2** | 2 to 3 *est.* | 2 to 3 *est.* |
| 5 | Add a dish with one extra (+ queso); two extras | 3; 4 | **2**; 4 | 2 *est.* | n/p |
| 6 | Add a plain dish with a quick note (sin cebolla) | 4 | **2** (3 if it has a required choice) | 3 + typing *est.* | n/p |
| 7 | One more of a dish not sent yet | 1 | 1 | 2 *est.* | n/p |
| 8 | Repeat a round of 4 drinks already sent | 4 | **1** | 2+ *est.* | n/p |
| 9 | Send to the kitchen and go back to Mesas | 2 | **1** | 1 | 1 *est.* |
| 10 | Send only some dishes (the rest later) | n/a | 1 + 1 per dish held back | 2+ *est.* | n/p |
| 11 | Print the bill from Mesas | 3 | **2** | 2 *est.* | n/p |
| 12 | Split in 3 equal parts | 3 | **2** | 3 *est.* | 2 *est.* |
| 13 | Split by seat (seats were entered) | 3 + 1 per dish | **2** | 3 *est.* | n/p |
| 14 | 10 % off a dish, waiter asks, manager approves (2+ managers on file) | 4 + PIN | 5 + PIN (4 + PIN with Q10) | 3 + code *est.* | n/p |
| 15 | 10 % off a dish, given by a person who may discount | 4 | 4 | 3 *est.* | n/p |
| 16 | Void a dish already sent (2+ managers on file) | 4 + PIN | 5 + PIN (4 + PIN with Q10) | 3 + code *est.* | n/p |
| 17 | Move the order to a free table | 5 | **3** | 4 *est.* | n/p |
| 18 | Join two tables | 6 (+PIN) | **4** (3 + PIN; +1 with the picker until Q10) | 4 *est.* | n/p |
| 19 | Hand a table to another waiter | 6 | **3** | 3 *est.* | n/p |
| 20 | Pay cash, exact (cashier) | 3 | **2** | 3 *est.* | n/p |
| 21 | Pay cash with a $500 bill | 7 | **3** | 3 *est.* | n/p |
| 22 | Pay by card with a 10 % tip | 10 | **4** | 3 *est.* | 3 *est.* |
| 23 | Mixed: $300 cash, the rest by card | 15 | **8** | n/p | n/p |
| 24 | Reprint the receipt of a closed check | 2 | 2 | 3 *est.* | n/p |
| 25 | Reprint a kitchen ticket | 3 | **2** | 3 *est.* | n/p |
| 26 | Switch waiter on a shared tablet | 2 + PIN | 2 + PIN | 1 + code | 1 + PIN *est.* |
| 27 | Waiter checks their own shift (sales, tips, open tables) | n/a | **1** | 4 to 6 *est.* | n/p |
| 28 | Cashier closes the shift (blind count of 8 denominations) | 3 + count | 3 + count | 4 to 6 *est.* | 6 to 8 *est.* |

**A typical table**, four guests, start to finish (category taps left out: they are the same in
both):

| Visit | Today | Proposed |
|---|---|---|
| Open, 4 drinks, send, back | 1 + 1 + 4 + 1 + 1 = 8 | 1 + 4 + 1 = 6 |
| 6 dishes: 3 plain, 2 with a quick note, 1 with a required choice; send, back | 1 + 1 + 3 + 8 + 3 + 1 + 1 = 18 | 1 + 3 + 4 + 2 + 1 = 11 |
| The same 4 drinks again | 1 + 1 + 4 + 1 + 1 = 8 | 1 + 1 (Repetir) + 1 = 3 |
| 2 desserts | 1 + 1 + 2 + 1 + 1 = 6 | 1 + 2 + 1 = 4 |
| Bill from Mesas | 3 | 2 |
| Cashier opens it from Mesas, cash with a $500 bill | 2 + 7 = 9 | 1 + 3 = 4 |
| **Total** | **52** | **30** |

The savings come from rows 1, 2, 6, 8, 9 and 21, which happen at every table, not from the rare
flows. Rows 14 to 16 cost one tap more than today: discount and void move from buttons always on
the line into the line's actions (one tap on the line opens them), which keeps a 360 px order
column readable. Open question 10 wins that tap back.

## 5. Waiter flows

Each flow lists the taps, what the screen shows, and what is written to the order (so a build
agent knows the contract part). "Today" names the file it changes.

### 5.1 Open a table (rows 1, 2)

- **Free table: one tap opens the order screen.** No sheet. The order document is created at
  the first dish, as today (an opened, untouched table stays free).
- **A table opened by mistake goes back to free (#1922, proposed, recommended default (waiter
  loop r74) "liberar-mesa"):** taking off its only unsent dish (nothing sent, nothing paid, no
  guests, note or allergy set) frees it in the same tap, toast "Mesa 5 liberada" with
  **Deshacer** for 5 s; the screen stays on the free table. The table's actions offer **Liberar
  mesa** first for any open table with no dish left, nothing sent and no payment. Rules:
  `docs/decisions/entries/pos-sync/TM-1922.md` ("liberar-mesa"), contract 5.1 rule 3 and client rule 18.
- **Guests are asked inside the order, not before it**: a row of chips in the order column
  header, `¿Cuántas personas? 1 2 3 4 5 6 +`, visible until the first send, then folded into the
  title ("Mesa 7 · 4 pers."). Tapping a chip sets `guests` (and its `changed_at`); ignoring it is
  fine. "+" adds one from 7 (up to 99); tapping the chosen chip again clears it. Before the order
  exists the tap is held and goes in with the first dish. ERMO decided 2026-12-19 (#1134): optional,
  like Toast, never a sheet or a keyboard.
- **"+" opens a number pad (#2287, proposed, recommended default (blind loop r157)):** chips 1 to
  6 stay; "+" opens a small sheet "¿Cuántos?" with digits, a delete key ("Borrar") and "OK". A party
  of 14 is "+", 1, 4, OK (4 taps, not 8) and a slip is fixed with the delete key. 1 to 99, two
  digits at most, OK off until there is a count; the guests sheet below uses the same pad and
  closes on OK. Rules: `docs/decisions/entries/pos-sync/TM-2287.md`.
- **The quantity is typed on the same pad (#2344, proposed, recommended default (waiter loop
  r177); a gap in the design, not a departure):** the number between "−" and "+" on an unsent
  line, and the dish sheet's "Cantidad", are buttons that open the pad titled "Cantidad"; 12
  Coronas are the tile, the number, 1, 2, OK. "−" and "+" stay. 1 to 9999 (what the stepper's
  "+" stops at), four digits at most, OK off until there is a count, so 0 is never a quantity
  (a line is taken off with its own button). A sent line has no pad: its number changes only
  through the void flow. Quantities stay decimal strings on the wire. Rules:
  `docs/decisions/entries/pos-sync/TM-2344.md`.
- **The count after the first send (#2172, proposed, recommended default (waiter loop r135)):**
  the folded title "Mesa 7 · 4 pers." is a button: one tap opens the chips as a small sheet
  "Personas" (a number or a clear saves and closes it: 2 taps in all; "+" goes on from 7, "Listo"
  closes). With no count, a dashed chip "+ Personas" stands beside the folio and does the same.
  The table's actions (⋯ on Mesas) offer "Personas" too, for a manager covering the floor. Same
  `guests` fact and `changed_at.guests` clock, open table orders only. Rules:
  `docs/decisions/entries/pos-sync/TM-2172.md`.
- **Nota de mesa (design addition, #1883, proposed, recommended default "nota-de-mesa"; waiter
  loop r62):** a table's order bar has one chip, **Nota de mesa** (dashed while empty), for what
  the whole floor must know and is no dish's business ("Silla para bebé", "Cumpleaños",
  "Prisa"). One tap opens the sheet "Nota de la mesa" ("La ven los meseros en Mesas y la cocina
  en la comanda."): quick chips **Silla para bebé**, **Cumpleaños**, **Prisa** first, then a text
  field "Otra indicación" with **Guardar**, and **Quitar nota** once there is one. **A chip saves
  at once and closes the sheet (2 taps)**; a second chip is added after the first ("Silla para
  bebé, Cumpleaños") and a chip already there (shown pressed) comes off. Before the first dish the
  note is held and goes into the order with it. Once set the chip is solid and reads the note
  itself (cut with "…") from 1440 px; below that (a tablet beside the ticket, a phone) it is its
  icon, solid once set, so the table's name is never cut, and the note is its name and tip. It
  writes `Order.note` (its own clock, `changed_at.note`, contract section 5.1), never blocks a send
  or a payment, and shows on the Mesas tile as one short line with a note icon, at the top of the
  kitchen ticket ("NOTA DE MESA: Silla para bebé", under the table) and above the dishes on
  Cocina. The table's allergy is #1775's own "Alergia" button, right after this chip in the bar,
  so the note's sheet has no "Alergia" chip: an allergy is marked in one place. Below 1440 px,
  beside this chip, "Alergia" is its icon too (filled in wine once marked, its words its name and
  tip), as on a take-out's bar, so the table's name is never cut. Today:
  `order/TableNoteSheet.tsx`, `order/useTableNote.ts`, `floor/TileNote.tsx`.
- **Occupied table: one tap opens the order.** The floor tile already shows what the old sheet
  showed (amount, time, unsent count, waiter), so the preview sheet goes. A table with more than
  one open order still asks which (rare).
- Today: `floor/FloorSheet.tsx` (the free-table sheet is gone, #1134; the occupied-table sheet and
  its "Seguir pedido" step are gone for tables, #1166; the sheet remains for a table with several
  orders and for orders with no table); `order/GuestChips.tsx`.
- **Apartar / Fuera de servicio (design addition, #1923, proposed, recommended default
  "apartar-mesa"; waiter loop r75):** a free table's card has the "⋯" the occupied cards have
  (a long press does the same). Its sheet offers **Apartar** to anyone who sells and **Fuera de
  servicio** / **Volver a servicio** only to a person with `pos.void` (the floor's manager); a
  held table offers **Quitar apartado** instead of Apartar, and a table out of service offers
  no Apartar. **Apartar** shows "A nombre de" (an optional name, 24 characters) and the next
  half hours as chips plus **Sin hora**: the chip tap saves (3 taps: ⋯, Apartar, 21:00; typing
  the name before is optional). The card then reads **Apartada** with "21:00 · García" under the
  label; out of service it is grey with **Fuera de servicio**. Neither counts as a free table.
  Tapping a held card asks "Mesa 7 está apartada para las 21:00 (García). ¿Sentar aquí de todos
  modos?" (**Sentar** / **Cancelar**); Sentar opens the order as row 1 does and takes the hold
  off (one tap more than a free table, a written exception to principle 2 that protects a
  reservation). A card out of service asks "Mesa 7 está fuera de servicio. ¿Sentar aquí de todos
  modos?" and stays out of service. Opening a table to hold it, which left an "Abierta $0.00"
  table, is no longer needed. Rules: `docs/decisions/pos-sync.md` entry "A free table is held
  for a reservation or put out of service", contract section 5.22. A reservations book is v1.1.
- **Para llevar / Venta rápida:** one tap on the floor's top buttons opens an order with no
  table, as today.
- **Pedido C-6 (design addition, TM-1907, proposed, recommended default (waiter loop r71)):** an
  order with no table is called by a short number, taken from its folio with the zeros dropped
  and the device's prefix and dash kept ("C-0006" is **Pedido C-6**; the prefix keeps two tablets
  from giving the same number). **Cobrado** shows it first, big, with "Dile este número al
  cliente.", and stays until **Listo** (no auto-leave); the Cocina and Barra ticket, the Listas
  panel and the recall notices head with it ("Pedido C-6", or "Pedido C-6 · Luis" when a name was
  given). An exact quick-cash sale with no table takes one **Listo** tap, which it did not before
  (the number must be read). The name stays optional, one tap away on the order's bar as before.
- **Pedido de app (design addition, #1888, proposed, recommended default (waiter loop r64)):**
  on an order with no table, "Nombre del pedido" shows a second chip row, **Apps de reparto**:
  `Rappi · Uber Eats · DiDi Food` after `Barra 1 · Barra 2 · Barra 3`. A tap picks the app (the
  chip stays pressed) and puts "Número del pedido en Rappi (opcional)" in place of the name
  field, keyboard up; **Guardar** (or Enter) names the order "Rappi 4821", or "Rappi" with no
  number (2 taps). The number field keeps letters, digits, spaces, "-" and ".", short enough
  that the payment's reference carries it. A second tap on the pressed chip goes back to a name of her own. The list is the
  same for every location for now; the owner's setting is #1891. Cobrar then opens on the app
  (6.1).
- **Para cuándo (design addition, #1649, proposed, recommended default "para-cuando"; waiter
  loop r18):** a take-out order's bar has one chip beside the name's pencil, **Ahora** by default
  (0 extra taps; on a phone its clock alone), which opens the sheet "¿Para cuándo?" with
  **Ahora**, **15 min**, **30 min**, **45 min** (2 taps with the chip) and **Otra hora** (a time
  field). The chip then reads "Recoge 13:40" ("13:40" on a phone). It is a chip and not a row
  of its own so the menu keeps its rows of dishes (proposed, recommended default
  "chip-en-la-barra"). A later order is sent as usual but held from Cocina until 15 minutes
  before pickup on the server's clock (Cocina lists it under "Programados"; **Mandar ya**, one
  tap there or in the chip's sheet, sends it now); the kitchen ticket prints then with
  "RECOGE 13:40", the floor card says "Recoge 13:40" ("Programado" while held), and named or
  timed take-outs are never behind "Ver todos". Rules: `docs/decisions/pos-sync.md` entry "A
  take-out for later", contract section 5.12.
- **Para llevar, paid before pickup (#1817, approved by ERMO 2026-12-27, waiter loop r49,
  "para-llevar-en-mesas"):** a take-out paid before it is handed over stays in a **Para llevar**
  row near the top of Mesas ("Pagados, por entregar"), not in Cuentas cerradas: one card per
  guest with the name and folio, "Pagado · Transferencia", the kitchen's state (**En cocina N
  min**, then **Listo**) and the amount, and two buttons. **Entregar** (1 tap, no PIN) hands it
  over and moves it to Cuentas cerradas ("Entregada a las 13:52"). **+ Agregar** opens a new bill
  under the same name, paid on its own with no PIN; the paid bill is never reopened, and the card
  then shows both folios, both methods and their sum, and Entregar hands both over. One bag per
  line: the first (Listo first, then the newest) and "Ver todos (N)" for the rest, as "Sin mesa"
  (proposed, recommended default). Paid at the
  counter with nothing left in the kitchen, it is handed over with the payment (proposed,
  recommended default). An unpaid take-out stays in "Sin mesa" as before. Rules:
  `docs/decisions/entries/pos-sync/TM-1817.md`, contract section 5.15.
  Addition (#2168, proposed, recommended default): a bag whose card says "Falta cobrar $120.00"
  (#1988) asks once on Entregar, "Falta cobrar $120.00. ¿Cobrar ahora o entregar sin cobrar?":
  **Cobrar** reopens that bill (a manager's PIN, as any closed bill) and opens Cobrar; **Entregar
  sin cobrar** hands it out and leaves it owing in Cuentas cerradas, in "Ventas por revisar" and
  on the corte ("Cuentas cerradas con saldo", §6.2). A paid or $0.00 bag still goes in one tap.
  Entry: `docs/decisions/entries/pos-sync/TM-2168.md`.

### 5.2 Add dishes (rows 3 to 8)

The tile (DESIGN.md "POS Tiles"): face, name, price; under the face two 48 px buttons,
**+ Extras** and **Nota**, only when the dish has optional groups or for every food dish
(Nota). A badge shows how many are on the order and not sent.

- **Face tap, plain dish:** adds one. An aviso "1 × Taco al pastor en el pedido" with
  **Deshacer** for 5 s; the line appears.
- **Face tap, dish with a required group:** a compact choice sheet anchored to the tile shows
  only the required group(s) as large chips. **The tap on the last required choice adds the
  dish**; there is no "Agregar". With two required groups the sheet shows both and adds when both
  are chosen. Optional groups are not shown here (they are under + Extras). The sheet has no
  quantity row: a second one is the line's `+`. Today `order/ItemSheet.tsx` always shows every
  group and asks for "Agregar" (3 taps).
- **+ Extras:** a sheet with the optional groups; each chip shows its price (`+ $15`). **The
  extra tapped adds the dish with that extra and closes the sheet** (most dishes get one extra).
  The aviso says "Gringa + queso en el pedido" with **Otro extra**, which reopens the sheet on
  that line; a second extra replaces the unsent line (contract rule 5.3.2). Two extras: 4 taps,
  as today.
- **Nota:** the quick notes from the location settings as chips (`Sin cebolla`, `Sin cilantro`,
  `Sin salsa`, `Bien dorado`, `Empacar`, and since #1883 `Porción de niño`, a note only: the
  price does not change; a location's own list still wins), then a text field. **Tapping a chip adds the dish
  with that note.** Typing a note and "Agregar" is the slow path. The note shows in italics
  under the line, as DESIGN.md says.
  **A dish of more than one unit** (a quantity above 1, or "(orden de N)" in its name): the chip
  is for all the units at once and adds the dish with the plain chip text, as on a dish of one
  unit. The notice after the add says "Sin cebolla en 3" and offers "Solo 2 · Solo 1" for 5 s;
  a tap rewrites that unsent line's note to "2 sin cebolla" (TM-2317, proposed, recommended
  default, blind loop r165; it replaces #1865's "¿A cuántos?" row that came before the add). A
  tapped chip stays lit, and one tapped before the required choice (tortilla) is kept: the
  choice then adds the dish with it, so Nota, Maíz, chip or Nota, chip, Maíz are 3 taps.
  **A full note** (TM-2271, ERMO's choice "nota-contador", waiter loop r154; the wording and the
  details are proposed): the dish note stays at 80 characters. From 60 a counter shows ("72/80",
  red at 80). Typing never stops silently: at 80 the field says "Nota llena · sigue en nota de
  mesa" and what was typed or pasted beyond 80 waits; one tap adds it to the table note (§5.1),
  after what it already says, up to that note's 500. "Agregar" waits until it is moved. A take-out
  has no table note: the field says "Nota llena · se quitaron N caracteres". UI only; the server's
  limits do not change.
- **Alergia** (#1547, #1775, proposed, recommended default, waiter loop r39): the Nota sheet's red
  "Alergia" row offers the dish's own allergens, then Cacahuate, Nueces, Mariscos, Trigo/gluten,
  Leche, Huevo, Soya, then what was typed as "Otra" on the table, then "Otra". The kitchen bar
  names the allergen ("ALERGIA: CACAHUATE"). A guest's allergy for the whole table is one mark
  from the order's header ("Alergia" → chips → "Marcar alergia", 3 taps once), shown on every
  dish of the table in the kitchen: 0 taps for the next dishes (a design departure, proposed,
  recommended default (waiter loop r39), for ERMO to decide). On a take-out's bar (named or not)
  "Alergia" is its icon like the bar's other buttons, filled in wine once marked; on a phone it
  goes last, at the end of the name's row when the name has a row of its own, and on a 1024 px
  tablet it is among the buttons, so the name's row stays as tall as the name; under 380 px an
  unnamed take-out's bar has no room for it, so it shows once the take-out has a name (#1805).
- **Required groups come first on every path.** When the dish has a required group, the Extras
  and Nota sheets show that group at the top and add nothing until it is chosen: the note chip
  then adds the dish (row 6 becomes 3 taps for such a dish). No path adds a line without its
  required options.
- **The same option twice** (design addition, waiter loop r70, #1905; proposed, recommended
  default): in a required group that takes more than one ("elige 2"), a second tap on a chosen
  option takes it again, up to the group's max; its mark reads "2" and a "−" beside it takes one
  off. "Dos de pastor y una horchata": the dish, Pastor, Pastor, Horchata = 4 taps. Optional
  groups (the extras) keep a tap on a chosen option taking it off.
- **Weight and open price** still open the full sheet (they must be typed), as today.
- **One more / one less** of an unsent line: the `−` and `+` on the line (1 tap), as today.
- **Repeat a round:** each sent group in the order column has a header "Enviado 14:32" with a
  **Repetir** button: it adds copies of that group's live lines as new unsent lines (new ids,
  `replaces_line_id` null). 1 tap for any round of drinks. The copies take today's menu name,
  price and options (contract §5.3 rule 14, so no `price_changed` hold); sold-out and archived
  dishes are skipped and the aviso says so ("Se repitieron 3; Guacamole está agotado"), with
  **Deshacer** for 5 s, which removes the unsent copies.
- **A dish the owner changes while it is unsent** (design addition, waiter loop r123 and r125,
  TM-2129 and #2135; proposed, recommended default): an unsent line takes the menu's price,
  name and short name as soon as the tablet has the new menu, and again at Enviar; two lines
  that become the same dish join ("3 × Cerveza Corona"). One quiet notice on the order, no tap:
  "Cerveza Corona ahora cuesta $55.00. Se actualizaron 2 líneas sin enviar." A sent line never
  changes. The Cuenta shows one dish of one price as one row under its newest name.
- **Seats** (only if the restaurant turns them on, open question 7): a seat strip
  `Mesa · 1 · 2 · 3 · 4` above the order lines; dishes go to the selected seat. Off by default.
- **Search:** the field above the categories; results replace the tiles. Unchanged.
- **Fuera de menú** (#1930, proposed, recommended default "platillo-libre", waiter loop r78; a
  design addition for ERMO to accept or reject): a search that finds nothing offers, under "Sin
  resultados", **Agregar «quesadillas de flor» fuera de menú** (what was typed). It opens a small
  sheet: the name (already typed, editable), the price in pesos on the number pad (focused), how
  many (1), the station as chips (**Cocina** / **Barra**, Cocina chosen) and **Agregar · $95.00**.
  2 taps plus the price. Up to the location's limit ($300.00 a unit by default) any waiter adds
  it; above it the button asks a manager's PIN (the open price's PIN pad, §5.6's pattern). The
  line reads its name with a **Fuera de menú** tag on the order, in Cocina, on the kitchen ticket
  and on the bill, goes to the station chosen, and the corte lists such dishes apart (name,
  quantity, amount) so the owner can add them to the menu. The restaurant's off-menu item never
  shows as a tile or a search result.
- **Categories:** a single row of 48 px segmented tabs. The first tab is **Lo más pedido**, the
  12 dishes this location sold most in the last 14 days (computed on the device from its
  orders), so the top sellers are 1 tap from any category. It replaces nothing; it is first.
  TM-2248 (proposed, recommended default, waiter loop r146): a dish with no sale in those 14 days
  that has sold today (a new dish, tonight's special) goes in the last places of the tab's 12, before
  the tail of the ranked dishes (at most 3 such dishes; after all of them when fewer than 12
  minus the number of new dishes are ranked), and sold-out dishes sort last and are left out of the tab's count.
  **A big menu (TM-2211, proposed, recommended default, waiter loop r144; the 1024 x 768 rule
  below also proposed, recommended default, 2027-01-01):** a tablet shows every
  tab, wrapped into a second row when they do not fit in one, so any category is 1 tap; a menu
  that needs more than two rows, and every phone, gets one row that scrolls: an arrow at each
  end with more behind it ("Ver categorías anteriores", "Ver más categorías"), a fade at that
  edge, the chosen tab kept whole in view, and **Todas** as the last chip, which opens a sheet
  with every category as a 48 px button (a tap jumps there and closes it). A window 800 px tall
  or less (a 1024 x 768 tablet) has no height for a second row of tabs without costing the menu
  its two whole rows of dishes (ERMO 2026-12-20), so it takes the scrolling row with **Todas**
  (2 taps to any category) from the first tab that does not fit; a taller tablet wraps.

### 5.3 Send to the kitchen (rows 9, 10)

- **"Enviar (3)" sends every unsent line and returns to Mesas.** A toast on Mesas says
  "Mesa 7: enviado a Cocina y Barra" with **Volver a la mesa** for 5 s. This is the "send and
  leave" pattern from section 2. Today `order/Ticket.tsx` stays on the order (2 taps to get back).
- **Send only some:** every unsent line starts checked by a circle at its left. Tapping a circle
  holds that line back, and the button says so in words: "Enviar 2 · 2 se quedan". A stray tap
  is therefore visible on the button the waiter is about to press. The held lines stay unsent and
  the table tile says "2 sin enviar". No contract change: `sent_at` is per line. The phone shows
  the same circles in its order sheet.
- **Design addition, "En espera"** (#1714, 2026-12-27, proposed, recommended default, waiter loop
  r29; replaces the two sentences above on the held lines): a held line is saved with the order
  (`OrderLine.held`, a synced fact), so it stays held when the waiter leaves and reopens the
  table, on another tablet and after a restart. Each held line shows an "En espera" chip and its
  unticked box, a single one too. The button reads "Enviar (2) · 2 en espera" and never sends the
  held lines; with only held lines left it reads "Enviar en espera (2)" and sends them (from
  Mesas: the table, then that button, 2 taps). Leaving asks only about lines not on hold, so a
  table with only held lines asks nothing. The tile says "2 en espera" in the warning colour
  beside any "sin enviar"; once something of the order was sent it adds the age, "2 en espera ·
  12 min", amber when the sent dishes are all Listo, with the chip "Mandar 2 en espera" (§3,
  TM-2169). Every count on the tile and on the buttons counts plates, the sum of
  quantities, never lines ("3 × Taco" is 3 in "sin enviar", "en espera", "listos" and
  "Enviar (N)", #1726, proposed, recommended default "contar-platos"); a dish by weight, or a
  quantity written with decimals such as 0.5 kg, is one plate. The kitchen's "2 de 3 listos" (#1712) counts only dishes already
  sent, so a held main is in neither of its numbers. "Enviar y cobrar" still sends everything. **Cobrar with held
  dishes** (#2170, 2026-12-29, proposed, recommended default, waiter loop r134; replaces "closing a paid bill still
  sends everything" for held dishes): when the payment can close the bill (no other part of a split still owes),
  Cobrar and Cuenta first ask "Hay 2 platillos en espera · $110.00" (the held plates and what they add to the bill),
  with **Enviar y cobrar** (sends them now, then the pay sheet) and **Quitar y cobrar** (takes them off the bill as
  unsent dishes, then the pay sheet); for Cuenta "Enviar y ver cuenta" / "Quitar y ver cuenta". A held dish on a part
  already paid cannot come off: the sheet says "Ya se pagó en parte: no se puede quitar" and offers only Enviar y
  cobrar. "Cobrar sin enviar" is not offered for held dishes; other unsent dishes are said under the title ("Y 1
  platillo sin enviar: ese no se quita") and still go when the bill closes. A part of a split that closes nothing asks
  as before; paying the last part on the pay sheet ("Cobrar el resto") while a dish is held goes back to the question
  first. Closing a paid bill never sends a held dish; the server flags a held dish sent after the close, or left on
  a closed bill (`held_on_closed_bill`). Taps stay at 3 (Cobrar, Quitar y cobrar, Exacto). A
  take-out for later (§"¿Para cuándo?", #1649) is another hold: it delays the kitchen tickets of
  dishes already sent ("Programado"); "En espera" keeps dishes from being sent at all.
- **Leaving with unsent lines** (back, or tapping Mesas in the rail) asks once, in a small sheet:
  "Hay 3 platillos sin enviar" — **Enviar** / **Dejar sin enviar**. This replaces a forgotten
  comanda with one tap.
- **While it prints:** "Enviar" turns into "Imprimiendo en Cocina…" (disabled) until each
  station's printer answers, at most 8 seconds (proposed; a printer on the restaurant's network,
  never the internet).
- **Printer fails** (`offline`, `paper_out`, `cover_open`, no answer at all) or **there is no
  printer** (ERMO decided 2026-12-19, #1130): service never stops. The lines are marked sent
  (kitchen screen and other tablets show them), the order stays open on screen (it does not
  return to Mesas) and a banner says "No se imprimió la comanda de Cocina: <why> Quedó como
  enviada; avísale a cocina a mano." The retry is **Reimprimir comanda** (and the
  other-printer button when the tablet has one). Replaces "the lines stay unsent".
- **Design addition, "Recibe en pantalla"** (TM-2116, 2026-12-29, proposed, recommended default
  "recibe-en-pantalla", waiter loop r119; adds to the bullet above for stations that read on
  screen): a manager turns on "Recibe en pantalla" for a station in Menú › Estaciones (off by
  default; only `catalog.write`, the server checks it; Impresoras says it under that station). A
  send to such a station with no printer on the tablet counts as reached when a Cocina screen
  showing that station was seen by the server less than 2 minutes ago (server time) and the
  tablet is online: no banner, the order returns to Mesas with "Mesa 1: enviado a Cocina" and
  **Volver a la mesa**, as with a printer, and Enviar's second line says "a Cocina" instead of
  "Sin impresora: Cocina". With no screen seen for 2 minutes, offline, or the setting off, the
  bullet above holds unchanged ("avísale a cocina a mano"), so a ticket is never silently lost. A
  printer that fails keeps its banner and Reimprimir whatever the setting. Contract section 5.23.
- **Printer may have printed** (`timeout` after the bytes went out, or the app closed while
  printing; `07-printing.md` §4 `uncertain`): the lines are not marked sent, and a sheet asks
  "¿Salió la comanda de Cocina?" — **Sí, salió** (marks them sent) / **Reimprimir** (a copy
  marked REIMPRESIÓN; when it comes out the lines are marked sent). The kitchen sees at most a
  copy, never a silent duplicate. Because the first may never have come out, the kitchen rule
  is "a REIMPRESIÓN with no original is the order"; the copy's header says so in words
  ("Si no llegó la primera, prepárala").

### 5.4 Bill (row 11)

- **Imprimir cuenta** prints the pre-bill, as today, from the order foot or from the table's actions
  (**⋯** or long press, then Imprimir cuenta: 2 taps from Mesas). The tile turns to "Cuenta
  pedida".
- **Cuenta always opens the bill on screen** (ERMO decided 2026-12-19, #1131): dishes, subtotal,
  IVA, total and the tip suggestions of `tip_presets_pct`, so the waiter turns the tablet to the
  guest. It prints too when a printer is there; with none, or a failure, the sheet says "No se
  imprimió la cuenta: <why> Enséñasela en la pantalla." with **Imprimir otra vez**, and the
  table still reads "Cuenta pedida".
- **A bill that changed** (design addition, #2303 "cuenta-vieja", waiter loop r161, proposed,
  recommended default; ERMO to confirm the wording). Once the bill was shown or printed and the
  total then changes (a dish sent, a void, a discount), the order panel, above the total, says
  "La cuenta de $130.00 ya no vale: ahora $175.00" with one tap, **Enseñar de nuevo**, that does
  what **Cuenta** does (1 tap to the new bill). The table tile keeps "Cuenta pedida", marked
  "· cambió", and the header's count of bills asked keeps it, until a new bill is shown or the
  table is paid. No PIN, money display only. The bill's total rides in the `precheck_printed`
  event's `data.total`, so every tablet sees it; a bill from an older tablet has none and behaves
  as before.
- **Pide factura** (design addition, #1904 "nota-factura", waiter loop r69, proposed, recommended
  default; ERMO to confirm). Until Tamal makes CFDI invoices (#215), the Cuenta sheet and the
  Cobrado sheet end with a quiet secondary button **Pide factura** in place of the old line ("¿Pide
  factura? Aún no se hace desde Tamal..."). It opens **Datos para la factura**: "Se guardan en la
  cuenta. Un gerente hace la factura después.", **RFC** and **Correo** (required, checked as typed:
  "El RFC debe tener 12 o 13 letras y números.", "Revisa el correo."), then optional **Nombre o
  razón social**, **Código postal** and **Régimen fiscal**, and **Guardar**. The generic RFC
  XAXX010101000 is taken with a hint ("Es el RFC genérico de público en general: la factura no le
  sirve para deducir."). It saves on the tablet, offline too, and goes up after the sales. The
  button then reads **Factura pedida** for that check: the RFC and the email are never shown again
  on a screen a waiter can open later, and the tablet forgets them once the server has them.
  1 tap, about 25 characters, 1 tap **Guardar**: 2 taps where it was paper.
- **Facturas pendientes** (the same addition). In **Caja**, whoever may reopen (owner, admin,
  manager) sees a line **Facturas pendientes: 2** while any wait. It opens the list, oldest first:
  "Mesa T1 · A-0012 · $369.75", the RFC, the email and what else the guest gave, "Pidió Ana ·
  14:05", "RFC por revisar" when the server found it malformed, and **Hecha** (1 tap: the row
  leaves). It is read from the server with the manager's PIN session and never kept on the tablet;
  offline it says "No se pudo leer la lista. Revisa la conexión." A cashier, a waiter or support
  never sees the line. A QR on the ticket for the guest to invoice on their own is v1.1.
- **Pide factura after the table closed** (design addition, TM-2322 "factura-cerrada", blind loop
  r167, proposed, recommended default; ERMO to confirm). A guest who remembers the factura at the
  door does not need a reopen: the closed account in **Cuentas cerradas** (its 7 days) shows the
  same **Pide factura** and **Factura pedida** as Cuenta and Cobrado, in its row of buttons, with
  no manager's PIN (it is data only; no amount changes) and no reopen. A reopened bill that is
  paid in full shows it too, under its band. A bill with several checks has one button per check,
  named as Cuenta names them ("Pide factura · Cuenta 2"). The request goes to **Facturas
  pendientes** as before. 2 taps plus typing plus **Guardar**, where it was 7 taps and a PIN.
- **A walkout on the closed bill** (design addition, TM-2342 "se-fue-visible", blind loop r175,
  proposed, recommended default; ERMO to confirm). A bill a guest left without paying (the
  "Se fue sin pagar" of §5.6, with a manager's PIN) says so where a cashier looks for it: its row
  in **Cuentas cerradas** and the closed bill both carry, in the warning red of "Falta cobrar"
  and never the paid style, "Se fue sin pagar · $130.00 sin cobrar · autorizó Marisol" (the
  manager's first name, left out when the tablet does not know it); the closed bill never says
  "Ya está pagada" then. **Pide factura** is hidden on it (nothing was paid to
  invoice); **Pedir lo mismo** and **Reabrir cuenta** stay. Display only: no amount, sync or
  server rule changes.

### 5.5 Split (rows 12, 13)

**Dividir** (order header or table actions) opens one sheet with three ways, the most likely
first:

- **Por asiento** (only when lines have seats): 1 tap, one check per seat.
- **En partes iguales:** chips `2 3 4 5 6 · Otro`. **Tapping a number splits** (no "Dividir"
  button). Leftover centavos go to the first parts (T8).
- **Por platillo:** today's flow (each dish taps to a check), with "Dividir" at the end, since it
  needs many taps anyway.

All three write the split as one action (contract 5.3.5). Once any payment exists the split is
fixed, as today; the checks not paid yet can still be joined to split equally from Cobrar
(§6.1, "Juntar asientos", #1695).

Design addition (#1621, waiter loop r14, proposed, recommended default; not in the approved
design): after two tables are joined, every round and dish says where it came from ("Ronda de
09:58 · de Mesa 2", "De Mesa 2" under the dish; what was asked for after the join reads
"Compartido"), and the sheet starts with **Por mesa de origen**: 1 tap, one check per table
("Mesa 1 · Mesa 2" under it; with dishes added after the join "· lo compartido se divide entre
las mesas": every check shares them in equal parts, #1625),
the checks named "Mesa 1" and "Mesa 2" on the strip and in Cobrar. A table leaving early pays its
own dishes in 2 taps from the order (Dividir cuenta, Por mesa de origen). Read from the join's
own facts (`lineOrigins.ts`), so nothing new is stored.

Design addition (#1737 "cuenta-activa", waiter loop r34, proposed, recommended default; not in
the approved design): once a table is split **por platillo**, the checks on the Cuentas strip
are buttons. The current check is lit (filled, like a chosen chip): Cuenta 1 after the split, or
the one the waiter tapped, and every dish added (a "Repetir" too) goes there until he taps another (**1 tap** to
switch; was about 6 taps per dish through "Cambiar división"). With seats on, a seat chip picks
the check its seat's dishes are on. The notice leads with where it went ("Cuenta 2 · 1 × Cerveza
Corona") and each line names its check ("Cuenta 2" under the dish). A dish already added
moves with **"Pasar a Cuenta 2"** in the selected line's row of actions (§5.6): tap the line,
tap it, **2 taps**. A check with a cobro is never the current one, and a dish on it never
moves ("Ese platillo está en una cuenta que ya tiene un cobro, así que se queda ahí."). A split
by seat or in equal parts has no current check. Nothing new is stored: the current check is the
tablet's choice for the next dish, and a move is the dish's check fact (`activeCheck.ts`).

Design addition (#2018, waiter loop r103, proposed, recommended default; it relaxes "once any
payment exists the split is fixed" above): after a check is paid in full, **"Cambiar división"**
still opens the sheet, on **Por platillo** only, with "Lo ya cobrado se queda como está: reparte
lo que falta entre las cuentas sin cobro." The paid check keeps its number, dishes and total: its
dishes read "Cuenta 1 · ya cobrada" with no chips, and its chip is disabled on every other dish.
The rest regroup as before (a family of three onto one check, a dish shared with "Compartir");
checks left empty after the last kept one drop by themselves. Equal parts, Por asiento and
"Volver a una cuenta" stay fixed, and a check paid in part blocks it ("La Cuenta 2 tiene un cobro
a medias: termina de cobrarla y luego cambia la división."). A dish added with no seat ("Mesa"
on the seat strip, or **"Al centro"**, first on the Cuentas strip of a split by dish) is shared by
every check with no cobro, never put whole on one; the notice reads "Entre 4 cuentas · 1 × Flan".
Leftover centavos of a shared dish go to the first check (T8). Nothing new is stored
(`regroup.ts`, contract 5.3.5).

### 5.6 Discount, courtesy, void (rows 14 to 16)

Tapping a line opens its row of actions in place (no sheet): `− +` (unsent), **Nota**,
**Descuento**, **Quitar** (unsent) or **Anular** (sent).

- **Descuento** opens a sheet: `10 % · 15 % · 20 % · Otro · Cortesía` (the percentages come
  from settings; Cortesía sets the line to $0.00), then the reasons from
  `settings.discount_reasons` as chips. **When the person may discount (`pos.discount`), the
  reason tap applies it** (2 taps). Otherwise the PIN pad appears in the same sheet, already
  saying "Gerente: escribe tu PIN para autorizar 10 % en Gringa", and **the last digit applies
  it**.
- **Cortesía on a line of 2 or more** (addition, proposed, recommended default
  "cortesia-por-plato", #1744, waiter loop r35, 2026-12-27): Cortesía asks **"¿Cuántos?"** with a
  stepper (`Uno menos · 1 de 2 · Uno más`) that **starts at 1**, and the preview says the new bill,
  "Cortesía en 1 de 2 · −$65.00 · la cuenta queda en $95.00". Only those units go to $0.00, as a
  courtesy (never an amount discount); the line reads **"1 cortesía"** and the bill prints
  "Cortesía 1 de 2". The usual case, one of two, adds no tap; each further unit is one "Uno más",
  and all of them is the whole-line courtesy. A line of one, or sold by weight, shows no stepper:
  Cortesía sets it to $0.00 as before. Reasons and PIN work as above. A dish already paid, or on a
  closed bill, says why in words and points to **Devolver un platillo**.
- **Who approves.** With one approver on file, no picker, as today. With more, the picker stays
  (today's `order/useManagerPin.ts`), with the last approver first, until the location meets
  open question 10's rule: **every approver's PIN has the same length and no two are equal**,
  enforced when a PIN is set. Only then does the device find the manager from the PIN alone; the
  pad knows when the PIN is complete and the match is unique. A wrong PIN says so and clears
  the digits; five wrong in a row lock the pad for a minute, since checking N approvers makes a
  guess N times likelier.
- **Anular** (a sent dish): reasons as chips, then `¿Ya se preparó? Sí (merma) / No`, then the
  PIN. Tap the line, Anular, reason, prepared: 4 + PIN (+1 with the picker). The trail is
  today's (who, who allowed, why, prepared). Built in #1216: no picker with one approver or with
  approvers whose PINs share a length (the PIN says who); a person who holds `pos.void` asks for
  no PIN, the second answer voids and the trail names only them.
  **"Se acabó" also takes the dish off sale** (design addition, proposed, recommended default,
  waiter loop r170, TM-2330): the reason "Se acabó" shows one chip under the reasons, **"Y marcar
  agotado"**, on by default, unless the dish is already agotado on this tablet (its mark stays as
  it is; a mark another tablet made and this one has not pulled yet is #2334) or is the off-menu
  item, or no approver on file may mark a dish sold out (`pos.sold_out`). With it on, the one manager's PIN typed for the void also marks the dish
  agotado "Por hoy" (5.11): one typing, two proofs, the void's and the mark's, both naming that
  manager at the same moment, each checked by the server on its own. The order says "Gringa de
  pastor anulado y agotado." and every tablet greys the dish at its next pull. A waiter: Anular,
  "Se acabó", "No", PIN = 3 taps + PIN, as a void was (was 12 with a second PIN on the menu card).
  **How decision D4 applies:** a dish is never marked agotado from the POS without a manager's
  PIN typed for it, so a manager at the screen, who voids alone, types her PIN while the chip is
  on (3 taps + PIN, was 8); untick it and her void is as before, no PIN. The PIN signs only this
  void and this mark, at that moment: no other action and nothing later reuses it, so the notice
  has no "Deshacer" (the menu card's "Hay de nuevo", with a PIN, puts it back).
- **Cambiar on a dish with a discount** (proposed, recommended default, waiter loop r120, TM-2117;
  revises decision 4 of "Discounts and courtesies"): the sheet opens with "Tiene 20 % de descuento
  (Promoción)" at the top and keeps what the waiter picks. A note, a seat or an extra of the same
  price saves with no PIN and the discount as it was. A new price (Maíz instead of Harina, one more)
  turns Guardar into **Pedir PIN de gerente** and the pad opens in the same sheet: the PIN keeps the
  same percent and reason on the new price (20 % of $65.00 = $13.00). Cambiar, Maíz, Guardar, PIN =
  3 taps + PIN, one PIN; Cancelar leaves the dish and its discount as they were. A person who may
  discount saves on their own name, no PIN.
- **Descuento a la cuenta** (whole check) sits in the order foot's **⋯** menu; same sheet.
  **A percent a manager's PIN allows is capped at the pesos shown** (design addition, proposed,
  recommended default "tope-descuento", waiter loop r118, TM-2111, 2026-12-29): the PIN sheet's
  preview says the pesos and that they are on the bill as it is now, **"50 % = $45.00 sobre lo
  pedido ahora · quedaría en $45.00"**, and the manager signs those pesos. A dish rung later never
  takes the discount past them: the foot keeps **"Descuento −$45.00"** (the discount is always
  said in pesos there) and adds **"Descuento hasta $45.00 · Pedir PIN para ampliar"**. That one
  tap opens the same sheet with the percent and the reason already chosen, so the manager's PIN
  is the only step left, and the discount is given again at what the percent is worth now
  ("50 % = $150.00 sobre lo pedido ahora"). A dish taken off lowers the discount under the cap.
  A person who holds `pos.discount` gives a percent on their own name with no cap, and it grows
  with the bill, as before. An amount off the bill never grows. The manager's PIN that allows a
  join into the bill (#2001) widens the cap by the percent of the dishes that come in, as the
  join sheet says, never by dishes the cap held back. The server holds the cap too:
  a sale whose discount went past it is stored, never refused, and flagged for the manager.
  **Only the food or only the drinks** (design addition, ERMO's choice "descuento-grupo", waiter
  loop r155, TM-2277, 2027-01-01): for a percent the sheet adds a chip row **"Todo · Solo comida ·
  Solo bebidas"**, Todo chosen. A group takes the percent of its dishes alone, by the menu's own
  kind of each dish (a dish marked drink is a drink, everything else is food), and the preview and
  the PIN sheet say that group's pesos: on $205.00 with $45.00 of drinks, 20 % "Solo comida" is
  $32.00 ("quedaría en $173.00"), and the foot says the group. The manager's PIN signs the group
  and its pesos (the cap above holds the group too); a dish of the other group rung later never
  takes it. A food coupon is then 8 touches with one PIN, where it was 9 touches and one PIN per
  dish. No coupon code field.
- **Several dishes at once** (design addition, ERMO's choice "descuento-grupo", TM-2277,
  2027-01-01): a dish's **Descuento** sheet lists the other dishes of the bill as **"También a"**
  chips; tick them (the sheet's title says "Descuento en 2 platillos" and the preview "2 platillos
  · −$32.00") and pick the percent and reason once: one sheet, one reason, **one manager's PIN**
  for all of them (the ticket's own checkboxes stay for Enviar and Dividir). Each dish still gets its own
  discount (its own line on the bill, its own trail "Lo dio Ana · Autorizó Marisol"), so a refund,
  a split and the corte stay per dish. A dish that cannot take it (voided, paid) is left out and
  the sheet says so; Cortesía with "¿Cuántos?" stays one dish at a time.
- **Se fue sin pagar** (design addition, proposed, recommended default "fuga-gerente", waiter
  loop r98, #1994): in the same **⋯** menu while the bill owes money and something was sent or
  paid. The sheet shows "Falta por cobrar" and what was already paid ("se queda como venta"), an
  optional note and the manager's PIN, asked every time: ⋯, Se fue sin pagar, PIN = 2 + PIN
  (+1 with the picker). The bill closes; what was paid stays a sale, the rest is listed apart on
  the corte ("Se fueron sin pagar: N · $X", with table, waiter and who allowed it) and Ventas de
  hoy, the dishes count as cooked, and nothing is ever charged to the waiter. Entry in
  `docs/decisions/pos-sync.md`.
- **Rehacer** (a sent dish; design addition, proposed, recommended default "rehacer-libre",
  waiter loop r10, #1597): the first action on a sent dish, before Descuento and Anular. A sheet
  "Rehacer Gringa" says "Se manda otra vez a cocina. El precio no cambia.", offers the dish's
  quick-note chips ("Sin cebolla") and "Otra indicación", an optional "¿Por qué?" (Lo pidió el
  cliente, Salió mal, Se cayó) and **Enviar a cocina**: Rehacer, chip, Enviar = 3 taps, no PIN.
  The kitchen gets a ticket marked **REHACER** for that dish with "CAMBIO: SIN CEBOLLA" (paper,
  through the normal send path, so its allergy prints, and Cocina). The bill does not change; a
  paid check stays paid. The remake is a fact (who, when, what changed, why) and the corte shows
  "Rehechos (n), costo" from the dish's recipe cost ("n sin costo registrado" without one). A
  change of a priced extra is never a Rehacer: typing "Sin aguacate" for an extra the guest pays
  for points to **Cambiar extras** instead of sending, and the sheet always offers the way there
  ("¿Quitó o agregó un extra? Usa Cambiar extras: el precio sí cambia.").
- **Cambiar extras** (design addition, proposed, recommended default "cambiar-extras", waiter
  loop r53, #1831): beside Rehacer on a sent dish with extras on the menu. Tap the dish, "Cambiar
  extras", tick or untick, **Enviar cambio** = about 4 taps. The extras sheet opens with the
  dish's extras ticked; its button says what the bill does ("Enviar cambio · −$20.00"). The bill
  takes the new price at once. A lower price asks a manager's PIN (the same rule and permission as
  Anular; a person who may void is not asked); a higher or equal one asks nothing. The kitchen
  keeps the dish on the same ticket with its first time, marked "CAMBIO: sin aguacate"; paper
  prints a ticket that replaces the earlier one. A dish already made goes out as a REHACER with
  the change. The corte counts it as a cancellation only for what the price went down by. A dish
  sold by weight or with a discount stays Anular plus a new dish.
  **Replaces a ticket still open** (design addition, proposed, recommended default "reemplazar",
  waiter loop r22, #1673): when the dish's ticket is still open in Cocina (not marked Listo, or
  brought back with "Volver a cocina"), the REHACER replaces it instead of adding a second dish.
  The old dish shows struck with "REEMPLAZADO · ver REHACER"; once nothing else of its ticket is
  left to cook, the ticket leaves the pending list and shows struck on "Listas" (5.10) for 15
  minutes, with no "Volver a cocina". The REHACER says "REEMPLAZA al anterior" under its header,
  on screen and on paper, then the change. A second Rehacer replaces the first REHACER while that
  one is open. A REHACER that replaces keeps the age and the place of the ticket it replaces
  ("hace 7 min", oldest first; #1896, proposed). After the dish's Listo (or once served) it is a REHACER of its own, as above. The
  waiter's taps do not change; the corte counts every remake once either way. The order of the
  facts decides (a Listo the kitchen tapped before it saw the remake keeps the dish cooked), never
  a tablet's clock. The table's tile reads the replaced dish ready once its REHACER has its Listo.
  A REHACER of its own (after the Listo, or once served) brings **En cocina** back on the tile,
  counting from the Rehacer, until its Listo; then "Lista para servir" serves it (#1605, proposed).

### 5.7 Move, join, hand over (rows 17 to 19)

From Mesas, long press (or **⋯**) on the table:

- **Cambiar de mesa:** the floor enters a pick mode (free tables lift, occupied ones dim, a bar
  says "Toca la mesa nueva para Mesa 7" with **Cancelar**). **Tapping a free table moves the
  order**; a toast offers **Deshacer** for 5 s. Occupied tables are dimmed and do nothing in
  this mode, so a slip never joins two tables.
- **Unir con otra mesa:** a separate pick mode where only the tables that may be joined lift;
  tapping one asks "¿Unir Mesa 7 con Mesa 12? No se puede deshacer." — **Unir** / **Cancelar**,
  because a join has no undo (4 taps, or the PIN pad replaces "Unir" when dishes were already
  sent; the last digit joins). Today's `TransferSheet.tsx` rules (paid, split by dish or
  discounted orders cannot be joined) show on each target tile in this mode ("Ya tiene un
  pago"), since they depend on the target. When the order itself cannot be joined, the menu
  line is greyed with the reason.
  **A target with a percentage or a courtesy on the whole bill** (addition, #2001, proposed,
  recommended default "unir-con-descuento"): the discount would also cover the dishes that come
  in, so the join is a discount, as in 5.6 (an amount off the bill never grows: no PIN). A person who may discount joins with no extra tap; anyone else gets the PIN
  pad in place of "Unir", saying "La cuenta que elegiste tiene un descuento sobre toda la cuenta y
  también se aplicará a los platillos que pasan: un gerente debe autorizarlo con su PIN.", with
  "Toda la cuenta: 10 %" in what the manager signs; the last digit joins. Entry in
  `docs/decisions/pos-sync.md`.
- **Cambiar mesero:** the list of people on shift as large name buttons; **tapping a name hands
  it over**, with Deshacer.
- Undo is a new fact (another move or hand-over with its own `changed_at`), so it works offline
  and merges like any other change. A join is undone only by a manager (it voids and copies
  lines, contract 5.3.17), so a join has no Deshacer and says so in its toast.
- **Pasar todas sus mesas** (design addition, #1718, waiter loop r30, proposed, recommended
  default "pasar-todas"; not in the approved design, ERMO to accept or reject): at shift change
  a table's actions offer **Pasar todas sus mesas a…** ("Pasar todas mis mesas a…" to the
  waiter herself) to a manager or the waiter herself when that waiter holds two or more open
  orders; the row names them ("Ana: Mesa 1, Mesa 2 y Mesa 4"). Its tap shows the names; **tapping
  a name hands every one over**, toast "3 mesas pasaron a Beto." with Deshacer. 3 taps for any
  number of tables (Toast and PoloTab move all of one server's checks at once). Each order gets
  its own hand-over, so the server's check of each (#1602) is unchanged. Inside the order,
  "Cambiar mesero" hands over at the tap on the name, as this section says (no "Pasar a …"
  button). Leaving a table whose only unsent dishes another waiter added, on a table one does not
  hold, asks nothing (5.3): they stay for whoever holds the table. Entry in
  `docs/decisions/pos-sync.md`.
- **Whose the tips are** (wording addition, #1806, waiter loop r45, "propina-quien-cobra",
  approved by ERMO 2026-12-27): a tip is of whoever holds the table when the
  guest pays, so a tip paid before a hand-over stays with the earlier waiter. Every hand-over's
  names (one table or "Pasar todas sus mesas a…", from Mesas, the order or Mi turno) have one
  line above them: "Las propinas ya cobradas no cambian de dueño; las que se cobren desde ahora
  serán de quien elijas."; the toast adds "Las propinas que se cobren desde ahora serán de Pepe.".
  A hand-over the server will not count (a third waiter's, #1602) says the tips stay with who
  held the table, and what to do instead.
  Mi turno (5.9) lists "Mesas que ya no atiendes", each "Mesa 2 · propina: Pepe". No tap added.
  The rail's **Mesas** while an order is open goes back to Mesas as "Volver a las mesas" does
  (round 45 nit). Entry in `docs/decisions/pos-sync.md`.

- **A joined table stays occupied** (design addition, #1830, waiter loop r52, proposed,
  recommended default "mesa-unida"; not in the approved design, ERMO to accept or reject): after
  a join, the table whose bill went away is not "Libre". Its tile is the occupied style with the
  line "Unida a Mesa 5", and one tap opens Mesa 5's order (never an empty one); it is no free
  table in "Cambiar de mesa". The table that took it in reads "Mesa 5 + 6". Both go back to plain
  when that bill closes (a join has no undo, so no "Separar"; "Por mesa de origen" leaves the
  join, the check of Mesa 6 being still open). An order another tablet opened on the joined table
  before it heard of the join is stored and flagged for a manager: its tile adds "Mesa unida a
  Mesa 5 · revisar", and the table's ⋯ moves or joins it. Entry in `docs/decisions/pos-sync.md`.

- **A table with a payment joins too** (design addition, #1996, waiter loop r99, proposed,
  recommended default "unir-con-cobros"; not in the approved design, ERMO to accept or reject):
  the paid rule stays (a bill with a payment is never folded away), so when the table on screen
  has one, the bill picked joins into it instead: same taps, same PIN rules, "Esta cuenta ya tiene
  cobros y se queda: …" above the list. A bill that has a payment too reads "Ya tiene un pago" on
  its chip, greyed. No message sends anyone to "un gerente". Entry in `docs/decisions/pos-sync.md`.

### 5.8 Reprint (rows 24, 25)

- **Receipt of a closed check:** Mesas, Cuentas cerradas, the check's **Reimprimir recibo**
  (2 taps). Unchanged.
- **Closed bill, "Pedir lo mismo"** (TM-1844, waiter loop r56, proposed, recommended default;
  ERMO did not answer): a regular's last order. **Cuentas cerradas** keeps **7 days** (was 12
  hours), each card says the day when it is not today, and a search box ("Buscar por mesa,
  mesero o total") narrows it. #1983 (waiter loop r93, proposed, recommended default): the
  heading counts every bill of the 7 days ("150 cuentas · últimos 7 días"), the list draws the
  newest 30 with "Se muestran 30 de 150." and **Ver 30 más** draws the next 30, so every bill is
  reachable without a search; a search reads the whole week, never only the drawn page. The closed bill has a primary **Pedir lo mismo** (for anyone who
  may sell, no PIN): it asks **¿En qué mesa?** with the free tables and "Sin mesa (para llevar)";
  one tap on a table copies every live dish, with its extras, notes and seat, into a new
  **unsent** order on that table, which opens ready to edit and send: bill, button, table = 3
  taps from Mesas (the card, the button, the table; 2 inside the bill). Prices are today's menu; a dish sold out or gone is
  skipped with "No se copió: Pozole (agotado)." (or "ya no está en el menú"); if nothing can be
  copied no order is opened and the sheet says so. Guest names and history stay with the
  planned guest-profile work (roadmap v1.1+). Entry `docs/decisions/entries/pos-sync/TM-1844.md`.
- **Kitchen ticket:** in the order, the sent group's header has **⋯**, **Reimprimir comanda**
  (a copy marked REIMPRESIÓN that goes through the queue, `07-printing.md` section 4). 2 taps
  from inside the order.

### 5.9 Waiter's shift (row 27)

**Mi turno** (rail, under the person's name) is read-only (its figures cannot be edited): my open tables (with **Cambiar
mesero** on each, so a waiter who leaves hands them over in 2 taps each), my sales today, my
tips by method, and a line saying what is still on this device only. Built from the orders on
the device; when online it adds what other devices did. **Bloquear** locks at once, with no
question, even with open tables (TM-2046, proposed, recommended default, waiter loop r107; it
revises #1245): the tables stay the person's, and the same person's PIN returns to the screen
they left (the open order, an unsent draft intact), as after an idle lock; another person lands
on Mesas. The hand-over reminder (`shift.handOverFirst`) is a one-line note on Mi turno above the
open tables, never a blocking sheet.

Addition (TM-2100, waiter loop r114, proposed, recommended default "entregaste"). Where waiters
collect cash, the yellow ENTREGA card goes once the cashier taps **Recibir**, but Mi turno keeps a
quiet read-only line per receipt of today: "Entregaste $170.00 a Beto a las 12:00 p. m." (amount
received, the cashier's first name, the time of the receipt). Several hand-ins are several lines.
No new tap; a receipt the cashier corrects changes the line (a correction to nothing removes it).

### 5.10 Cocina: Listo, Deshacer and Listas

Design addition (#1658, waiter loop r20, proposed, recommended default; not in the approved
design, which has only the 5-second **Deshacer** after **Listo** and no Cocina section). Beside the
station chips, a chip **Listas** with the count ("Listas 3") opens, in place of the pending tickets,
the station's tickets marked **Listo** in the last 15 minutes, newest first, greyed, each with
"lista hace 2 min", its dishes and a big **Volver a cocina**. That tap puts the ticket back among the
pending ones in its place by send time (not at the bottom), closes Listas and says "Mesa 2: vuelve a
cocina." for 5 seconds: a ticket marked Listo by mistake comes back in 2 taps (Listas, Volver a
cocina) after the Deshacer is gone. The table's tile drops "Lista para servir" and a take-out card
drops its ready mark; a dish the waiter already marked served stays served. Only a person with
`pos.kitchen` may tap it (the server flags anybody else's). **Ver pendientes** or the chip again
closes Listas without a change. It works offline like Listo (a new fact, `kitchen_recalled`).

Change (#1712, waiter loop r28, proposed, recommended default "listo-por-platillo"; the design had
one **Listo** per ticket; courses stay out of the MVP). Each dish of a ticket is a button at least
48 px tall: one tap marks it done (a check, the name struck and grey, **Deshacer** on it), one more
takes it back; it saves at once. **Listo** stays for the whole ticket and, once some dishes are
done, reads "Listo lo que falta (1)". The last dish still to make is the ticket's **Listo**: the
ticket goes to Listas with the 5-second "Mesa 1 lista / Deshacer". A dish under "NO PREPARAR" or
replaced by a REHACER is not tappable. On Listas, **Volver a cocina** takes the whole ticket back;
a row with two or more dishes done shows each as a button with **Volver**, which sends only that
dish back (2 taps). The table's tile says "2 de 3 listos" (plates) in the ready pill while some,
not all, dishes are done; **Lista para servir** only once all are. A dish marked done counts as
Listo for that dish in Rehacer's replace-or-separate rule (§5.6). Options, seat and the age read
18 px in ink.

Addition (#1811, waiter loop r47, approved by ERMO 2026-12-27, "pasar-a-estacion"). A dish whose
menu slip sends it to the wrong station (a beer on Cocina) is moved in 2 taps: a long press on the
dish (or a right click) opens a row under it, "Pasar a…", with one big button per other station
("Barra") and **Cancelar**; the tap on the station moves it at once and says "Cerveza Victoria pasó
a Barra." with **Deshacer** for 5 seconds. The dish leaves this ticket and shows on the other
station's screen as its own ticket, tagged "Pasó de Cocina", aged from when it was first sent, with
its note and allergy; its paper prints there ("PASÓ DE COCINA") once the 5 seconds are over (a
Deshacer prints nothing). The waiter's order reads "Enviado 17:14 · En Barra"; a **Rehacer** of it
goes to Barra. A dish already done is not moved: the long press says "Ya está hecho, no se puede
pasar. Toca Deshacer en el platillo y luego pásalo." Only a person with `pos.kitchen` moves dishes,
and only to a station of the location (the server checks both). A combo with parts at
other stations is not moved. Fixing the menu slip from here ("¿Siempre a Barra?") is #1818.
On a row of the same dish grouped by #1924 ("2 Cerveza Victoria", two lines), "Pasar a…" names
and moves one plate ("Pasar 1 Cerveza Victoria a Barra"); the row then reads "1 Cerveza Victoria"
and a second long press moves the other (moving the whole row at once is #2167).

Change (TM-2335, #1811 above, waiter loop r172, proposed, recommended default "pasar-visible"). The
long press alone was invisible, and the tap a cook tries instead marks the dish done. Each dish row
on a Cocina or Barra ticket now also shows a small round **Pasar a…** button (two arrows, 44 px,
outlined, named "Pasar a…: 1 Cerveza Victoria") at the right end of the row, inside the row's own
height, so it adds no height of its own; the dish's lines stop 40 px short of it (a long name or
option wraps sooner, on a phone too: accepted). It opens the same row as
the long press ("Pasar a…", one button per other station, **Cancelar**). The row's main tap still
marks the dish done and the long press stays as the shortcut. The button shows only while the dish
can move: not done, not cancelled, not a combo, and the location has another station.

Change (#1924, waiter loop r76, proposed, recommended default "comanda-grande"). A ticket with
more than 4 dish rows takes two columns of the wall with its dishes in two columns, so the whole
ticket and **Listo** fit a 1024x768 tablet; **Listo** sticks to the bottom of the screen. Dish
names read 26 px (the count 30 px). The same dish is one row with its count ("2 Pastor"); one tap
marks all its plates.

Change (#2004, waiter loop r102, proposed, recommended default "cocina-agrupa"). The same dish
with the same options, note and allergy is one row across seats too, in the order of its first
line: a table of 12 reads "9 × Gringa" and "3 × Gringa" with its note "SIN CEBOLLA" under it,
not 12 rows in rung order. A whole count reads "9 × ". A row of two seats or more lists them in
order under it, as buttons (48 px) after "Asientos" ("Mesa" for a dish with no seat): one tap on a
seat marks that seat's plate done or takes it back, as the dish's own button did; the row's tap
marks every plate still to make (its spoken name counts them: "Hecho: 2 Gringa") or, all done,
takes them all back. Such a row stays one row while some of its plates are done, the seat buttons
showing which; a row with no seat buttons puts its done plates on a row of their own, as before.
Each line keeps its own state (only the view groups). A row of one seat keeps "Asiento 3" as
text. The waiter's order and Cuenta by seat are #2014.

Addition (#1883, proposed, recommended default "nota-de-mesa"): a ticket of a table with a note
(§5.1 "Nota de mesa") shows "Nota de mesa: Silla para bebé" in bold on a quiet band under its
head, above the dishes; the printed ticket has it under the table, before the folio.

Addition (TM-2108, waiter loop r117, proposed, recommended default; ERMO did not answer): the cook's
**Listo** is also told to the waiter, not only shown on the Mesas tile. While a dish of one of her
own tables is marked Listo (by Cocina or Barra) and not served, a quiet line "Mesa 4 lista · Ver
mesa" shows on whatever screen she is on (several tables: "2 mesas listas · Ver mesas"); one tap
opens the table. It goes away when the dish is served or after she opens that table. The Mesas
button carries a dot while any of her dishes is ready. A short chime and a vibration go with each
new arrival, on by default, with a switch "Avisar con sonido y vibración" in Mi turno kept on the
device. Never other waiters' tables; the line is thin, never a modal, takes no focus and covers no
order button (on a phone it takes the header strip).

Addition (TM-2309, blind loop r163, proposed, recommended default; ERMO did not answer). A bag the
cook marked Listo says how long it has sat on the pass: the "Lista para entregar" pill on its
"Sin mesa" card reads "Lista hace 6 min" (from the last dish's Listo; "Lista hace 0 min" at the
start) and turns amber, the tiles' warning wash, from **10 minutes** (proposed threshold); a screen
reader hears "Lista hace 25 minutos, se enfría". The ready cards sort the oldest Listo first. A
table tile's "Lista para servir" chip does the same from its first minute ("Lista hace 12 min",
amber from 10; in the first minute it keeps its words, so the chip keeps its width) and one tap on
it still serves. The age counts from the time the `kitchen_ready` facts record, stamped on the
server's clock, never this tablet's clock alone; a tablet with a wrong clock keeps the existing
wrong-clock banner. Display only: no tap, no sync, no permission and no money change.

### 5.11 Cocina: Agotar and Agotados

Design addition (#1664, waiter loop r21, proposed, recommended default "cocina-agota"; not in the
approved design, which puts "Marcar agotado" on the menu card only, with a manager's PIN). The cook
knows first when a dish runs out, so Cocina gets a chip **Agotar** at the right of the bar. It
opens "Agotar un platillo": a search ("Buscar platillo") and the categories of today's menu, the
dishes as big buttons (a sold-out one is grey, "Agotado"). One tap on the dish marks it sold out
and closes the sheet: 2 taps, no PIN, because the person at the screen holds `pos.sold_out` (the
kitchen role, and owner, admin and manager) and her own PIN session stands behind the mark. A
toast says "Gringa de pastor quedó agotado." with **Deshacer** for 5 seconds. While any dish is
sold out a wine chip **Agotados 2** sits beside it; it lists them, each with a big **Hay de
nuevo**: 2 taps back. It is the same fact as the menu card's mark (its own clock, the same server
rule), so every waiter's tablet shows it at its next pull: the tile goes grey and an unsent line
wears "Agotado" (5.2, section 9). A waiter or cashier on Cocina sees no Agotar (no `pos.sold_out`):
they still mark from the menu card with a manager's PIN (decision D4), or, for a sent dish voided
with "Se acabó", with the void's own manager's PIN ("Y marcar agotado", 5.6, TM-2330).

**Por hoy** (#1728, waiter loop r32, proposed, recommended default "agotado-por-hoy"; design
addition). A dish that ran out tonight is usually back tomorrow, so "Agotar un platillo" asks
**¿Hasta cuándo?** above the search with **Por hoy** already chosen and **Hasta que lo quite**
beside it: marking stays 2 taps, a dish out for days is 3. "Por hoy" is for sale again by itself
at the start of the next business day (the location's cutoff, the corte's boundary, 5:00 in the
demo), on every tablet, with no tap. Each **Agotados** row says under the dish who marked it,
when and for how long: "Toño · 21:04 · por hoy" (a mark of another day names it: "24 dic 21:04 ·
hasta que lo quiten"), and the list's subtitle says the "por hoy" ones come back at 5:00. The menu
card's mark (manager's PIN) is "Por hoy" with no extra question.

**Agotar varios** (#1877, waiter loop r61, proposed, recommended default "agotar-varios"; design
addition, changes the one-tap mark above). When an ingredient runs out, several dishes go with it
(aguacate: guacamole, a tostada, a torta), and the sheet used to close after each. Now a tap on a
dish **ticks** it (wine outline, tap again to untick) and the sheet stays open; ticks stay across
searches and categories. One button at the foot, **Agotar 3 platillos** ("Agotar 1 platillo"; off
and reading "Elegir los platillos que se acabaron" with none ticked), marks them all with the
chosen "¿Hasta cuándo?"; the toast says "3 platillos quedaron agotados." with **Deshacer** for all.
The search says **Buscar platillo o ingrediente**: it finds a dish by name, then any whose
description names the word ("aguacate"), because no recipe reaches the POS; with 2 or more results
a chip **Elegir los 3** ticks them all. Laura: Agotar, "aguacate", Elegir los 3, Agotar 3 platillos
(4 taps, the search typed once). A single dish is now 3 taps (was 2): the price of the tick. Empty
search: "Ningún platillo ni ingrediente se llama “x”.". Each dish is still its own sold-out fact, so
nothing changes for the waiters' tablets.

**The sheet opens on the screen's own station** (TM-2191, waiter loop r139, proposed, recommended
default; design addition). Agotar opens on the first category that has a dish for the station on
screen (Barra opens on Bebidas, Cocina on Tacos), and on today's first category when the station
has none; the other categories stay one tap away and the search still covers the whole menu.

**Agotar from an alert, and Alertas' "Agotados ahora"** (TM-2289, waiter loop r158, proposed,
recommended default "agotar-desde-alerta"; design addition; Alertas has no screen of its own in
this document yet, so both are written here). In **Negocio > Más > Alertas**, a manager taps
"Queda poco: Aguacate Hass". The window lists **Platillos que lo llevan** (from the alert's recipes,
not from descriptions) and, for whoever holds `pos.sold_out` on a PIN tablet, one button,
**Agotar platillos con Aguacate Hass**. It opens the usual Agotar sheet with only those dishes,
all ticked, "Por hoy" chosen and no search or categories, so it is 3 taps with no typing (alert
row, that button, "Agotar 2 platillos"; was 6 taps and a typed word). The sheet closes and Alertas
says "2 platillos quedaron agotados." A dish already out shows "Agotado" and is not ticked. The
button shows for nobody else (a session without `pos.sold_out`, or the manager's browser, which
holds no local database); the server checks the permission on every mark as it does for Cocina.
Each dish stays its own sold-out fact. The **Agotados ahora** card on Alertas is Cocina's list on a
tablet: "Marisol · 22:21 · por hoy" under each name and, for whoever holds `pos.sold_out`,
**Hay de nuevo** (1 tap, the row leaves); without the permission, and in the manager's browser, it
is text only. A server that does not send the dishes of an alert yet (#2294) shows no button.

**The morning notice** (#1740, proposed, recommended default "agotados-de-ayer"; design
addition). The first time a manager (whoever holds `pos.sold_out`) opens **Mesas** in a business
day and some "por hoy" dish came back, one quiet line sits over the floor (no modal, the tables
stay tappable): "Ayer se agotaron 3 platillos; hoy ya están a la venta. 1 sigue agotado: Pozole."
with **Ver agotados** (1 tap, Cocina with the list open), or **Entendido** when nothing is still
agotado. Said once per tablet and business day (the corte's day, on the server's clock);
waiters and cashiers see nothing.

**A dish already sent** (#1903, waiter loop r68, proposed, recommended default "avisar-meseros";
design addition: dishes already sent were the kitchen's alone). A dish marked agotado while a
table's line of it is sent but not done can no longer come, so every tablet says so at its next
pull, with no tap, from the same sold-out mark (nothing new is synced): on Cocina the dish reads
**AGOTADO** with **Avisar al mesero** under it, which says whose table it is and that the waiter
already sees it ("Ana ya ve “Agotado: Pozole” en Mesa 3, en su tablet."); on Mesas the table's
tile (a take-out's card) gets a red band "Agotado: Pozole"; on the order the line reads
"Agotado: ofrece otra cosa" with **Cambiar** and **Quitar** (section 9). A dish the cook marked
done, or the waiter served, or one of an order no longer open, is never marked, on any screen;
the marks go when the dish is for sale again. "Solo salen 3" is #1913.

### 5.12 Ventas de hoy (manager)

Design addition (#1757, waiter loop r36, proposed, recommended default "ventas-hoy"; not in the
approved design). A manager on the tablet could not see how the day was going without the back
office. The POS rail gets a place **Ventas de hoy** for whoever may reopen (owner, admin, manager;
never a cashier, a waiter, a cook or support), after the business areas so the phone's bar keeps
Mesas, Caja and Mi turno: 1 tap from any screen. It shows the business day ("Día de trabajo:
sábado, 27 de diciembre"), the total sold so far with "N cuentas cobradas" and "Propinas $X", a
bar list "Por hora" (each hour's amount, the bar as long as its share of the best hour) and a list
"Por mesero" (each waiter's sales, "N cuentas, propinas $X"). It reads `GET /v1/reports/sales`
with no dates, so the server picks the business day by its corte boundary, never the tablet's
clock, and refreshes every minute ("Actualizado 14:05"); the server answers only `reports.read`,
so a cashier's or a waiter's token gets `403` and no list. Offline it keeps the last answer and
says so ("No se pudieron leer las ventas; estas son las de las 14:05."). It is not the ERP's Reportes: no
ranges, no export, no other grouping than the three lists here.

Design addition (#1859, waiter loop r59, proposed, recommended default "mas-vendido"; not in the
approved design). Under "Por mesero", a third list **Lo más vendido hoy**: the server's first 5
dishes of the business day, each with its units ("3 vendidos", "0.75 kg") and its money, most units
first; **"Ver todos (N)"** opens the whole list in 1 tap when there are more (empty day: "Todavía
no se vende nada hoy."). It reads `GET /v1/reports/sales?group_by=item`, the same day, bills and
`reports.read` as the rest. Units are the ones paid for, as the corte counts them (voids,
courtesies and refunded units out); "Vendido" keeps a refunded sale, so the list says what it
leaves out ("No incluye $30.00 de platillos devueltos.") and the full list ends with "Suma de los
platillos: $X". Reportes on the tablet is no dead end: it says "Reportes completos: en Tamal web
(próximamente)." and offers **Ver Ventas de hoy** (1 tap). Cobrar's chips of an equal split say
"Parte 1 de 3", as the strip does (§5.5).

Design change (TM-2030, waiter loop r105, proposed, recommended default; not in the approved
design). "Vendido" no longer keeps a refunded sale: it is the corte's "Venta neta (con IVA)", the
sales less the dish refunds made that business day, so the phone at 23:00 and the paper corte the
next morning say the same. When there is one, a line under the total says how much went back
("Devoluciones −$85.00"); each hour takes a refund off in the hour it was made (an hour with only
a refund shows its amount below zero and no bar), and each waiter's row takes it off the waiter
whose payment it gave back, so the hours and the waiters still add up to "Vendido". "Lo más vendido
hoy" keeps its own note ("No incluye $85.00 de platillos devueltos.").

Design addition (#1970, waiter loop r90, proposed, recommended default "anulaciones-del-dia"; it shows
what the order already records). Under the total, one closed line **Cancelaciones N $X** opens with
one tap to each void of the day, as the corte's "Cancelaciones" group lists them: "1 Corona · Mesa 2
$45.00", "19:02 · Anuló Ana · Autorizó Marisol", "Se capturó mal · No se preparó". It reads `GET
/v1/reports/voids` (the server's voids, `reports.read` only), so it works on a phone with no corte.
A closed bill (Cuentas cerradas) keeps its voided dishes under "Anulados", struck through, with the
same two lines, read-only. The corte's top card says "Cerró Marisol a las 19:06", and Caja's button
to the last closed shift reads "Ver el corte del último turno".

## 6. Cashier flows

A waiter has no **Cobrar** today (#727: only `pos.pay`). These flows are the cashier's and a
manager's; open question 2 asks whether waiters may collect at the table.

### 6.1 Pay (rows 20 to 23)

The pay sheet opens with the check due and **cash already chosen**. It has four zones, top to
bottom:

1. **The amount:** "Por cobrar $430.00" in the rolling figure; under it the checks, if split,
   as chips (`Cuenta 1 · Cuenta 2 · Cuenta 3`), and **Dividir el pago** (`Entre 2 · 3 · 4 ·
   Otro monto`).
2. **Propina:** `Sin propina · 10 % · 15 % · 20 % · Otra`, from `settings.tip_presets_pct`.
3. **Método:** `Efectivo · Tarjeta · Transferencia · Otro` as a segmented row.
4. **Cash:** quick bills **Exacto · $500 · $1,000** (the next round amounts above what is due,
   from the Mexican bills $50, $100, $200, $500, $1,000), then **Otro** opens the pad, under the
   title "Paga en efectivo con". **Each bill tap takes the payment.** No bill is filled or looks
   like a default: a card payer and a hurried tap must not close the check as cash, which only a
   manager can reverse. Exact closes and returns to Mesas with a toast ("Mesa 7 cobrada");
   a bill with change shows the change screen, "Da de cambio $70.00", in the large figure, and
   **Listo**.
   **Card:** the reference (last 4 digits or approval code) is optional (decided, question 3):
   **Cobrar $473.00** works with it empty, and the corte lists card payments without one.
   **Transfer / other:** the reference pad is open and focused (no field to tap first), 4 digits,
   then **Cobrar**; transfer still requires it.

Design addition (#1695, waiter loop r26, proposed, recommended default "agrupar-asientos"; not in
the approved design): when two or more checks of a split by seat or by dish still owe and have no
payment, the check chips end with a dashed **Juntar asientos** ("Juntar cuentas" when they are
not all seats). It picks every such check at once (a tap leaves one out or puts it back) and
**Dividir entre 4 · $55.00 c/u** splits what they owe in equal parts, even after other seats
paid: Cobrar, Juntar asientos, Dividir entre 4 = 3 taps, then each guest pays their part by any
method. A paid check never joins and keeps what it paid. Once a payment stands, "Ver división"
points here instead of the old dead end.

Design addition (#1888, waiter loop r64, proposed, recommended default; not in the approved
design): an order with no table whose name starts with a delivery app as its chip spells it
("Rappi 4821"; a guest typed as "Didi" or "rappi" is no app order) opens the pay sheet on that
app instead of cash. The method row starts with the app's own segment, **Rappi**, already
chosen, then `Efectivo · Tarjeta · Transferencia · Otro`; there is no tip row (the app pays the
restaurant no tip), and in place of the reference field one line says "Lo paga la app. No entra
efectivo al cajón." and **Cobrar $170.00** takes it: Cobrar plus 1 tap. Underneath it is an "Otro" payment whose reference is the
order's name (or the app alone), so it is never cash: it is in no expected cash, no "Recibido"
and no change, and the corte lists it under "Apps de reparto (en Otro)", one row per app
(`Rappi (1) $170.00`), below the methods. A guest who pays cash after all: one tap on Efectivo,
counted as cash as always.

Design addition (#1954 "caja-cerrada", waiter loop r83, proposed, recommended default; not in the
approved design): with **Efectivo** chosen on a tablet whose own drawer is not open, who may open a
shift reads it in the sheet. With another drawer of the location open, the amber chip "Caja
cerrada · Abrir turno" sits beside the title "Cobrar" (no extra height, so the sheet still fits a
phone, #1192); a tap shows above the cash "Caja cerrada. Si cobras así, el efectivo cuenta en la
caja de Beto.", "Fondo de caja" and **Abrir turno**; untapped, the bills stay and work as before
(the cash then counts in that drawer, #1250); card and the other methods never see it. With none open anywhere no method
can be charged, so every method shows "Caja cerrada. Abre el turno para cobrar." with the float
field at once, and the method's fields and **Cobrar** wait for the opening. Entry in
`docs/decisions/pos-sync.md` ("A tablet says its drawer is closed").

Design addition (#2206 "dividir-sigue", waiter loop r142, proposed, recommended default; not in
the approved design): every **Entre N** chip shows what it charges on a small second line
(`Entre 3 $33.34`), as the tip chips do. A table of 5 to 9 guests also gets **Entre 5** to
**Entre 9**, and before anyone pays the guest count's chip is marked with a ring, never chosen.
Once a guest paid one share, the sheet remembers the divisor: it opens on **Faltan 2 de 3
personas · $33.33 c/u**, already chosen, on its own row above the chips (the last guest: **Falta
1 de 3 personas · $33.33**), so "Entre 3" tapped again no longer charges a third of the rest by
habit ($22.22). The split is read from the check's payments (each one share of the total by the
same N), so it holds after a reload or a payment on another tablet; a typed amount that is no
share or a dish added drops it and the sheet is as before, and a reversed payment simply stops
counting. "c/u" only when the shares left are equal, else "la siguiente $25.01". The shares add
up exactly to the bill ($33.34 + $33.33 + $33.33). Entry `docs/decisions/entries/pos-sync/TM-2206.md`.

Design addition (#2259 "propina-total", waiter loop r149, ERMO's choice 2027-01-01; the helper
line's wording and the details are proposed): once part of the bill is paid, a tip preset is a
percent of the **whole bill**, as the printed Cuenta says it, minus the tips already taken on it,
never below $0.00, rounded once. After $100.00 paid in cash on $260.00, "Cobrar el resto" on card
shows **15% $39.00** (not $24.00), and a line under the chips says "15% de la cuenta completa
($260.00)" (", menos la propina ya cobrada ($10.00)" once a tip was taken). Before anything is
paid a preset is of what is charged, as before. **Entre N** keeps each share's own tip ($130.00 of
$260.00 at 15% = $19.50); a share is a tapped share chip or the remembered split's share the sheet
shows chosen. Entry `docs/decisions/entries/pos-sync/TM-2259.md`.

Mixed payment: **Otro monto** on the amount row, type it, choose the method, pay; the sheet
stays with "Falta cobrar $X" and the rest selected. Today's `pay/PaySheet.tsx` has the parts
(method, amount, tip, tendered, reference); the change is the order and the quick bills.

### 6.2 Close the shift (row 28)

Today's blind count by denomination is right (DESIGN.md screen 6). Two changes: each
denomination row is a stepper with a count field (tap the row, type the count on a pad that
moves to the next row on its own), and the result shows **Debía haber · Contaste · Diferencia**
with a shortfall in Loss Red ("Falta $120.00") and a surplus in plain text.

Addition, proposed (#1656 "retiro-fuerte", 2026-12-26, waiter loop r19, design addition, ERMO to
confirm): Caja shows **Efectivo en caja ahora $X** (the sum the close counts against, "Debía
haber"; out of view while the count sheet is open) beside **Retiro a caja fuerte**: a chip
(`$500.00 · $1,000.00 · $2,000.00 · Todo menos fondo`) or Otro monto, then **Confirmar** = 3 taps,
no reason, no note; "Sale del cajón y queda en la caja fuerte. No es un gasto." A drop above the
cash now is said in words and still saved. The corte prints **RETIROS A CAJA FUERTE** apart from
bank deposits and other cash outs. With the figure on Caja the count above is no longer blind in
practice: an open question for ERMO (keep it, or show it only to who may reopen). Entry and open
question in `docs/decisions/pos-sync.md`.

Note, proposed (#1666 "conteo-ciego", 2026-12-26, recommended default that keeps the blind count
above; ERMO did not answer): the figure is only for who may reopen (a manager). A cashier's Caja
shows no **Efectivo en caja ahora**; her drop sheet keeps the chips but shows no figure (**Todo
menos fondo** without its amount, which shows on the movement's row once saved; no warning while
typing; a drop above what the drawer held is said in words, with no amount, after the save). The
server never sends an open shift's report to her either. Entry in `docs/decisions/pos-sync.md`
("The blind count stays blind").

Note, proposed (TM-2298 "propinas-cuadran", 2027-01-02, blind loop r160, recommended default; no
tap added): the corte's tip block adds up. Under **Propinas** it prints **Propina en efectivo**
"(se la quedó el mesero)" (the cash tips waiters took at the table), then **Pagadas a meseros** and
**Por pagar a meseros**; what the payouts paid of tips not in this corte is taken off as **Fuera
de este corte** "(otro turno o revertidas)", what they paid that pays no tip (the wrong waiter, a
second payout, more than the tip) as **Pagadas sin propina** "(revisa el pago a mesero)", and what
is left prints as **Otras** "(caja, devolución, etc.)" (a counter sale's cash tip in the drawer),
so the lines make the total:
"Propinas $42.50 · Propina en efectivo $17.00 · Pagadas a meseros $0.00 · Por pagar a meseros
$25.50". Under **Cuadra** the close names the tips the drawer still owes, beside the cash still to
hand in: "Debes $25.50 de propinas a Ana." (several: "Debes $52.00 de propinas: Luz $36.83, Ana
$15.17."). Caja's buttons show what the one tap moves: **Recibir $170.00** (the tips it pays stay
on the line above) and **Pagar $25.50**, with no confirm step. "Corregir" on a tip payout is not
offered (#1758); #2299 asks ERMO. Entry `docs/decisions/entries/pos-sync/TM-2298.md`.

Note, proposed (#175 "recontar-pin", 2026-12-26, recommended default that keeps the blind count
above; ERMO did not answer): once the result is shown, the person who closed changes the count only
with another manager's PIN (someone else who may reopen), checked by the server; the recount sheet
says "Ya viste lo que debía haber…", has no save button, and the manager's last digit saves it
(open, count, why, who, 4 digits = 8 taps). The first count stays and the corte prints it beside
the new one with who allowed it and when. A manager counting another person's shift needs no PIN.
Entry in `docs/decisions/pos-sync.md` ("The closer's recount needs another manager's PIN").

Note, proposed (TM-2264 "recuento-marcado", 2027-01-01, blind loop r152, recommended default; ERMO
did not answer): the sheet says who can authorize at its top, above the denomination rows. When no
OTHER active person of the location with a PIN may reopen, a closer who may reopen saves her
recount with her own PIN ("No hay otro gerente con PIN aquí: guarda el nuevo conteo con tu propio
PIN…"; open, count, why, her name, 4 digits); the corte prints "Recontado sin segundo gerente ·
Marisol" and Alertas lists it for the owner. The server decides "no second manager" from its own
staff records and refuses a self-allowed recount otherwise, before storing it. With nobody at all
who can (a cashier alone), "Volver a contar el cajón" is off with the reason beside it and the
sheet shows no rows. Entry `docs/decisions/entries/pos-sync/TM-2264.md`.

Note, proposed (#1669 "retiro-contado", 2026-12-26, recommended default that keeps the blind count
above): a cashier's drop sheet has no **Todo menos fondo**: "Cuenta lo que sacas y elige o escribe
esa cantidad.", then a chip or Otro monto and **Confirmar** (3 taps), so the drop is what reached
the safe and a shortage shows at the close. A drop someone else made in her drawer shows her no
amount ("El monto se ve en el corte.") until the count. A manager keeps the chip and every amount.
Entry in `docs/decisions/pos-sync.md` ("A cashier drops what she counts").

Note, proposed (TM-2278 "salida-aviso", 2027-01-01, waiter loop r156, recommended default that
follows Retiro's rule above): **Salida de efectivo** shows "Efectivo en caja ahora: $X" under its
title and, above the cash now, Retiro's line while typing, for one who sees the drawer; a cashier
gets no figure, and words with no amount after the save. It is saved as typed (no extra tap), and
the corte prints under that Salida "Revisa esta salida: sin ella el efectivo esperado no quedaría
bajo cero (quedó $X bajo cero)." Entry `docs/decisions/entries/pos-sync/TM-2278.md`.

Note, proposed (#2000 "cortes-anteriores", 2026-12-28, waiter loop r101, recommended default, design
addition; ERMO did not answer): Caja shows **Ver cortes anteriores** with or without an open shift:
the closed shifts of the last 7 days, the latest first, one row each (cajero, day and times,
"Debía haber $X · Contó $Y", the difference, the closer's note), and one tap opens that corte with
**Reimprimir corte**: 2 taps from Caja to a past corte. A manager sees every closed shift of the
location, a cashier only hers (the server decides); an open shift is never in it. On a PIN tablet,
Reportes > Turnos de caja is the same list. The last shift's button keeps its rules and reads
**Ver el corte del último turno** (#1970's wording). Entry in `docs/decisions/pos-sync.md` ("A past corte is 2
taps from Caja").

Note, proposed (#1736 "caja-con-fondo", 2026-12-27, waiter loop r33, recommended default, design
addition; ERMO did not answer): the line under Caja's title says who opened the drawer and when,
"Abrió Beto a las 06:05 a. m.". Who may reopen also reads the float there, "Fondo inicial $500.00 ·
abrió Beto 06:05 a. m.": with the movements listed below it, the float would give a cashier what the
drawer should hold on a shift with no cash sale yet, so it follows the blind count above. A
manager's Caja (also on the opening form) adds **Hoy trabajan: Ana, Beto, Chuy**, who typed a PIN at
the location this business day, first in first, from the server, which answers only her; offline
the row is not shown. It sits on Caja, the shift's screen, so Mesas keeps nothing new above the
tables. Entry in `docs/decisions/pos-sync.md` ("Caja says who opened the drawer").

Note, proposed (#1884 "sin-pin-visible", 2026-12-28, waiter loop r63, recommended default, design
addition; ERMO did not answer): under **Hoy trabajan**, a manager's Caja adds **Sin PIN, no puede
entrar: Pepe. Un gerente le pone el PIN en Personal.** for each active person of the location with
no PIN (from the tablet's own list, so also offline; hidden when none). "¿No apareces? Actualizar"
on "¿Quién eres?" ends with the count, never the names: "Lista al día. 1 persona sin PIN no
aparece: pide a un gerente que le asigne uno." Entry in `docs/decisions/pos-sync.md`.

Note, proposed (#1990 "pin-cuenta", 2026-12-28, waiter loop r97, recommended default, design
addition; ERMO did not answer): on the PIN pad of "¿Quién eres?", from the second wrong PIN in a
row a quiet line reads **¿Olvidaste tu PIN? Pide a un gerente que te asigne uno nuevo.**; during
the wait, under the countdown, **Espera 1 min o pide a un gerente un PIN nuevo.** (the whole
wait's minutes). With either line an outline button **Pide a un gerente** opens the manager's own
account sign-in on the tablet (email and password, never a PIN: a PIN never changes people, T7
and contract 5.7), then the people that account may change at this location (the locked person
first), then the new PIN twice. Saving clears the person's wrong-PIN count on this tablet, ends
the manager's session and returns to the pad with the person picked once the tablet's list with
the new PIN arrives (if it cannot fetch it, no pad opens and the screen says to tap
"¿No apareces? Actualizar"). Leaving the page ends the flow too. The tablet's setup turns
off the browser's password saving (#2002). Entry in `docs/decisions/pos-sync.md`.

Note, proposed (#1770 "caja-de-ayer", 2026-12-27, waiter loop r38, recommended default, design
addition; ERMO did not answer): a drawer still open from an earlier business day (the corte's
cutoff, on the server's clock, never the tablet's) shows under Caja's title, in the warning colour,
"Esta caja se abrió ayer (sáb 26 dic, 11:21 a. m.). Ciérrala antes de empezar el día." ("hace 3
días" when older) with **Cerrar caja**, which opens the count above: 0 extra taps to notice, the
usual 3 to close. The opening line names the date whenever it is not today ("abrió Beto el sáb 26
dic, 11:21 a. m."). No amount for a cashier: the float rules above hold. Entry in
`docs/decisions/pos-sync.md` ("Caja tells yesterday's drawer").

Note, proposed (#1800 "descuentos-en-corte", 2026-12-27, waiter loop r44, recommended default,
within the corte above): the corte's "Para revisar" lists the discounts and courtesies as two closed
groups, **Descuentos** and **Cortesías**, each with its count and the total the corte prints (0 taps);
one tap opens a group to each reason with its subtotal and, under it, each case with the bill and
table, the value, who gave it and when, and who allowed it (the PIN holder). "Descuentos" counts the
courtesies too and ends with them as one line, so the subtotals add up. The paper prints the same
under each total. Who reads it is the report's rule (the blind count above). Entry in
`docs/decisions/pos-sync.md` ("The corte lists each discount").

Note, proposed (#1822 "mesas-abiertas", 2026-12-27, waiter loop r50, recommended default, a fix within
this section): with tables still open, **Cerrar turno** asks once before the count "Hay 4 mesas
abiertas. ¿Cerrar el turno de todos modos?" (the tables by name, no amount; **Volver** · **Cerrar de
todos modos**, 1 more tap only then). The corte starts with "Mesas abiertas: 4 · $630.00 pendientes"
and each table's due, calls their cobros "Cobros a cuenta de mesas abiertas", takes refunds off
"Venta neta" and adds up its rows in **CUADRE DE COBROS** to "Total cobrado neto". Entry in
`docs/decisions/pos-sync.md` ("The corte names the tables still open").

Note, proposed (#1776 "caja-reloj-servidor", 2026-12-27, recommended default): the movement rows
read their time on the same clock and zone as the opening line (the server's, the location's), and
a row of another day than today names its date, small, above the time ("sáb 26 dic" / "11:21 a.
m."). No tap changes. Entry in `docs/decisions/pos-sync.md` ("Caja reads its times on the server's
clock").

Note, proposed (#1998 "falta-motivo", 2026-12-28, waiter loop r100, recommended default, design
addition; ERMO did not answer): when the count differs from what the drawer should hold, **Cerrar y
ver el corte** does not close yet: the sheet shows **Debía haber · Contaste · Falta $50.00** and
"¿Por qué hay diferencia?" with the chips **Cambio mal dado · Pago sin registrar · Otro** and a
note, then **Cerrar turno** (1 tap, 2 with a chip; a count that matches closes as before). Past
$100.00 either way a chip is needed, and **Otro** always needs words. The count is locked once the
figures show: leaving the sheet and coming back returns to the reason, never to the count, so the
blind count stays blind (changing it afterwards keeps the manager's PIN above). The reason is
`ShiftClose.note`; a recount keeps it. The owner and the managers (`reports.read`, never a cashier)
read it in **Alertas** ("Caja de Mariana:
falta $50.00 · Cambio mal dado", for 7 days) and in **Ventas de hoy** under **Diferencias de caja**
(that business day's). Entry in `docs/decisions/entries/pos-sync/TM-1998.md` ("A short drawer says why").

Note, proposed (#1954 "caja-cerrada", 2026-12-28, waiter loop r83, recommended default, design
addition; ERMO did not answer): while this tablet has no open shift of its own, who may open one
(`pos.shift`) sees an amber chip **Caja cerrada · Abrir turno** after "Con internet" and "Al día"
on every screen but Caja; one tap opens Caja with **Fondo de caja** focused (0 taps to notice, 1
to get there). Caja's opening text reads "Cuenta el efectivo que dejas en el cajón y ábrelo para
llevar el corte de hoy." (it no longer says the shift is needed to charge, which was false with
another drawer open), and Caja lists, before and after the opening, "Efectivo cobrado antes de
abrir caja · $85.00" with "Lo cuenta el corte de Beto, no el de esta caja." for the cash this
tablet charged into another register's drawer before its own opened. The pay sheet's inline
opening is in 6.1. Entry in `docs/decisions/pos-sync.md` ("A tablet says its drawer is closed").

### 6.3 Refund a dish of a closed bill (addition)

Addition, proposed (#1679 "devolver-platillo", 2026-12-26, waiter loop r23, design addition, ERMO
to confirm): the closed bill gets **Devolver un platillo** beside **Reimprimir recibo** and
**Reabrir cuenta**. Tap the dish (one unit a tap; "¿Cuántos?" only when more than one is left),
a reason chip (**No llegó a la mesa · Problema de calidad · Se cobró de más · Otro motivo**), the
manager and the PIN. The payment is the last card one (chips only on a split bill); the sheet says
"Se devuelven $30.00 a la tarjeta" (or "en efectivo"). The tip stays unless **Devolver también la
propina** is on; a tip already paid to the waiter is said before the PIN. Then **Listo** on
"Devuelve $30.00 en la terminal de tarjeta. Aquí solo se anota." (cash: "Entrega $30.00 del
cajón."; never a drawer figure, 6.2). The bill stays closed and lists "Devuelto $30.00 de Tarjeta";
the corte prints **Devoluciones**. 5 taps and one PIN, where reopening, reversing, voiding and
charging again took 24 taps and three PINs. Entry in `docs/decisions/pos-sync.md`.

A dish a courtesy freed is never offered (#1750 "devolver-sin-cortesia", proposed, 2026-12-27): it
cost the guest nothing. With 1 of 2 Gringas free, the sheet offers one Gringa (no "×2", no
"¿Cuántos?"); once it is back, only the other dishes; a dish free whole is not on the sheet, and
with nothing else left the bill shows no **Devolver un platillo**. On the corte each courtesy
prints the units it freed beside the dish, as a void does: "A-0003 1 Gringa $65.00" (#1751).
**Devolver toda la cuenta** gives back only the units paid for, too.

On a bill split into checks (#2019 "devolver-por-cuenta", proposed, recommended default, waiter
loop r104): each dish chip has a second line with its seat and check ("Asiento 5 · Cuenta 2") and
each payment chip its check ("Cuenta 2"); choosing a dish preselects the payment of its own check
(none with several there), and a payment of another check than any chosen dish's asks first, the
only payment left included ("Este platillo se cobró en
la Cuenta 2 (Tarjeta $90.00). ¿Devolver en Tarjeta $140.00 de la Cuenta 3?", **Sí, devolver ahí**
or **Cambiar**). "Por platillo" in Dividir cuenta names each dish's seat.

**Devolver toda la cuenta** (#1851 "devolver-toda", proposed, recommended default, 2026-12-27,
waiter loop r57, design addition): beside **Devolver un platillo** while the bill has something
left to give back. The sheet says what goes back, one line per payment with its tip ("Tarjeta:
devolver $201.25 en la terminal", "Efectivo: entregar $100.00 del cajón"); no dish to pick and no
tip switch (the guest gets back what was charged; a tip already paid to the waiter is said before
the PIN). The same reason chips, the manager (only with two or more) and one PIN; then one line
per payment ("Devuelve $201.25 en la terminal de tarjeta. Aquí solo se anota.") and **Listo**.
About 8 taps and one PIN, where giving back a three-dish card bill one dish at a time took 25 taps,
three PINs and three terminal refunds. Each payment lists "Devuelto $175.00 de Tarjeta · toda la
cuenta". Once "Total actual" is $0.00 the bill says "Cuenta devuelta por completo" and offers no
**Devolver toda la cuenta**, **Devolver un platillo** or **Reabrir cuenta**. Entry in
`docs/decisions/pos-sync.md`.

### 6.4 Change how a closed bill was paid (addition)

Note, proposed (#1829 "cambiar-forma-de-pago", 2026-12-27, waiter loop r51, design addition,
recommended default; ERMO did not answer): on the closed bill each payment a person who may take
payments can change is a row that opens with a tap (a chevron turns) and shows **Cambiar forma de
pago** under it. The sheet offers the other methods as chips (**Tarjeta · Transferencia ·
Efectivo**; a transfer opens its tracking key, focused; a card's last digits are optional) and the
manager's pad (the PIN alone says who, #1216; the picker only when PIN lengths differ). The last
digit saves it; the panel says what to do with the money ("Cobra $154.00 en la terminal de
tarjeta." and "Devuelve al cliente los $154.00 en efectivo del cajón.", or the waiter's name when
the cash is still in her hand) and **Listo**. Payment, Cambiar forma de pago, method, PIN, Listo =
4 taps and one PIN, where reopening, reversing and charging again took 17 taps and two PINs. The
bill stays closed and reads "Cambiado a Tarjeta a las 14:32. Autorizó Marisol." under the old
payment and "En lugar de Efectivo." under the new one. Not offered on a QR payment, a payment a dish
refund named, one whose change a counted "Corregir cambio" (#1810) corrected, one whose tip a
payout already paid, or one another register's drawer or a closed shift took (the drawer that
took the money gives it back; each said in words above the pad, which stays off; Reabrir cuenta
stays). No drawer figure (6.2). Entry in `docs/decisions/pos-sync.md`.

## 7. Layout per device

| Device | Size | Who | Layout |
|---|---|---|---|
| Android tablet, landscape (first) | 1280 × 800 | waiter, cashier | icon rail 76 px · menu (4 tile columns) · order column 360 px |
| Tablet, portrait | 800 × 1280 | waiter | DESIGN.md "Meseros": tables in the top bar, menu 3 columns, the order as a bottom panel |
| Waiter's phone | 390 × 844 | waiter | menu first, bottom bar with total, unsent count and **Enviar**; order as a sheet |
| Laptop | 1440+ | owner, manager | DESIGN.md desktop rail, same POS screens wider |

**Tablet, landscape** (mockups 01 to 05 and 07). Mesas: a header with the area tabs, **Mis mesas /
Todas**, the sync chip and the two quick buttons (Para llevar, Venta rápida); tables as 104 px
tall tiles grouped by area. Pedido: header with **Mesas** (back), the title, folio and the table
actions; the menu with categories and tiles; the order column with guests chips, lines, totals
and the two 56 px buttons (**Enviar** and **Imprimir cuenta** for a waiter; **Enviar** and
**Cobrar** for a cashier).

**Phone** (mockup 06). The research supports it: both products put a phone-sized device in the
waiter's hand, and in Mexico the waiter's own Android phone is the cheapest one. It runs the
same native shell as the tablet, so it prints over the restaurant's Wi-Fi with the shell's
transport (`07-printing.md` §3); a browser or mobile data cannot reach a kitchen printer. On
mobile data the phone keeps taking orders, and "Enviar" says "Conéctate al Wi-Fi del
restaurante para enviar a cocina" and leaves the lines unsent. The shell tells the two failures
apart before sending: not on the location's network (saved when the phone was paired) gives the
Wi-Fi message; on it with no answer from the printer gives the tablet's printer banner. Screens:

1. **Mis mesas:** my tables as rows (label, time, total, unsent) with **⋯** on each, the sync
   chip, free tables of my area as a grid below, Para llevar and Venta rápida at the top.
2. **Pedido:** the sync chip in the header, categories as a horizontal scroller, tiles in 2
   columns with + Extras and Nota under the face, and a fixed bottom bar:
   `4 sin enviar · $264.00 · [Enviar (4)]`. **Enviar is in the bar** (1 tap; DESIGN.md's phone
   page had 2: "Ver cuenta", then "A cocina"). Tapping the bar's left half opens the order as a
   sheet (lines with send circles, Imprimir cuenta, Dividir, Cambiar de mesa, the line actions).
3. **Cobrar en la mesa** (only if open question 2 says yes): the same pay sheet, full screen,
   scrolled: Dividir el pago sits above the tip; the tip row scrolls sideways to **Otra**.

Extras, notes and the PIN pad are bottom sheets on the phone; anchored sheets on the tablet.

A dish's name is at most two rows on a phone's menu tile and in a tablet's order list (#1191); a
name too long for them is cut in the middle ("Quesadilla de flor de … (chica)"), so its end
stays in sight, and the full name stays for a screen reader. On a phone's tile the count badge
sits beside the price, never over the name (TM-2207, proposed, recommended default, waiter loop r143).

## 8. Components

New or changed; everything else is DESIGN.md's.

| Component | What it is | Rules |
|---|---|---|
| Table tile | 104 px tall card: label (headline), state word, time, amount (mono), waiter initials, unsent pill, **⋯** | States: Libre (wash, slate), Abierta (white), Cuenta pedida (warning-soft with ochre line), Sin enviar (unsent pill), No salió a cocina (wine pill). One lifted at a time (pick mode). |
| Table actions | Anchored menu of 56 px rows | Imprimir cuenta, Dividir, Cambiar de mesa, Unir con otra mesa, Cambiar mesero; a row the order cannot do is greyed and says why. |
| Pick mode bar | Primary-color bar across the floor | "Toca la mesa nueva para Mesa 7" + Cancelar; in move mode occupied tables do nothing. |
| Menu tile | DESIGN.md tile + two 48 px buttons under the face | Face adds; + Extras only if the dish has groups; Nota on food. Unsent badge top right. |
| Choice sheet | Anchored to the tile, required groups only, no quantity row | Chips 56 px; the last required chip adds the dish. |
| Extras sheet | Optional groups as priced chips | The chip adds the dish and closes; "Otro extra" in the aviso reopens it on that line. |
| Note sheet | Required groups first (if any), quick notes as chips, a text field | A chip adds the dish with that note once required choices are made. |
| Order line | 56 px row: send circle (if unsent, checked), qty chip, name, price; note and extras under it | Tap opens its action row in place. |
| Sent group header | "Enviado 14:32 · Cocina" + Repetir + ⋯ | Repetir copies the group as unsent lines. |
| Guests chips | `1 2 3 4 5 6 +` in the order column header | Until the first send. |
| Send button | POS large primary, "Enviar (3)" or "Enviar 2 · 2 se quedan" | "Imprimiendo en Cocina…" while it waits (8 s at most); disabled "Todo enviado" when nothing is unsent. |
| PIN pad (approve) | 3 × 4 keys of 72 px in a sheet, the action written above | Submits on the last digit; picker only while open question 10's rule is not met; "PIN incorrecto" in wine under the dots. |
| PIN picker "¿Quién eres?" (design addition, waiter loop r37, #1764; proposed, recommended default "personal-al-momento") | The lock screen's names, then the person's PIN pad | A person a manager adds in Personal shows within seconds with no tap (the list rides the sync, and the picker asks again each time it shows, at most every 15 s); one given up leaves just as fast, their open pad too. Under the names a quiet underlined ghost link **"¿No apareces? Actualizar"** asks at once ("Buscando…", then "Lista al día." or "No se pudo actualizar. Revisa el internet e intenta de nuevo."). 0 extra taps when the list arrives by itself; 1 when it does not. |
| Quick bills | Row of 64 px outline buttons in mono, under "Paga en efectivo con" | Exacto first; none filled; each tap pays. |
| Undo toast | Ink toast at the bottom, 5 s, with **Deshacer** | One at a time; a new one replaces it. |
| Sync chip | Pill in the header | See section 9. |

Tile states, line states and the sync chip each carry a word (DESIGN.md: never colour alone).

## 9. States

| State | Where | What it looks like | What the person can do |
|---|---|---|---|
| **Al día** | header chip | green dot + "Al día" | nothing to do; a manager's tap lists every tablet of the location: "Todas las tablets al día" or "1 tablet sin subir ventas", each "Al día" or "Sin conexión desde 18:40" with "2 sin subir" (#1927, proposed, "tablets-al-dia") |
| **Sincronizando** | header chip | spinner + "Sincronizando 3" | nothing; it clears by itself |
| **Sin internet** | header chip, yellow (tablet and phone) | "Sin internet · se guarda aquí" | keep selling; tapping the chip explains: sales are kept on this device and go up when it reconnects; other devices do not see new orders until then |
| **Sin internet for 10 min+** | a quiet line on Mesas | "3 pedidos esperan internet. Se guardan en este equipo." | tell the manager if it lasts |
| **Update needed** | header chip, yellow | "Actualiza la app: no se suben ni llegan cambios" | keep selling; this device neither sends its orders nor sees other devices' changes until a manager updates it |
| **Phone off the restaurant's Wi-Fi** | the phone's Enviar | "Conéctate al Wi-Fi del restaurante para enviar a cocina" | join the Wi-Fi; the lines stay unsent |
| **Could not sync** | header chip, yellow | "No se pudo subir · avisa al gerente" | keep selling; the manager sees the detail |
| **Printing the kitchen ticket** | the Enviar button | "Imprimiendo en Cocina…", disabled, 8 s at most | wait |
| **Kitchen printer failed** | banner on the order + wine pill on the tile | "No se imprimió la comanda de Cocina: se acabó el papel. Quedó como enviada; avísale a cocina a mano." **Reimprimir comanda** | tell the kitchen, fix the printer and reprint; the order stays open (#1130) |
| **Kitchen ticket may have printed** | sheet on the order | "¿Salió la comanda de Cocina? No sabemos si se imprimió." **Sí, salió** / **Reimprimir** | look at the printer; a reprint is marked REIMPRESIÓN |
| **Print job held** | Impresiones screen (queue) | `07-printing.md` states | Reintentar, Sí salió bien, Reimprimir como copia, Descartar |
| **Held sale** (flagged by the server) | **never on the waiter's screen** (contract 5.3.13) | the manager sees it in Reportes, "Ventas por revisar" | the manager clears it |
| **Another device closed the order** | full panel in place of the order | "Otro equipo cerró esta cuenta. Lo que agregaste aquí se guardó y el gerente lo revisa." **Abrir otra cuenta en Mesa 6** / **Volver a Mesas** | open a new, empty check for what is still to come, or go back. The lines this device added stay on the closed check, stored by the server, and the manager decides them (charge them in the new check or write them off), so nothing is charged twice; the waiter never decides a conflict. Design addition (waiter loop r96, #1988; proposed, recommended default): when the closed check still owes what the closing device never saw, the panel adds in red "Falta cobrar $85.00: 1 Gringa de pastor. No lo vuelvas a pedir ni a cobrar en otra cuenta.", and the closed check and its card in Cuentas cerradas say "Falta cobrar $85.00" for the manager, who charges it with Reabrir cuenta |
| **Sold out** | tile | grey, "Agotado · se acabó el aguacate" | tap says why, nothing is added |
| **Sold out, already on the order, not sent** (design addition, waiter loop r15, #1623; proposed, recommended default) | the unsent line | red chip "Agotado" and a "Cambiar" button on the line the moment the dish runs out; a line under the foot, "1 platillo agotado: quítalo o cámbialo" | "Enviar" leaves that line behind, sends the rest and says "1 platillo agotado no se envió"; "Cambiar" then one tap on the menu swaps the dish, keeping count, note, seat and the options the new dish also offers. Dishes already sent: next row |
| **Sold out, already sent, not done** (design addition, waiter loop r68, #1903; proposed, recommended default "avisar-meseros") | the sent line; the table's tile (a take-out's card); the Cocina ticket | the line: red "Agotado: ofrece otra cosa" with "Cambiar" and "Quitar"; the tile or card: a red band "Agotado: Pozole" ("Agotado: Pozole y 1 más"); Cocina: "AGOTADO" and "Avisar al mesero" | 0 taps to be told, 1 to the table. "Cambiar" then one tap on the menu opens the old dish's void with "Se acabó" and "No, no se preparó" chosen; once the void stands the new dish goes on (count, note, seat, check and the options it also offers), and closing the void adds nothing, so the bill never holds both; a dish several checks share offers only "Quitar". "Quitar" opens that void. The void's rules stand: a waiter needs a manager's PIN, a person who may void taps "Quitar de la cuenta". A dish done or served is never marked |
| **Sold out, not sent, at Cobrar** (#1626; proposed, recommended default) | Cobrar's and Cuenta's question; the leave question; the phone's bar | the question says "1 platillo agotado no se envió: se quita de la cuenta" ("Hay 1 platillo agotado sin enviar" when nothing else is unsent); "N platillos sin enviar" never counts it; the phone's bar says "1 agotado" | any answer takes it off the bill first; with nothing else unsent the one answer is "Quitar y cobrar" / "Quitar y ver cuenta". A dish sent after it ran out (a tablet that did not know) shows "AGOTADO" and "Avisar al mesero" on the Cocina ticket (#1903, row above) |
| **Locked after idle** | lock screen | "Sofía, escribe tu PIN para seguir" | the same person's PIN returns to the same screen; "Soy otra persona" goes to Mesas |
| **Tablet clock wrong at the PIN** (#1798, proposed, recommended default "seguir-vendiendo") | a yellow note under the greeting, every screen | "La hora de esta tablet está mal (adelantada 30 h). Corrígela en Ajustes > Fecha y hora. Mientras tanto puedes vender, pero algunas pantallas no abren." | keep selling; fix the date in the tablet's settings; then the PIN once ("La hora ya está bien. Escribe tu PIN de nuevo para abrir todas las pantallas.") brings back Ventas de hoy, "Hoy trabajan" and the back office |
| **A new person not on the picker yet** (#1764; proposed, recommended default) | lock screen, under the names | "¿No apareces? Actualizar" | tap it: "Buscando…", then the name appears and "Lista al día."; offline the saved list keeps working |
| **Signed in, then given up in Personal** (#1768; proposed, recommended default) | lock screen, "¿Quién eres?", over the names | "Tu acceso cambió. Pide a un gerente que te ayude." | nothing to tap: the tablet signs them out at its next sync (seconds), their name is gone from the picker, and what they recorded stays on the tablet and goes up as usual |
| **Signed in, then their role changed in Personal** (#2312; security fix completing #1768) | lock screen, their name already picked | "Tu acceso cambió. Pide a un gerente que te ayude." over "Rene, escribe tu PIN para seguir" | the tablet signs them out at its next sync when their role or permissions differ from the PIN's; their place is kept as after the idle lock, so one PIN brings them back with the new role's screens (a demoted manager no longer sees Caja). A new name or PIN changes nothing |
| **Busy (saving)** | the button pressed | ring spinner before the label, `aria-busy` | wait; a local write, or the kitchen printer on Enviar (8 s at most) |

Offline is never a modal, never blocks a tap, and never asks the waiter to decide anything.
Server flags are for managers only.

## 10. Copy

Mexican Spanish, tú, sentence case, verbs on buttons. New strings (the rest are today's in
`apps/app/src/strings.ts`):

| Key (proposed) | Text |
|---|---|
| floor.mine / floor.all | Mis mesas / Todas |
| floor.actions | Acciones de la mesa |
| floor.pickTarget | Toca la mesa nueva para {mesa} |
| floor.pickJoin | Toca la mesa que se une con {mesa} |
| floor.cancelPick | Cancelar |
| floor.moved | {mesa} ahora es {nueva}. |
| floor.handed | {mesa} ahora la atiende {nombre}. |
| floor.joined | {mesa} se unió con {otra}. Para separarlas, pide ayuda al gerente. |
| floor.undo | Deshacer |
| floor.waiting | {n} pedidos esperan internet. Se guardan en este equipo. |
| floor.joinAsk | ¿Unir {mesa} con {otra}? No se puede deshacer. |
| order.guestsAsk | ¿Cuántas personas? |
| order.sendAll | Enviar ({n}) |
| order.sendSome | Enviar {k} · {n} se quedan |
| order.printing | Imprimiendo en {estación}… |
| order.printUnsure | ¿Salió la comanda de {estación}? No sabemos si se imprimió. |
| order.printUnsureYes / order.printUnsureAgain | Sí, salió / Reimprimir |
| order.needWifi | Conéctate al Wi-Fi del restaurante para enviar a cocina |
| order.printBill | Imprimir cuenta |
| order.closedElsewhere | Otro equipo cerró esta cuenta. Lo que agregaste aquí se guardó y el gerente lo revisa. |
| order.added | {n} × {platillo} en el pedido |
| order.repeated | Se repitieron {n}. {platillo} está agotado. |
| order.sentToast | {mesa}: enviado a {estaciones}. |
| order.backToTable | Volver a la mesa |
| order.leaveUnsent | Hay {n} platillos sin enviar |
| order.leaveSend / order.leaveKeep | Enviar / Dejar sin enviar |
| order.repeat | Repetir |
| order.reprintTicket | Reimprimir comanda |
| admin.stations.onScreen (TM-2116, proposed) | Recibe en pantalla |
| admin.stations.onScreenHelp (TM-2116, proposed) | Para una estación que lee sus comandas en la pantalla de Cocina, sin impresora. Si esa pantalla no se ha conectado en 2 minutos, el mesero sigue viendo el aviso para avisarle a cocina a mano. |
| printers.onScreen (TM-2116, proposed) | Recibe en pantalla: sin impresora, la comanda llega a la pantalla de Cocina. Se cambia en Menú, Estaciones. |
| order.topSellers | Lo más pedido |
| item.extras / item.note | + Extras / Nota |
| item.anotherExtra | Otro extra |
| split.bySeat | Por asiento |
| approve.title | Gerente: escribe tu PIN para autorizar {qué} |
| approve.wrong | PIN incorrecto. Intenta otra vez. |
| pay.cashWith | Paga en efectivo con |
| pay.exact | Exacto |
| pay.splitPay | Dividir el pago |
| pay.paidToast | {mesa} cobrada. |
| shift.mine | Mi turno |
| shift.handOverFirst | Tienes {n} mesas abiertas. Pásalas a otro mesero antes de irte. (a line on Mi turno, TM-2046) |
| sync.offlineShort | Sin internet · se guarda aquí |
| sync.offlineExplain | Las ventas se guardan en este equipo y se suben solas cuando vuelva el internet. Los otros equipos no ven los pedidos nuevos hasta entonces. |
| sync.updateNeeded | Actualiza la app: no se suben ni llegan cambios |

## 11. Decided questions

All 12 decided: ERMO, 2026-12-15, each as recommended below. (The sections above still say
"open question N" or "asks whether"; read those as the decided answer here.)

1. **Does "Enviar" return to Mesas?** Decided: ERMO, 2026-12-15: **yes**, with "Volver a la mesa" in the
   toast (section 2). The alternative stays on the order and costs a tap at every send.
2. **May waiters collect at the table?** Today only `pos.pay` roles collect. Decided: ERMO, 2026-12-15: **a
   location setting, off by default**, "Los meseros pueden cobrar". It needs a contract change
   (the role table in `tamal_contracts.permissions`, or a setting the server reads), and the
   waiter's cash then needs its own shift or a hand-in to the cashier. Until then the phone shows
   **Imprimir cuenta**, not **Cobrar**. (#1449, proposed: the cash goes to the cashier by a hand-in:
   Caja's "Recibir", Mi turno's "Traes $X por entregar"; entry in `docs/decisions/pos-sync.md`.
   #1474, proposed: the close sheet lists the same "Recibir" rows; a close that leaves cash with a
   waiter is a manager's, and her Mi turno keeps showing it after the close.)
3. **Is the card reference required?** Today a card payment needs the last 4 digits or the
   approval code (#173, so no money is untraceable). Removing it saves 4 taps per card payment.
   Decided: ERMO, 2026-12-15: **optional for card, still required for transfer**; the corte lists card
   payments without a reference so the cashier can match them to the terminal's slip.
4. **A default option in a required group** (for example "Maíz" for tortilla). It makes a
   dish with a required choice 1 tap instead of 2. Decided: ERMO, 2026-12-15: **yes, after the MVP**: a small
   catalog contract change (`is_default` on an option) that both devs approve.
5. **Courses ("tiempos")**, hold and fire by course. Decided: ERMO, 2026-12-15: **not in the MVP**. "Send only
   some" (5.3) covers "the main course later" with no contract change; a `course` field on the
   line can come when a restaurant asks.
6. **Guests count.** Decided: ERMO, 2026-12-15: **optional chips in the order** (5.1), never a step before it. Confirmed 2026-12-19 (#1134): "skip it, optional"; a free table opens straight on the menu.
7. **Seats.** Decided: ERMO, 2026-12-15: **off by default**, on per location for restaurants that split by
   seat. When off, no seat strip shows.
8. **The icon rail on POS devices** (76 px instead of 232 px). Decided: ERMO, 2026-12-15: **yes on paired POS
   devices**; it gives the menu a fourth tile column at 1280 px.
9. **Undo instead of confirm** for moving a table and changing waiter. Decided: ERMO, 2026-12-15: **yes**; a
   join keeps no undo, so it asks once ("No se puede deshacer") or takes the PIN when dishes
   were sent.
10. **The PIN finds the person.** PINs are 4 to 6 digits and each person has their own length
    today, so without a picker the pad cannot tell when a PIN is complete, a short PIN can match
    the start of a longer one, and two equal PINs are ambiguous. For approvals (1 to 4 managers)
    decided: ERMO, 2026-12-15: **yes, only under a location rule**: every approver's PIN has the same length
    and no two are equal, checked when a PIN is set (a settings and contract change). The device
    then checks the PIN against each approver (PBKDF2, 200,000 iterations, about 0.2 to 0.5 s
    each on a cheap tablet, run in parallel), and five wrong tries lock the pad for a minute,
    because each guess is tried against every approver. Until then the picker stays (+1 tap on
    rows 14 and 16). For switching waiter on a shared tablet (10 to 30 people) decided **not
    yet**: keep tapping the name first, with the last 6 people who used the tablet at the top;
    measure on the H2 tablet before deciding.
11. **"Lo más pedido" first tab.** Decided: ERMO, 2026-12-15: **yes**, computed on the device from its last 14
    days; no contract change.
12. **Mi turno for waiters.** Decided: ERMO, 2026-12-15: **yes, read-only**, from the device's orders plus the
    server's when online; tip-outs and payroll stay out (PRODUCT.md "Not doing").
    Addition, proposed (#1576 "propina-tuya", 2026-12-26, ERMO to confirm): where waiters collect,
    her hand-in card says what of her money is hers, three lines: "Entrega $X al cajero (tus
    ventas en efectivo)", "Propinas en efectivo: $Y, son tuyas", "Propinas con tarjeta: $Z, te las
    paga el cajero al recibir" ("ya te las pagó" once paid). The cashier's one "Recibir" pays her
    own card tips from the drawer; nothing is shared between staff, so it is no tip-out.
    Addition, proposed (#1632 "como-tarjeta", 2026-12-26, waiter loop r16, ERMO to confirm): a cash
    tip taken at the register on her table is hers the same way: Caja lists it on her row ("Al
    recibir, págale $X de propinas en efectivo que entraron al cajón."), the same one tap pays it
    from the drawer, her card says "Propinas en efectivo en caja: $X, te las paga el cajero" ("ya te
    las pagó" once paid), the close waits for it, and the corte prints "Pagadas a meseros" and "Por
    pagar a meseros" under Propinas.
    Addition, proposed (#1708 "spei-caja", 2026-12-27, waiter loop r27, ERMO to confirm): a tip paid
    by transfer is hers like a card tip: Caja says "Al recibir, págale $X de propinas por
    transferencia del cajón.", the same one tap pays it, her card says "Propinas por transferencia:
    $X, te las paga el cajero al recibir". A voucher or "Otro" (vale) tip the same way, as "Propinas
    con otra forma de pago".

## 12. What a build agent must not do

- Add a confirm dialog where this file says the tap does the action.
- Show a server flag, a sync conflict or a held sale to a waiter.
- Block a tap because the device is offline.
- Ask for the manager's name when one PIN can identify them (question 10 is decided; the
  location must meet its rule), or drop the picker before then.
- Add a line from any path (face, Extras, Nota, Repetir) without its required options.
- Put a competitor's name, look or wording in the product.
- Change a flow's tap count upward without updating section 4 and saying why in the PR.

## 13. Sources

Public pages read for this design (2026-12-14). No account, trial or download was used.

Toast:

- https://support.toasttab.com/en/article/Starting-Sending-an-Order
- https://support.toasttab.com/en/article/New-POS-Experience-Ordering-Screens
- https://support.toasttab.com/en/article/New-POS-Managing-Tables
- https://support.toasttab.com/en/article/New-POS-Managing-Payments
- https://support.toasttab.com/en/article/Taking-Payments
- https://support.toasttab.com/en/article/Splitting-Checks-by-Item-1492811097734
- https://support.toasttab.com/article/Differences-Between-the-Send-Stay-and-Hold-Buttons
- https://support.toasttab.com/en/article/Discounting-Items-and-Checks
- https://support.toasttab.com/en/article/Voiding-Items-Payments-and-Checks
- https://support.toasttab.com/en/article/How-can-I-reprint-kitchen-tickets-for-an-order-that-was-already-sent-to-the-kitchen
- https://support.toasttab.com/en/article/Required-Optional-Modifiers
- https://support.toasttab.com/en/article/Declaring-Cash-Tips
- https://support.toasttab.com/en/article/Offline-Mode-Overview-1492794307880
- https://doc.toasttab.com/doc/platformguide/platformCompletingShiftReview.html
- https://doc.toasttab.com/doc/platformguide/platformOfflineModeLocalSync.html
- https://www.capterra.com/p/136301/Toast-POS/reviews/
- https://www.g2.com/products/toasttab-com/reviews

Polo (PoloTab):

- https://polotab.com
- https://polotab.com/soporte
- https://polotab.com/soporte/como-funcionan-mesas
- https://polotab.com/soporte/como-agrego-modificadores-a-mi-producto
- https://polotab.com/soporte/como-limito-accesos-de-cada-empleado
- https://polotab.com/soporte/como-funciona-la-polomini
- https://polotab.com/blog/corte-de-caja-restaurante
- https://polotab.com/blog/cobrar-con-tarjeta-restaurante-cafeteria-mexico
- https://polotab.com/blog/punto-de-venta-en-la-nube-para-restaurantes-mexico
- https://www.comparasoftware.com/polotab

Other POS used in Mexico, checked for public flow material and found none usable: Soft
Restaurant (https://www.capterra.es/software/200701/soft-restaurant), Parrot
(https://www.capterra.es/software/220120/parrot-software).
