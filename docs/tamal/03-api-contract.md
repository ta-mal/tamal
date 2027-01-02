# 03 - Tamal API contract (v0.34)

Change log: since TM-2039 this header no longer grows. Each contract PR's one-line note `packages/api-contracts/src/tamal_contracts/changes/contract/TM-<n>.md` is its change log (the lines below are the older ones, kept as written); the decision behind a change is a file in `docs/decisions/entries/`.

Date: 2026-12-02. Status: **proposed** (the version is counted from `changes/`, TM-1931; TM-1883, 2026-12-28, proposed, recommended
default (waiter loop r62) "nota-de-mesa": version only, a new shared vector `vectors/order_note.json` (two tablets editing a
table's note, `Order.note`, end alike in any order of arrival: its own clock `changed_at.note`, a clear is a change, a tablet
whose clock is behind writes 1 ms after the clock it replaces, the same note again changes nothing; section 5.1); no model or
route change, no migration, minimum app not raised; note `changes/contract/TM-1883.md`;
TM-1905, #1905, 2026-12-28, proposed,
recommended default (waiter loop r70): version only, a new shared vector `modifiers_repeated` in `vectors/totals.json` (an option
taken twice, `LineModifier.qty` 2, charges its `price_delta` twice inside the unit price, rounded once); no field, route or rule
change; no migration; minimum app unchanged; note `changes/contract/TM-1905.md`;
TM-1859, #1859, 2026-12-27, proposed,
recommended default "mas-vendido" (waiter loop r59): additive, `SalesRow.dish_refunds` (only on the total of `group_by` `item`), and
`GET /v1/reports/sales` answers `group_by` `item` from the POS bills (see "Today's sales"); no migration; minimum app unchanged;
note `changes/contract/TM-1859.md`;
TM-1800, 2026-12-28, #1800, proposed,
recommended default "descuentos-en-corte": additive; `ShiftReport.discount_items` (+ `discount_items_omitted`),
`discount_reasons`, `courtesy_reasons`, models `DiscountItem` and `ReasonTotal`, `CourtesyItem.table_label` (see "Discounts
on the corte"); no migration; minimum app not raised by this PR (note `changes/contract/TM-1800.md`);
TM-1824, #1824, 2026-12-27 (contract note `changes/contract/TM-1824.md`), proposed, recommended
default (waiter loop r51) "revertido-no-se-entrega": a waiter's cash at the table that was reversed is never cash she owes a drawer,
whoever reversed it on whatever device: one no receipt covers went back to the guest from her hand (in no `pending`, out of no drawer's
`expected_cash`); one a receipt of her own drawer covers stays out of that drawer (it gives it back) and is listed in the new
`HandIn.reverted` (additive, default 0); one another open shift received (`CashMovement.from_shift_id`, #1511) is given back by that
receiving drawer and listed on its corte. A drawer gives back only what its receipts that name such a payment, made before its
reversal, took in from her (their corrections applied; another shift's receipts only when they name her) after the live payments
they name; the rest went back from her hand. A closed shift keeps what its close counted: a reversal after it, by its `at` or stored by the server after the close
(`pos_payment.reversal_received_at`, #1560's clock), gives nothing back. Read from the documents alone (no new flag), so any order of
arrival on any number of devices ends the same; shared vectors `packages/api-contracts/vectors/shift_report.json`
(`hand_ins_cash_changed_to_card` and nineteen more). What a receipt took in follows its chain of corrections, as the drawer's
expected cash counts them, and a receiving drawer never gives back more than its expected cash says it took in. It replaces #1485's rule for cash reversed on the drawer's register before a receipt
(paid from the drawer, still hers), #1489's (paid from another register's open shift) and #1560's listing of such refunds after a close;
`payment_shifts` no longer carries the reversal's register's shift; no migration. Caja says "Ana entregó
$230.00 de un cobro revertido: devuélvelo o regístralo como ajuste." and the paper corte "De cobros revertidos". It raises the minimum app
(note `changes/min_app/TM-1824.md`: an older tablet keeps asking the waiter for that cash and counts the drawer short);
v0.241.0, 2026-12-28, #1854, proposed, recommended
default (waiter loop r58) "cerrar-en-cero": no field change, no migration, minimum app unchanged (0.41.0 on main); a bill its
discounts or courtesies leave at $0.00 closes with no payment ("Cerrar cuenta · $0.00"); its `closed` event's `data.line_ids`
names the lines that counted, its `by` needs `pos.pay`, and a bill closed with no payment standing that holds a line no
such close named, or whose such closes name more different lists than its reopenings plus one, is `sync_conflict`
(section 5.2); shared vectors `packages/api-contracts/vectors/close_at_zero.json`;
main is 0.223.0 (#1835) and open PRs claim up to 0.240.0, so this takes 0.241.0 (it was 0.199.0, 0.200.0, 0.210.0, 0.211.0,
0.222.0, then 0.231.0);
v0.223.0, 2026-12-28, #1830, proposed, recommended
default (waiter loop r52, design addition to 08 section 5.7): no field change; a table whose bill was joined into another table's
stays taken while that bill is open, and an order a tablet that had not heard of the join opened on it afterwards is stored and
flagged `sync_conflict` (section 5.1 rule 2g); the `merged_in` event's `data.from_table_ids` names the tables the joined bill
held; migration `20261229050000_pos_push_context_joined_tables.sql`; minimum app unchanged; HEADS-UP: 0.211.0 is on main and
open PRs claim up to 0.222.0 (#1885, #1858, #1783, #1848, #1841, #1861, #1782, #1833 and #1846 among them), so this takes 0.223.0;
v0.222.0, 2026-12-27, #1775, proposed, recommended
default (waiter loop r39): additive, order event kind `table_allergy` ("Alergia en la mesa", `pos.sell`, after #1810's
`change_corrected`; `data.allergens`, `note` what "Otra" is): the table's allergy is every such event of the order put
together (`tamal_pos_core.table_allergy`, vectors `table_allergy.json`), each one counting, and every dish of the order shows
it in the kitchen; an `allergy_checked` on a marked order lists the marks it saw (`data.table_allergy_ids`) and checks a dish
only when it names every mark; `LineAllergy.other`'s note is what the kitchen bar names; migration
`20261229000000_pos_table_allergy.sql`; minimum app 0.41.0 (an older Cocina would show a marked table's dishes with no
allergy; 0.36.0 is #1857's; open PRs claim up to 0.40.0); 0.211.0 (#1857) is on main and open PRs claim versions up to
0.221.0, so this takes 0.222.0 (it was 0.182.0, then 0.183.0, 0.186.0, 0.187.0, 0.191.0, 0.200.0, 0.207.0, 0.210.0 and
0.217.0); v0.211.0, 2026-12-27, #1851, proposed, recommended
default (waiter loop r57) "devolver-toda": additive, `DishRefundData.whole_bill_id` ("Devolver toda la cuenta": one
`dish_refunded` per payment, read as one refund, section 5.5's dish refund) and its line in the refund's PIN proof; no route
change, no migration; minimum app 0.36.0; 0.205.0 (#1825) is on main and open PRs claim up to 0.210.0, so this takes 0.211.0;
v0.205.0, 2026-12-27, #1822, proposed, recommended
default (waiter loop r50) "mesas-abiertas": additive, `ShiftReport.paid_on_open_orders`, `open_orders` (`OpenOrder`),
`open_orders_count` and `open_orders_due` (section 5.5 rule 4); the server's corte also reads the location's orders open at
its cut; shared vectors `shift_report.json`; no migration; minimum app not raised (0.32.0, #1814's: an older tablet prints its
own corte as before); 0.203.0 (#1814) is on main and open PRs claim versions up to 0.204.0, so this takes 0.205.0 (it was
0.191.0, then 0.192.0);
v0.203.0, 2026-12-27, #1810, proposed,
recommended default "corregir-cambio" (waiter loop r46): additive, the order event kind `change_corrected` ("Corregir
cambio" on a paid cash sale, `ChangeFixData`: the payment, its shift and the change the guest really got; the payment is
never rewritten; per payment the latest counted one by (`at`, id) stands and moves the drawer that counts the payment by
its `change` less the change given, money rule 14), `ChangeFix` and `ShiftReport.change_fixed`, `change_fix_items`,
`change_fix_items_omitted` ("Cambio corregido"); with no `authorized_by` only the payment's taker holding
`pos.cash_movement` while the server does not hold its shift closed as it first arrives (the server's record, never the
tablet's clock), else a manager's PIN (`pos.reopen`); one dated past the server's clock as it arrives (beyond the clock
skew tolerance, as a hand-over) or anything else is stored, marked `unproven`, in no drawer, and flags
the order `permission_missing`, never refused; a correction naming another shift than its payment's counts in no drawer
(#1772's rule); migration `20261228140000_pos_change_corrected.sql` (the enum value); minimum app 0.32.0 (0.199.0 is on
main, #1776; open PRs claim up to 0.202.0 and apps 0.31.0 to 0.37.0, but not 0.32.0, so this takes 0.203.0; it was 0.189.0,
then 0.197.0);
v0.199.0, 2026-12-27, #1776, proposed, recommended
default "caja-reloj-servidor": version only, a new shared vector `vectors/business_day.json` (the business date of an
instant: section 1, rule 4, the cutoff as the server sends it, `HH:MM:SS` with seconds and any fraction, compared to the
millisecond), run by the server's rule and the tablet's; no model or route change, no migration, minimum app unchanged
(0.30.0); 0.190.0 (#1806) is on main and open PRs claim versions up to 0.198.0, so this takes 0.199.0 (it was 0.188.0);
v0.190.0, 2026-12-27, #1806, approved by ERMO
2026-12-27 (waiter loop r45) "propina-quien-cobra": version only, for the new shared vectors
`packages/api-contracts/vectors/hand_over_tips.json` (a tip is whoever holds the table when the guest pays, by the counted
hand-overs, server `hand_overs.waiter_at` and the tablet's `waiterAt`); no model, route or rule text change, no migration,
minimum app unchanged (0.30.0); 0.186.0 (#1746) is on main and open PRs claim 0.187.0 to 0.189.0, so this takes 0.190.0;
v0.186.0, 2026-12-27, #1737, proposed, recommended
default (waiter loop r34, design addition to 08 section 5.5) "cuenta-activa": no field change, no migration; client rule 5 lets a
device move one dish of a split by dish onto another check ("Pasar a Cuenta 2") after a payment stood on another check, when no
payment stands on the dish's checks nor on the one it goes to: the line's `check` fact (`check_id`, `share_check_ids` emptied,
`changed_at.check`), nothing else, with a `split_changed` event whose `data.moved` names the line and `data.to` the check's `seq`;
a device puts a new dish of a split by dish on the check the waiter picked (never one with a payment standing); shared vectors
`packages/pos-core/tests/vectors/active_check.json` (`tamal_pos_core.active_check`, the tablet's `activeCheck.ts`); the server
merges a move as any change of that fact, never refusing, and flags `sync_conflict` a check paid more than it now owes and a
dish put on a check after that check was charged, while it still owes (`moved_onto_paid`); minimum
app unchanged (0.30.0, #1772's: an older tablet reads the moved dish where it is); 0.185.0 (#1772) is on main and 0.183.0
and 0.184.0 are claimed by open PRs #1783 and #1782, so this takes 0.186.0 (it was 0.170.0, then 0.175.0, 0.180.0 and
0.183.0);
v0.185.0, 2026-12-27, #1760, proposed,
recommended default "corrige-su-cajon": no model or route change; migration `20261227200000_pos_expense_own_drawer.sql`
(a cash out's expense counts only the corrections of its own shift and location, as its drawer does); a correction of a movement the
server holds in another shift is a manager's (`permission_missing` without `pos.reopen`); a correction counts in its drawer's
expected cash only when its chain of corrections reaches a movement of that drawer other than a `tip_payout` (money rule
14): one whose chain reaches a payout or a correction marked `tip_amount_mismatch`, leaves the drawer (a movement of
another drawer, one the server does not hold yet, never sent or refused) or loops counts nowhere, read from the drawer's
own movements alone, so it ends the same in any order of arrival (a correction of another drawer's payout pushed before
the payout included); `tip_amount_mismatch` marks a correction whose chain, as the server holds it when it arrives,
reaches a payout or a marked correction (the push reads up to 16 links past its target); shared vectors
`packages/pos-core/tests/vectors/uncounted_corrections.json`; minimum app 0.30.0 (an app before it adds such corrections
to its "Efectivo en caja ahora" and its close's "Debía haber"; app 0.29.0 is #1744's, on main, and 0.31.0 is claimed by
open PR #1783); 0.182.0 (#1757) is on main and 0.183.0 and 0.184.0 are claimed by open PRs #1746, #1783 and #1782, so
this takes 0.185.0 (it was 0.179.0, then 0.182.0); v0.182.0, 2026-12-27, #1757, proposed, recommended
default (waiter loop r36) "ventas-hoy": additive, `GET /v1/reports/sales` takes `start` and `end` together or neither (then the
location's business day now, by the server's clock and the corte's cutoff), and `group_by` `hour` and `staff` are worked out
from the POS bills (a manager's "Ventas de hoy" on the tablet), see "Today's sales"; no migration; minimum app unchanged
(0.29.0, #1744's); 0.181.0 (#1744) is on main and open PRs #1772 and #1746 claim 0.179.0 and 0.180.0, so this takes 0.182.0
(it was 0.177.0, then 0.181.0); v0.181.0, 2026-12-27, #1744, proposed, recommended
default "cortesia-por-plato" (waiter loop r35): additive, `Discount.qty` (only on a courtesy): how many of the line's units
are free, absent for the whole line; money rule 4; the discount PIN proof's value signs it (section 5.7); the corte's courtesy
rows count the units freed; no migration; minimum app version 0.29.0 (an older tablet ignores `qty` and frees the whole
line); 0.178.0 (#1735) is on main and 0.179.0 and 0.180.0 are named by open PRs #1772 and #1746, so this takes 0.181.0
(it was 0.171.0, then 0.174.0, then 0.177.0; app 0.27.0 is #1725's, 0.28.0 is #1728's, 0.30.0 is named by #1772);
v0.178.0, 2026-12-27, #1728, proposed, recommended default
(waiter loop r32) "agotado-por-hoy": additive, `ItemAvailabilityRequest.until` (`day_end` "Por hoy", the default, or `removed`
"Hasta que lo quite", whose manager proof signs `item_sold_out_kept`), `MenuItem.sold_out` and `ItemAvailability.sold_out`
(`SoldOut`: `since`, `ends_at`, `by`); a mark "Por hoy" ends by itself at the start of the location's next business day (its
`business_day_cutoff`), decided by the server, and `is_available` is read on the server's clock (section 5.11); migration
`20261227160000_pos_sold_out_day.sql`; minimum app 0.28.0 (an older app keeps showing a dish "Por hoy" agotado after the day
starts until someone marks it again); 0.176.0 (#1759) is on main and 0.174.0, 0.175.0 and 0.177.0 are claimed by open PRs
#1752, #1746 and #1763, so this takes 0.178.0 (it was 0.168.0, then 0.172.0);
v0.176.0, 2026-12-27, #1758, proposed,
recommended default "pago-sin-corregir": no model or route change; a correction that points at a `tip_payout`, directly or
through other corrections of the same drawer, or that the server marked `tip_amount_mismatch` on arrival, is in no drawer's
expected cash (money rule 14), and `tip_amount_mismatch` also marks such a correction when the server holds its payout;
shared corte vector `drawer_tips_payout_corrected`; v0.173.0, 2026-12-27, #1743, proposed, recommended
default "fondo-solo-reabre" (keeps the blind count): no schema change; `GET /v1/shifts` and `GET /v1/sales/review` leave a
shift still open out for a caller without `pos.reopen` (support), since its floats complete what its drawer should hold;
counted shifts are listed as before; migration `20261227150000_pos_pin_session_day_index.sql` (an index for "Who works
today"); minimum app unchanged (0.27.0, #1725's); 0.171.0 (#1725) is on main and 0.170.0, 0.171.0 and 0.172.0 are claimed by
open PRs #1746, #1752 and #1735, so this takes 0.173.0;
v0.171.0, 2026-12-27, #1725, proposed, recommended
default (waiter loop r31) "combo-por-estacion": additive, a modifier option may name the station its part goes to
(`ModifierOption.station_id`, `ModifierOptionInput.station_id`: one of the tenant's stations, else `422 options`; null: the
dish's station) and a line's modifier carries it when it differs from the station the dish goes to on the selling device
(`LineModifier.station_id`); each station
gets its part of a combo, and a "Listo", a Rehacer and a cancellation are per part; see section 5.14; shared vectors
`combo_parts.json`; migration `20261227130000_modifier_option_station.sql`; minimum app 0.27.0 (an app before it sends the
whole combo to the dish's station, so Barra never hears about the drink, shows the whole combo on Barra's screen, and its
Cocina screen and tile read the combo ready once Barra marks only the drink; app 0.26.0 is
#1714's; 0.169.0 (#1736) is on main and open PRs #1735 and #1746 claim 0.168.0 and 0.170.0, so this takes 0.171.0 (it was
0.167.0) and app 0.27.0); v0.169.0, 2026-12-27, #1736, proposed, recommended
default "caja-con-fondo" (waiter loop r33): additive `GET /v1/locations/{id}/staff-today` (`StaffToday`, `StaffTodayList`), who
typed a PIN at the location this business day, answered only to who may reopen (`pos.reopen`), see "Who works today"; no
migration; minimum app unchanged (0.26.0); 0.166.0 (#1714) is on main and 0.167.0 and 0.168.0 are claimed by open PRs #1729
and #1735, so this takes 0.169.0;
v0.166.0, 2026-12-27, #1714, proposed, recommended
default "en-espera" (waiter loop r29, design addition): additive, `OrderLine.held` (default false; a dish the waiter keeps
back from Enviar, "En espera") with its clock `OrderLine.changed_at.hold`; a line is on hold only while it is also unsent,
not voided and not replaced, so a send wins over a hold in any order of arrival; section 5.13; migration
`20261227120000_pos_line_hold.sql` (after #1649's `20261227110000`); minimum app version 0.26.0 (an older tablet ignores
`held`, shows the held dishes as plain unsent ones and its Enviar sends them; 0.24.0 is #1712's, app 0.25.0 is #1703's);
0.165.0 (#1703) is on main, so this takes 0.166.0 (it was 0.162.0, then 0.163.0 and 0.164.0);
v0.165.0, 2026-12-27, #1689, proposed (security
follow-up of #1679): the manager's PIN proof of a `dish_refunded` signs its money and dishes with its own message,
`pin.dish_refund_authorization_message` ("tamal/pin-authorization/v4", subject `dish_refund`: the event, its `at`, the order, the
cycle, the payment, the drawer `shift_id`, the amount, the tip, the dishes `line_id:qty` in the event's order with each quantity in
its shortest form, the reason or `-`; vectors `dish_refund_pin.json`); a proof that does not check (the v3 event proof included)
marks the event `unproven` and flags `identity_unverified`, never refused; a new `dish_refunded` whose `authorized_by` is missing
or lacked `pos.void` is marked `unproven` too; `DishRefund.unverified` (additive) is that mark on the corte row, printed
"revisar"; a refund whose `shift_id` is no shift of the order's location the server holds or the push brings flags
`sync_conflict`; no migration; app 0.25.0, minimum app unchanged by this (0.24.0, #1712; a tablet before 0.25.0 still signs a
refund with the v3 event message, so its refunds are stored, marked and flagged); 0.164.0 is on main (#1715), so this takes
0.165.0 (it was 0.153.0, 0.155.0, 0.159.0, then 0.163.0);
v0.164.0, 2026-12-27, #1712, proposed, recommended
default (waiter loop r28, change to design 08 section 5.10) "listo-por-platillo": additive, a cook marks one dish of a Cocina
ticket done (a `kitchen_ready` naming only its line) and takes one dish back with an optional `kitchen_recalled.data.line_ids`
(only those dishes of the "Listo" events it names; the rest of each, and its `remake_ids`, still count; left out or null, the
whole "Listo"); see "A 'Listo' taken back"; shared vectors `kitchen_recall.json` and `remake_replaces.json`; no migration;
minimum app 0.24.0 (an app before it reads a dish taken back as its whole "Listo" taken back: its Cocina shows the ticket's
other dishes as still to cook and its tile never says "Lista para servir" for it, and its Rehacer of a dish still done would
replace instead of being a REHACER of its own; 0.23.0 is #1695's on main); 0.163.0 (#1695) is on main and open PRs #1703
and #1717 name 0.163.0, so this takes 0.164.0 (it was 0.162.0 until #1700 merged above it);
v0.163.0, 2026-12-27, #1695, proposed, recommended
default (waiter loop r26, design addition) "agrupar-asientos": no field change; money rule 9 now divides the dishes that exactly the
same checks share as one pool, once (net, IVA and discount each, the first check by `seq` taking the leftover centavos), so checks
grouped by "Juntar cuentas" (every dish only theirs shared by all of them, `tamal_pos_core.seat_groups`, shared vectors
`seat_groups.json`) pay equal parts to the centavo; a pool of one dish divides as before; client rule 5.3.5 lets a device group
checks with no payment standing after another check was paid; no migration; minimum app version 0.23.0 (an older tablet divides
each shared dish alone, so grouped seats would owe it other centavos than the server; 0.21.0 is #1649's on main, 0.20.0 and
0.22.0 are claimed by #1703 and #1715); 0.161.0 (#1708) is on main, 0.162.0 is claimed by open PR #1715, so this takes
0.163.0 (it was 0.153.0, then 0.155.0, 0.157.0 and 0.161.0);
v0.161.0, 2026-12-27, #1708, proposed, recommended
default "spei-caja" (waiter loop r27, extends #1576 and #1632): rule text only, no field or route change: a tip paid by
`transfer`, `voucher` or `other` is owed to the waiter like a card tip (`tip_payout.owed_by_drawer`), so a `tip_payout` pays
it, `ShiftReport.tips_owed_to_waiters` counts it and a payout naming it is no longer `tip_not_theirs`; a `qr` tip is not
(yet); shared corte vector `drawer_tips_not_cash`; no migration; minimum app unchanged (0.21.0); 0.160.0 (#1649) is on main
and open PRs #1700 and #1703 claim 0.157.0 and 0.159.0, so this takes 0.161.0 (it was 0.157.0);
v0.160.0, 2026-12-27, #1649, proposed, recommended default
"para-cuando" (waiter loop r18, design addition): additive, `Order.pickup_at` (when the guest comes for a take-out, by the clock of the
device that set it, with its clock `changed_at.pickup`), `Order.pickup_due_at` (the server's, ignored on push: `pickup_at` on the
server's clock) and order event kind `kitchen_fired` ("Mandar ya", `pos.sell`, after #1679's `dish_refunded`); a take-out for
later is held from every Cocina screen until `KITCHEN_LEAD_MINUTES` (15) before `pickup_due_at`, section 5.12; migration
`20261227110000_pos_order_pickup.sql` (after #1683's `20261227100000`); minimum app version
0.21.0 (an older tablet's Cocina would show it at once; 0.13.0, 0.15.0, 0.17.0 and 0.19.0 are #1673's, #1685's, #1684's and
#1698's, 0.18.0 and 0.20.0 are named by open PRs #1700 and #1703); 0.148.0, 0.149.0, 0.151.0, 0.153.0, 0.155.0 and 0.158.0
went to #1676, #1690, #1684, #1694, #1683 and #1698, and open PRs #1700, #1710 and #1703 name 0.157.0 and 0.159.0, so this
takes 0.160.0 (it held 0.147.0 until #1676 merged first, then 0.152.0 and 0.156.0 until #1694 and #1698 merged above them);
v0.158.0, 2026-12-27, #1693, proposed, recommended
default (waiter loop r25; design 08 section 5.7 row 17): an order with no table (a bar tab) moves to a free table as any move,
no PIN: `table_id`/`table_label` with `changed_at.table`, `channel` to `dine_in` with `changed_at.channel`, and a `table_changed`
with no `from_*` table and `data.from_channel`; its "Deshacer" is a `table_changed` with no `to_*` table and `data.to_channel`;
every move to a table writes `channel` `dine_in` with a new `changed_at.channel` (also when it already says so), so a tablet that
missed a "Deshacer" cannot leave a take-out channel on a table; a `table_changed`'s `by` now needs `pos.sell` (stored and flagged
`permission_missing` without, section 5.2); a cash tip rung into a drawer is owed to the waiter only when the order had a table
when it was paid (its `table_changed` events, `tamal_pos_core.line_origins.table_when`), not by the table it has now
(#1643's first half; shared vector `drawer_tips_table_when_paid`); no migration;
minimum app 0.19.0 (an app before it reads a drawer tip by the table the order has now, so its "Por pagar a meseros"
would list the tip of a tab seated after it was paid; 0.17.0 is on main, 0.18.0 and 0.21.0 are claimed by #1700 and #1650);
0.155.0 (#175) is on main and open PRs #1650 and #1700 claim 0.156.0 and 0.157.0, so this takes 0.158.0 (it was 0.151.0,
then 0.153.0, then 0.154.0);
v0.155.0, 2026-12-27, #175, proposed, recommended
default "recontar-pin" (keeps design 08 section 6.2's blind count): additive, `ShiftClose.authorized_by` and
`authorization_proof`; the closer's recount stands only with another manager's PIN proof of it, else it is stored, held and
flagged `permission_missing` (section 5.1 rule 6); migration `20261227100000_pos_recount_approval.sql`; minimum app unchanged;
0.153.0 (#1686) is on main and open PRs #1650, #1700, #1703 and #1698 claim up to 0.154.0, so this takes 0.155.0 (it was
0.146.0, then 0.149.0);
v0.153.0, 2026-12-26, #1686, proposed, recommended
default "corte-con-detalle" (waiter loop r24): `ShiftReport` lists each void (`void_items`, `VoidItem`), remake
(`remake_items`, `RemakeItem`) and reversed payment of its drawer (`reversed_payments`, `ReversedPayment`, with
`reversed_payments_count` and `reversed_payments_amount`) with the dish or payment, the amount, the reason, who did it, who
allowed it and when, each list at most 50 with an `*_omitted` count, like `courtesy_items`; additive, no migration, minimum app
unchanged; the tablet works out the same lists (`apps/app/src/local/corteDetail.ts`, shared vector case `corte_detail`); who
sees them is the report's rule (section 5.5, the blind count): an open shift only for `pos.reopen`; HEADS-UP: 0.151.0 is on
main, 0.152.0 is claimed by open PR #1650 and 0.146.0 by #1683, so this takes 0.153.0 (it was 0.149.0, then 0.150.0);
v0.151.0, 2026-12-26, #1679, proposed, recommended
default "devolver-platillo" (waiter loop r23, design addition): additive, the order event kind `dish_refunded` ("Devolver un
platillo" on a closed bill; `data` is `DishRefundData`: `payment_id`, `shift_id`, `items`, `amount`, `tip`, `cycle`; a manager's PIN
proof like a cancel's, `authorized_by` needs `pos.void`); the amount is each dish's `amounts.net` shared by unit with the leftover
centavos to the first units, in the order of the line's refunds (`tamal_pos_core.dish_refund`, the app's `dishRefund.ts`, vectors
`dish_refund.json`); a refund over what is left on its payment or of its dishes, or with another amount, is stored and flags
`sync_conflict`, never refused; the bill and its payments are never rewritten; `ShiftReport.dish_refunds`, `dish_refund_tips`,
`dish_refund_items` (`DishRefund`), `dish_refund_items_omitted`, by the drawer the refund names (`drawer_of`'s rule; a cash one
leaves `expected_cash`); a tip given back is owed to nobody and one already paid out is listed in `tips_paid_reversed` (#1592);
migration `20261227020000_pos_dish_refunded.sql` (the enum value); minimum app 0.17.0 (0.15.0 is on main, 0.16.0 is claimed by #1650); 0.149.0 (#1685) is on main and 0.146.0 and 0.150.0
are claimed by open PRs #1683, #1694 and #1650, so this takes 0.151.0 (it was 0.147.0, then 0.150.0);
v0.149.0, 2026-12-26, #1685, proposed (follow-up
of #1673's "reemplazar"): additive, optional `served.data.remake_ids` (the REHACERs a "Lista para servir" served), and a counted
`served` finishes what it served in the remake rule like a counted `kitchen_ready`, so a remake of a dish already served is a
dish of its own (section "A remake replaces a ticket still open"); no migration; minimum app version 0.15.0 (an older tablet's
"Lista para servir" of a replaced dish names no REHACER and would bring the replaced ticket back on Cocina; 0.14.0 is claimed by
#1684); open PRs #1683, #1684 and #1650 claim 0.146.0 and 0.147.0, below main's 0.148.0, so this takes 0.149.0;
v0.148.0, 2026-12-26, #1673, proposed, recommended
default (waiter loop r22, design addition to design 08 section 5.6) "reemplazar": additive, a `line_remade` replaces its dish's
first ticket while no counted `kitchen_ready` names the dish, and the optional `line_remade.data.replaces` names the earlier remake
of the same dish it replaces while no counted `kitchen_ready` names that one in `remake_ids` (`tamal_pos_core.replacements`, shared
vectors `remake_replaces.json`; section "A dish made again"); no migration; minimum app version 0.13.0 (an older Cocina shows the
replaced ticket live beside the REHACER); 0.145.1 (#1669) is on main and 0.146.0 and 0.147.0 are claimed by open PRs #1683,
#1684 and #1650, so this takes 0.148.0 (it was 0.144.0, then 0.146.0);
v0.145.1, 2026-12-26, #1669, proposed, recommended
default "retiro-contado" (keeps design 08 section 6.2's blind count): no field changes, no migration; a new shared vector,
`blind_drop.json`: while a shift is open, the amount of a drop to the safe someone else made in a drawer is only for someone who
may reopen (`pos.reopen`), her own drop always (she chose it), a correction of a drop following it; the rule is
`tamal_pos_core.blind_count.may_see_drop_amount` and `hidden_drop_amounts`; minimum app unchanged; HEADS-UP: 0.145.0 (#1670) is
on main and 0.142.0, 0.144.0 and 0.146.0 are claimed by open PRs #1650, #1676 and #1683, so this takes 0.145.1 (it was 0.143.1);
v0.145.0, 2026-12-26, #1664, proposed, recommended
default "cocina-agota" (waiter loop r21, design addition): permission `pos.sold_out` (owner, admin, manager, kitchen; not cashier,
waiter or support): mark a dish sold out and back; `ItemAvailabilityRequest.pin_session`, the marking person's own PIN session in
place of a manager's `authorized_by` and proof, so a cook marks from Cocina with no manager's PIN (section 5.11); `authorized_by`
and `authorization_proof` become optional (one way or the other, never both); a manager's PIN needs `pos.sold_out` in place of
`pos.void`; migration `20261226235000_pos_sold_out_permission.sql`; minimum app unchanged; HEADS-UP: 0.143.0 (#1668) is on main
and 0.143.1 and 0.144.0 are claimed by open PRs #1675, #1676 and #1650 (#1650 also takes migration 20261226230000), so this
takes 0.145.0;
v0.143.0, 2026-12-26, #1666, proposed, recommended
default "conteo-ciego" (keeps design 08 section 6.2's blind count): the report of a shift still open holds what its drawer should
hold, so `GET /v1/pos/shifts/{id}/report` (a device token, which names nobody) answers an open shift `403` `forbidden`, and
`GET /v1/shifts/{id}` answers it only to someone who may reopen (`pos.reopen`), `403` to any other reader (support included); a
counted shift is answered as before; the rule is `tamal_pos_core.blind_count.may_see_drawer_cash`, and the tablet shows the
drawer's figure by the same rule (vectors `blind_count.json`); no schema change, no migration; minimum app unchanged (no app
reads the device route); HEADS-UP: 0.138.0 (#1662) and 0.139.0 (#1667) are on main and 0.141.0 and 0.142.0 are claimed by open
PRs #1670 and #1650, so this takes 0.143.0; v0.139.0, 2026-12-26, #1469, proposed:
additive, `PurchaseSummary.goods` (what a purchase brings in, so the app asks when the same goods were typed by hand),
`PurchaseConfirm.same_goods` (typed by hand and cancelled in the same step, all or nothing), `PurchaseConfirm.location_id` (where the invoice was reviewed: `409` when its draft moved to another location) and
`CancelPreview.stock_stays` (what was counted since: cancelling does not change it), no migration, minimum app version unchanged;
HEADS-UP: open PRs #1650 and #1668 claim 0.139.0 and 0.140.0;
v0.138.0, 2026-12-26, #1658, proposed, recommended
default (waiter loop r20, design addition): additive, the order event kind `kitchen_recalled` ("Volver a cocina" on a ticket of
Cocina's "Listas", `{station_id, event_ids}`: the `kitchen_ready` events it takes back, never rewritten; its `by` needs `pos.kitchen`,
else `permission_missing`; it counts by "Listo"'s rule, `unproven` and the staff list; `tamal_pos_core.kitchen_ready_lines`, shared
vectors `kitchen_recall.json`; section "A 'Listo' taken back"); migration `20261226180000_pos_kitchen_recalled.sql` (the enum value);
minimum app version unchanged (an older tablet ignores the event and keeps reading the ticket ready until it reloads); HEADS-UP:
0.134.0 (TM-1626, #1638), 0.136.0 (TM-1592, #1657) and 0.137.0 (TM-1656, #1661) are on main and 0.135.0 is claimed by #1650,
so this takes 0.138.0; v0.137.0, 2026-12-26, #1656, proposed, recommended
default "retiro-fuerte" (waiter loop r19, design addition): a cash drop to the safe is a `withdrawal` with the reserved reason
`SAFE_DROP_REASON` ("safe_drop"); it leaves the drawer as any withdrawal (rule 14), with the same `pos.cash_movement` rule and
manager's PIN proof; `ShiftReport.safe_drops` sums this shift's drops (each less its corrections, never below 0) and
`safe_drops_over`, on a corte with drops, says how far `expected_cash` is below zero, blaming no one movement (a drop of more than
the drawer held is stored, never refused, and flagged there), both read from the documents alone; the corte prints "RETIROS A CAJA FUERTE" apart from bank deposits and other
cash outs; no migration; minimum app unchanged, 0.11.0 (an older tablet counts a drop as the withdrawal it is, so its drawer stays
right, and names its reason by the code); HEADS-UP: 0.134.0 (TM-1626, #1638) and 0.136.0 (TM-1592, #1657) merged first and 0.135.0
is claimed by open PR #1650, so this takes 0.137.0; v0.136.0, 2026-12-26, #1592, proposed, recommended
default "pagada-sin-ganar": a payment reversed or refunded after (or before) a standing `tip_payout` paid its tip keeps that tip
paid (owed to nobody again, no payout undone); `ShiftReport.tips_paid_reversed`, `tips_paid_reversed_items` (`TipPaidReversed`:
the waiter, the payout, the tip, the folio) and `tips_paid_reversed_omitted` list it on the corte of the payment's drawer, for a
manager to decide, read from the documents alone so any order of arrival ends the same; no migration; minimum app unchanged (an
older tablet reads the corte without the new fields); HEADS-UP: 0.134.0 merged first (#1638) and 0.135.0 is claimed by an open PR
(#1650), so this takes 0.136.0; v0.134.0, 2026-12-26, #1626, proposed, recommended default:
additive, `SyncFlag.sold_out_sent`: a line the server first learns was sent (`sent_at`) at or after the instant its dish was marked
agotado at the order's location (`menu_item_location.availability_changed_at`; any send when the mark has no instant) is stored as
sent, never refused, and flags the order (a flag that happened: it stays when the dish comes back; it holds nothing); shown to the
kitchen (Cocina marks the dish while it is still agotado) and to managers, never to the waiter; migration
`20261226170000_pos_sold_out_sent.sql` (the flag in `app.sync_flags()`, and `app.pos_push_context` answers the push's dishes held
agotado); minimum app version unchanged (0.11.0); HEADS-UP: reserved as 0.130.0, but 0.130.0 (TM-1621, #1624) and 0.131.0
(TM-1618, #1628), 0.132.0 (TM-1464, #1645) and 0.133.0 (TM-1632, #1637) merged first, so this takes 0.134.0 (migration
20261226170000, after #1654's 20261226160000 and #1650's claimed 20261226150000); v0.133.0, 2026-12-26, #1632, proposed, recommended
default "como-tarjeta" (waiter loop r16, extends #1576): a cash tip taken into a drawer (not `Payment.at_table`) by someone other
than the waiter who held the table when it was paid is owed to that waiter like her card tips: a `tip_payout` to her pays it, by the
same rules (#1591's `pays`, #1602's verified hand-overs; to anybody else it pays nothing and is flagged `tip_not_theirs`, as is one
naming a payment the server holds as reversed); a cash tip she took at the table, rang into a drawer herself, or of a sale with no
table (`Order.table_id` null; since v0.158.0, #1693, no table when it was paid, by its `table_changed` events), is owed by nobody as before; `ShiftReport.tips_paid_to_waiters` (this shift's
payouts) and `tips_owed_to_waiters` (where waiters collect: its tips the drawer owes and no standing payout of any drawer paid); no
migration; minimum app unchanged, 0.11.0 (an older tablet neither offers nor counts a payout of a cash tip, and reads one as cash
out, so its drawer stays right); HEADS-UP: reserved as 0.130.0, but 0.130.0 (TM-1621, #1624) and 0.131.0 (TM-1618, #1628) merged
first and 0.132.0 went to TM-1464 (#1645), so this takes 0.133.0; v0.132.0, 2026-12-26, #1464, proposed:
additive, `newest_first` in `GET /v1/inventory/movements` (the last to happen first; by default as they were written), no migration,
minimum app version unchanged; v0.131.0, 2026-12-26, #1618, proposed, recommended default
(waiter loop r13): additive, `OrderLine.share_check_ids`: a dish two or more checks share in equal parts, each check paying its part of
the dish's total, IVA and discount, the checks by `seq` and the first taking the leftover centavos (money rule 9, shared vectors
`shared_dish_*`); part of the line's `check` fact (clock `changed_at.check`, section 5.1); ignored in an equal split; migration
`20261226120000_pos_line_share_checks.sql`; minimum app version 0.11.0 (an older tablet bills such a dish whole to its first check and
would save a split that moves it off the checks that share it; "Por mesa de origen" splits by table again, unsharing); 0.129.0
(TM-1597, #1601) and 0.130.0 (TM-1621, #1624) merged first, so this takes 0.131.0;
v0.130.0, 2026-12-26, #1621, proposed, recommended default
(waiter loop r14): no field change, no migration; which table each dish of a joined bill came from is read from the join's own facts
(`merged_in` `from_order_id` and `copy_of`, the bills' tables and `table_changed` events; a dish rung after the first join of another
table is shared), the same on the server (`tamal_pos_core.line_origins`) and the tablet (shared vectors `line_origins.json`); "Por mesa
de origen" is a split by dish like any other (5.3 rule 17, "Where a joined dish came from"); minimum app version unchanged (an older
tablet shows no origins and saves the split it reads); HEADS-UP: reserved as 0.128.0, but 0.129.0 (TM-1597, #1601) merged first, so
this takes 0.130.0; v0.129.0, 2026-12-26, #1597, proposed, recommended
default "rehacer-libre": the order event kind `line_remade` ("Rehacer" on a sent dish, `{line_id, station_id}`, `note` = what
changes, optional `reason_code` from `REMAKE_REASONS`; added by id, its person needs `pos.sell` and is proven like any event; no
amount changes), `OrderEvent.waste_cost` (the server's, set once when it first stores a `line_remade`: the dish's recipe cost on
the order's business date x the line's quantity, null without one; a device's value is ignored), `kitchen_ready.data.remake_ids`
(a REHACER ticket's "Listo") and `ShiftReport.remakes_count` / `remakes_cost` / `remakes_without_cost` (the remakes of the orders
counted as sales); migration `20261226110000_pos_line_remade.sql`; minimum app unchanged, 0.10.0 (an older Cocina ignores the
remake, the remaking tablet prints its paper); HEADS-UP: reserved as 0.122.0, but 0.122.0 to 0.124.0, 0.126.0 and 0.127.0 merged
first and 0.128.0 is claimed by #1624 (TM-1621), so this takes 0.129.0; v0.127.0, 2026-12-26, #1602, proposed, recommended default:
who held an order (whose card tips are whose) is read from the hand-overs the server can verify, never `assigned_to`: a `waiter_changed`
counts when it is not marked `unproven` (the server now also marks one whose `by` is neither its `from`, its `to` nor holds `pos.reopen`)
or a manager vouched for it, and its `from` held the order by the ones counted before it, chained from `opened_by`; the rest, and an
`assigned_to` they do not back, flag the order `hand_over_unverified` (a state flag; holds nothing); one dated ahead of the server's
clock is marked too, and a payout of a tip they leave in doubt is flagged `tip_not_theirs`; migration
`20261226100000_pos_hand_over_unverified.sql`; minimum app version unchanged (0.10.0); 0.126.0 (TM-1539, #1615) merged first;
v0.126.0, 2026-12-26, #1539 items 4 and 7, proposed,
recommended default: no field change; migration `20261226090000_pos_line_void_received.sql` keeps the server's receipt of each line's
void; a take-off the server held before the carry's push, or stored before the fold's `merged_in` event, counts as before them whatever
the stamps say; a fold's own `merged` move put back over a held take-off raises no `identity_unverified`; the device that rang a dish
carries a take-off standing on the folded bill without comparing stamps (5.1 rule 2f, "The server's receive times order a take-off");
minimum app version unchanged (an older device still compares stamps and leaves such a copy for a manager, as before); HEADS-UP: 0.124.0
(TM-1610, #1611) merged first and 0.125.0 is claimed by #1616 (TM-1602), so this takes 0.126.0; v0.124.0, 2026-12-26, #1610, proposed, recommended default
(ERMO did not answer): no field changes, no migration; the no-PIN "Deshacer cobro" covers the charger's own `card` payment too, for a
terminal that failed after Cobrar, with wider windows (button 60 s, dates 90 s, server receipt 120 s; section 5.1 rule 2e; shared vectors
`vectors/undo_charge.json`); minimum app version unchanged (an older tablet never makes a card undo and reads one like any reversal);
0.122.0 (TM-1565, #1598) and 0.123.0 (TM-1591, #1607) merged first;
v0.123.0, 2026-12-26, #1591, proposed, recommended default:
a `tip_payout` pays only the card tips of the waiter it names, the one who held the order when the payment was made (`waiter_changed`
events and `opened_by`, never `assigned_to` alone), read alike by every device and the server; three `happened` flags set on a payout when it arrives and the
server holds the payments it names: `tip_not_theirs`, `tip_amount_mismatch`, `tip_paid_self` (the last needs no payment); payouts are
matched against payouts and receipts against receipts (`duplicate_hand_in`); migration `20261226060000_pos_tip_payout_checks.sql`;
HEADS-UP: 0.121.0 (TM-1580, #1596) and 0.122.0 (TM-1565, #1598) merged first, so this takes 0.123.0; minimum app version unchanged
by it (0.10.0, #1596; an older app still reads any standing payout as paying the tip it names); v0.122.0, 2026-12-26, #1565 and #1539, proposed, recommended
default (ERMO did not answer): no field change, no migration; the corte's carry tie (5.5): a join's carry of a carried void the corte
tied to its take-off is tied to that carry, so a chained carry counts once (a carry tied to a carry backs none); a copy is a version's
copy only under the id made from the version and its order, on the carry's order and the take-off's; a carry reads only the take-offs of
its own dish and version; a birth in `data.copy_of` (rule 10) counts only in one strict RFC 3339 form (upper-case `T` and `Z`, whole
seconds, at most six digits of fraction, `Z` or `+hh:mm`, a real date and time, 1970 to the calendar's last instant), compared to the
microsecond on the device too, and only in an entry whose `copy`, `dish` and `line` are canonical UUIDs; a tied carry is left out by its
order and line; minimum app version unchanged by this version (an older device's own corte counts a chained carry twice, and reads a
birth in another form, until it updates; no device writes one); HEADS-UP: 0.120.0 (TM-1576, #1589) and 0.121.0 (TM-1580, #1596)
merged first, so this takes 0.122.0; v0.121.0, 2026-12-26, #1580, proposed, recommended default:
additive, the order event kind `event_vouched`: a manager vouches, with their PIN every time, for an event the server marked `unproven`
(`data`: `{event_id, cycle}`; `authorized_by` needs `pos.void`); the marked event keeps its mark and a `kitchen_ready`, `allergy_checked` or
`served` so vouched counts again; a vouch the server could not prove, or whose authorizer lacks `pos.void`, is stored, flagged and marked
itself; a marked `served` no longer counts either (section "Dishes ready"); migration `20261226050000_pos_order_event_vouched.sql`;
HEADS-UP, minimum app version 0.10.0 (`render.yaml`; Render needs the new value on deploy; 0.9.0 is TM-1576's): an
older tablet ignores the `unproven` mark and trusts a forged cook's "Listo" or "Revisado", and knows no vouch; reserved as 0.118.0 and
0.119.0, but TM-1539's #1588 and TM-1576's #1589 merged 0.118.0 and 0.120.0 first, so this takes 0.121.0;
v0.120.0, 2026-12-26, #1576, proposed, recommended default
"propina-tuya": a waiter's cash at the table is worth its `amount` to her hand-in, never its `tip` (`HandIn.pending` and `received`,
`CashMovement.covers_payment_ids`), and the cash movement kind `tip_payout` (the cashier's "Recibir" pays her card tips from the drawer:
`from_staff_id` and `covers_payment_ids` required, no `from_shift_id`; leaves the drawer like a `cash_out`; a tip is paid by the earliest
payout naming it, a later one is flagged `duplicate_hand_in`); the snapshot sends every payout that names a payment of an order it sends;
migrations `20261226040000_pos_tip_payout_kind.sql` and `20261226040100_pos_tip_payout.sql`; HEADS-UP: 0.118.0 is TM-1539 (#1588), on main,
and open PR #1596 claims 0.119.0, so this takes 0.120.0 (reserved as 0.111.0, 0.115.0 and 0.118.0, all left unused); minimum app version 0.9.0
(an older app counts her cash tips in her hand-in); v0.118.0, 2026-12-26, #1539 items 2 and 3, proposed,
recommended default: no field change, no migration; a join's carried void whose take-off on the joined order is itself a carried void
(nobody's PIN) on a fold copy the server held is left out of the `pos.void` check when the joined order's own rules take that carry
and the take-off at its origin, on the order whose fold made the copy, would be allowed on the copy (section 5.1
rule 2f, "A join that carries a carried void"; the residual grows by one copy per take-off); a take-off of a dish unsent on the joined order stays
held for a manager (item 2); minimum app version unchanged (no device change); HEADS-UP: reserved as 0.115.0 and then 0.116.0, but
0.117.0 (TM-1575, #1578) merged first and 0.115.0 is claimed by TM-1576's open PR (#1589), so this takes 0.118.0; v0.117.0, 2026-12-26, #1575 and #1573, proposed, recommended
default: additive, `OrderEvent.unproven`, the server's mark on an event whose person it could not prove when it first received it (no PIN
session of `by` on the device that pushed it), set once, ignored on push; Cocina, the waiter's order and the floor tile count no "Listo" or
"Revisado" marked so (section "Dishes ready"); migration `20261226030000_pos_order_event_unproven.sql`; minimum app version unchanged
(0.8.0): an older tablet ignores the mark and trusts every kitchen event, as it did; HEADS-UP: reserved as 0.110.0 and then 0.113.0, but
a version must sit above main's (0.114.0 merged first), 0.115.0 is claimed by TM-1576's open PR and 0.116.0 by TM-1539's, so this takes 0.117.0;
v0.114.0, 2026-12-26, #1539 items 1 and 6b, proposed,
recommended default: no field change, no migration; a join's carried void the server stored on an unsent copy is left out of the `pos.void`
check when a later push brings that copy sent by the fold that made it, tied to the take-off it carries as when the fold arrives first
(section 5.1 rule 2f, "A copy sent after its carry reached the server"), and the push reads the joined bill to tie it; a join that writes
a copy taken off names those copies in its `merged_out` and `merged_in` ids (client rule 17), so a second fold of a bill by a device that
had not seen the first is stored and its carry taken from the device that rang the dish; minimum app version unchanged (an older device
writes the first fold's ids and its carry stays held); HEADS-UP: 0.113.0 is TM-1575 (#1578), so this takes 0.114.0; v0.112.0, 2026-12-26, #1539 item 9, proposed, recommended
default: no field change, no migration; a carried void (section 5.1 rule 2f) on a dish every check of the split shares (any dish of an equal
split, a dish with no seat in a split by seat, by the split as the server held it or as the push leaves it) is held `permission_missing`
when any check of the order took a payment stamped at or before the void and not reversed by then, not only the copy's own check; the
device carries no raced take-off onto such a copy when any check of the order has a payment; minimum app version unchanged (no new fact:
an older tablet carries such a void and the server holds it for a manager); HEADS-UP: 0.110.0 is TM-1575 and 0.111.0 is TM-1576, so this
takes 0.112.0; v0.109.0, 2026-12-25, #1547, proposed, recommended default
(design addition, ERMO to confirm): `OrderLine.allergy` (`LineAllergy`: `allergens` from the fixed `Allergen` list, `other`), set once with
the line and fixed like its note, and the order event kind `allergy_checked` (a Cocina screen's "Revisado", `{station_id, line_ids}`, needs
`pos.kitchen`; section "Dishes ready"); additive, migration `20261226020000_pos_line_allergy.sql`; HEADS-UP: 0.108.0 is #1566 (TM-1560), so
this takes 0.109.0; minimum app version 0.8.0, the app that ships it (an older Cocina screen or ticket would show the dish without its
allergy); v0.108.0, 2026-12-25, #1560, proposed, recommended default: no
field change (the description of `PaymentReversal.device_id`), no migration; two server rules for a refund of a waiter's cash at the table on
another register (#1489): (1) a refund a closed shift paid back whose reversal the server stored (`pos_payment.reversal_received_at`, the
receipt of the reversal the payment holds) after it stored the shift's close (`close_received_at`; in the same push counts as by) still counts
in that shift's `expected_cash` (its own register made it while the shift was open, and a tablet pushes its close before its orders, so an
honest offline refund arrives so too), and the shift's `after_close` lists it as `refunded` at the reversal's `at` (the row's `amount`; the
difference changes by that and the payment's tip), so a counted corte never changes silently. Only the server's (and the mock's) corte has the receipt times: a tablet's own
sum lists nothing, as for `moved_sales`; (2) a reversal the server holds keeps the device it was stamped with (a null one from before v0.93.0
too) when a later push brings a different reversal of the payment with an earlier `at` that replaces it (set once, earliest wins), and such a
reversal from another device than the stamped one (any, for a null stamp) flags the order `totals_mismatch` (section 5.2) in either order of
arrival; the stamp records the server's first receipt.
Minimum app version unchanged (no new fact); HEADS-UP: 0.107.0 is #1562 (TM-1539), so this takes 0.108.0; v0.107.0, 2026-12-25, #1539 item 8, proposed, recommended default
(ERMO did not answer): no field changes, no migration; the corte counts a carried take-off once when it ties it, from the orders it reads,
to the take-off it carries (5.2): a carry onto a copy its order's `copy_of` names, at a `merged_in` from an order folded into it then, of
a person's take-off of that version on that order, same dish, same `sent_at`, same units, before the carry, itself no carry, each take-off
backing one carry; anything else still counts; minimum app unchanged (an older device's own corte counts such a carry twice until it
updates); HEADS-UP: 0.106.0 is #1559 (TM-1489), so this takes 0.107.0; v0.106.0, 2026-12-25, #1489, #1433, proposed, recommended
default: no field change, no migration; section 5.5: a waiter's cash at the table that someone other than her reverses on another register of
the location, while a shift of that register is open (`PaymentReversal.device_id`, the server's stamp; `at` from that shift's `opened_at` to its
`close.at`), comes out of THAT shift's `expected_cash`, never out of the payment's drawer's, covered by a receipt or not, and stays hers to hand
over in the payment's drawer (`HandIn.pending`) until received; only while the payment is out of its drawer's money (a refund after that
drawer's close stays in what it counted, rule 3); `PosSnapshot.payment_shifts` also carries that shift once closed; new shared corte vectors
(`hand_ins_refunded_on_another_register`, `refund_paid_by_another_register`, `hand_ins_refunded_after_close`); minimum app version unchanged (no
new fact); HEADS-UP: 0.105.0 is #1552 (TM-1539), so this takes 0.106.0; v0.105.0, 2026-12-25, #1539, proposed, recommended default
(ERMO did not answer): no field changes, no migration; the corte counts a take-off a join or a device carried on to a copy (rule 2f) on
that copy too, like any void of a sent line, on the server and on the device (5.2): a modified device could otherwise carry a manager's
take-off on to a copy it sent to the kitchen again and hide the second dish; a carried void on a copy whose check (as the server held it
or as the push leaves it) took a payment stamped at or before the void and not reversed by then is no longer left out of the `pos.void`
check (held `permission_missing`, never refused; a join's carry too); minimum app unchanged (an older device's own corte counts one void
fewer for a carried take-off until it updates); HEADS-UP: main is 0.104.0 (#1548), so this takes 0.105.0; v0.104.0, 2026-12-25, #1544,
proposed, recommended default
(ERMO did not answer): additive, `MenuItem.description` (what the dish has, 1 to 240 characters, trimmed, null = none) and
`MenuItem.allergens` (a list of `Allergen`: `peanut`, `tree_nuts`, `milk`, `egg`, `gluten`, `soy`, `fish`, `shellfish`, `sesame`,
`mustard`, `celery`, `sulfites`; once each, in that order; empty = the restaurant has not said, never "contains none"), also on
`MenuItemCreate` and `MenuItemUpdate` (a null clears the description; `[]` clears the allergens, a null `allergens` is `422`); set by who
may change the menu (`catalog.write`); every role reads them (`catalog.read`) and a POS device gets them in the snapshot and the pull, so
the waiter's "i" works offline; older menus load with none. Migration `20261226010000_menu_item_dish_info.sql`; HEADS-UP: 0.102.0 was
held for this PR but main is 0.103.0 (#1546), so this takes 0.104.0; minimum app version unchanged (an older app ignores both); v0.103.0,
2026-12-25, #1543, proposed, recommended default
(ERMO did not answer): additive, order event kind `served` (`data` `{line_ids}`): a waiter's one tap on a table tile's "Lista para servir"
marks those dishes served; added like any event (union by id), a line is served from the earliest such event naming it (set once) and
nothing un-serves it; its `by` needs `pos.sell` (stored and flagged `permission_missing` without); migration
`20261226000000_order_event_served.sql` (enum value); minimum app unchanged (an older tablet ignores the event and keeps its chip);
HEADS-UP: 0.101.0 is #1540 (TM-1447) and 0.102.0 is TM-1544's, so this takes 0.103.0; v0.101.0, 2026-12-25, #1447, proposed, recommended default
(ERMO did not answer): no field changes, no migration; a take-off that raced a fold (a person voided a dish on a bill while another device, which
still saw it live, folded the bill away, and the take-off is the earlier void) is carried on to the fold's copy by the device that rang the dish,
with a `merged_out` and a `merged_in` event of its own (`line_count` 0, `carried_take_offs`); the server leaves that void out of the `pos.void`
check only when the push comes from the device that rang the dish, it held the fold that made the copy and the take-off is stamped before
that fold (section 5.1 rule 2f); the corte counts the take-off once, on its own order (5.5); HEADS-UP:
main is 0.100.0 and no open PR claims 0.101.0 (#1531 changes no contract version); v0.100.0, 2026-12-25, #1521, proposed, recommended default
"como-el-corte": additive, `HandInLeft.payments` (`LeftPayment`: `payment_id`, `amount`), `short` and `spare`: a close lists, per waiter, her
payments the shift's own receipts did not cover with their worth, and what those receipts fell short of or received above; what it left is then
read as the corte reads it with the standing receipts of other open shifts that name the shift (each takes off at most the worth of the
payments it covers; a correction that lowers one puts the cash back), by the push's `duplicate_hand_in`, the snapshot's `left_shifts` and the
tablets; a late receipt of another drawer (or a correction of one) that takes it below what was already received is `duplicate_hand_in` too; a
close without `payments` leaves its `amount`; minimum app version unchanged; v0.99.0, 2026-12-25, #1522, #1524, proposed: additive,
`HandIn.received_elsewhere` (what other open shifts' drawers received of her cash in the shift, their corrections applied, never a held one;
already out of `pending`); a correction of such a receipt pushed once the server holds the named shift closed, or of a receipt the server does
not hold, needs `pos.reopen` (`permission_missing`, and it changes nothing there while held); a held receipt of another shift's cash covers no
payment; minimum app version unchanged; v0.98.0, 2026-12-25, #1511, proposed, recommended default
"cualquier-turno": additive, a `cash_in` with `from_staff_id` may name another OPEN shift of the location in `from_shift_id` together with
`covers_payment_ids`: a cashier receives a waiter's cash her tablet charged into that shift (one nobody closed, another register's drawer); the
cash enters the receiving drawer's `expected_cash` as any cash-in and is no hand-in there, the covered payments are hers to hand over no more
in the named shift (`HandIn.pending`) and stay its sales; `pos.cash_movement` is enough (no `pos.reopen`); such a receipt never counts as received
after a close (`HandIn.received_after_close`, `left_shifts`); one that covers a payment another stored receipt covers is stored and flagged
`duplicate_hand_in`; one naming another location's shift is refused `wrong_location`; `PosSnapshot.cash_movements` also carries every receipt
naming an open shift with its corrections; minimum app version 0.7.0; v0.97.0, 2026-12-25, #1507, proposed, recommended default "dia-de-negocio-mi-turno":
additive, `PosSnapshot.shift_orders` also carries every order no longer open of the location's business today, whatever shift it was paid in, so
a waiter's "Mi turno" keeps her day's sales and tips after a cashier's close; v0.96.0, 2026-12-25, #1502, proposed, recommended default
"dar-por-perdido": additive, `CashMovementKind.write_off`: a manager writes off the cash a closed shift left with a waiter that nobody will hand
over, a movement in the device's open shift that names her (`from_staff_id`) and the closed shift (`from_shift_id`), both required, with its
reason (`reason_code`: `write_off_left` or `write_off_mistake` from the app); it moves no drawer (not in `expected_cash`) and is never corrected;
when neither `created_by` nor `authorized_by` holds `pos.reopen` it is stored and flagged `permission_missing`, and the manager's proof signs the
waiter and the closed shift as a late receipt's does; `HandIn.written_off` (what was written off of what she still owed there, after what later
shifts received, at most that; out of `pending`); a closed shift whose left cash is all received or written off is owed no more, so it leaves
`PosSnapshot.left_shifts` once past `LEFT_SHIFTS_DAYS`; `duplicate_hand_in` counts a write-off as accounted for beside the receipts. An app
before 0.6.0 would read a write-off as cash out of its drawer: the minimum app version is 0.6.0. Migrations
`20261225180000_pos_write_off_kind.sql`, `20261225180100_pos_write_off.sql`; v0.95.0, 2026-12-25, #1496, proposed, recommended default
"marcar-y-corregir": additive, the flag `duplicate_hand_in` (a receipt of a closed shift's left cash, `from_shift_id`, that takes what the
receipts of that closed shift and waiter the server held, or earlier ones in the same push, received above what the close's `hand_ins_left` gave
her, nothing for a waiter it does not list or a closed shift of another location: stored and counted in its drawer as sent, set when it arrives,
holds nothing); `PosSnapshot.left_shifts` also sends a closed shift older than `LEFT_SHIFTS_DAYS` while its left cash is not all received by the
location's receipts, at most `LEFT_SHIFTS_OWED_MAX` = 100 of those (the latest closed first), and a device keeps it (and the receipts that name
it) as long. Migration `20261225170000_pos_duplicate_hand_in.sql`; v0.94.0, 2026-12-25, #1487, proposed, recommended default
"siguiente-turno": additive, `CashMovement.from_shift_id` (only with `from_staff_id`, never with `covers_payment_ids`, never its own shift: the
closed shift whose `hand_ins_left` cash a receipt in a later open shift receives; it counts in that shift's `expected_cash` as any cash-in and is no
receipt of her table cash there; one by someone who holds no `pos.reopen`, neither `created_by` nor `authorized_by`, is `permission_missing`; a
manager's `authorization_proof` signs `from_staff_id` and `from_shift_id`), `HandIn.received_after_close` (what later shifts received of the
waiter's pending cash, taken off `pending`) and `PosSnapshot.left_shifts` (the location's closed shifts of the last `LEFT_SHIFTS_DAYS` = 16 days
whose close left cash with a waiter; the receipts that name them come in `cash_movements`). Migration `20261225150000_pos_closed_shift_cash.sql`;
v0.93.0, 2026-12-24, #1475, #1485, #1487, proposed, recommended
default: additive, `CashMovement.covers_payment_ids` (only with `from_staff_id`, at most 500: the payments at the table a waiter's receipt receives;
null is a receipt from before v0.93.0, counted by its amount as before), `PaymentReversal.device_id` (set by the server: the device whose push
brought a reversal it did not hold) and `HandIn.pending` (what she still has to hand over). Section 5.5: a covered payment reversed later comes out
of `expected_cash` (the receipt put it in the drawer); her cash reversed by someone else on the register of its drawer's shift before any receipt
also comes out of `expected_cash` (the drawer paid it back) and stays hers to hand over; one reversed anywhere else, or by herself, she paid back
herself; what receipts received below the payments they cover stays hers, and above it comes out of `expected_cash`. A deactivated waiter of the location still has her cash at the table kept, is no `unknown_staff` as the
`from_staff_id` of a receipt or in a close's `hand_ins_left`, and holds no permission. Migration `20261225130000_pos_waiter_cash_leftovers.sql`;
v0.92.0, 2026-12-24, #1474, proposed, recommended default:
additive, `ShiftClose.hand_ins_left` (`HandInLeft`: `staff_id`, `amount`), the cash each waiter still held at the table when the shift closed, as the
closing device's corte listed it, set once with the close; a close that leaves some by someone without `pos.reopen` is stored and flagged
`permission_missing`, a waiter it names the server does not know `unknown_staff`; a `cash_in` whose `from_staff_id` the server does not know is
flagged `unknown_staff`; the flag `table_cash_cleared` (a new payment marked `at_table` stored as plain drawer cash; it stays and holds nothing).
Migration `20261225120000_pos_close_hand_ins_left.sql`; v0.91.0, 2026-12-24, #210, Arturo decided: `GET /v1/reports/losses`, the money lost
in some days with its lines, additive (section 4, "Money lost"); `Dashboard.detected_losses` stays null; no migration;
v0.90.0, 2026-12-24, #212, Arturo decided: `DELETE /v1/alerts/{id}/ack` undoes marking an alert as
seen, additive; a seen alert is open again only when its problem gets worse;
`Alert.level` and `AlertAck.level` say how bad it was on the person's screen, and `support` marks none;
v0.89.0, 2026-12-24, #1449, proposed, recommended default "entrega-caja":
the cash a waiter takes at the table (`Location.waiters_collect`) belongs to the cashier's open shift once the waiter hands it over. Additive:
`Payment.at_table` (set once by the device, cash only; the server keeps it only on cash taken by a waiter of a location whose waiters collect, else
stores the payment as plain drawer cash), `CashMovement.from_staff_id` (only a `cash_in`: the cashier's "Recibir"), `HandIn.received`. Section 5.5:
a payment with `at_table` is in no `expected_cash` (nor in the cash after a close that a recount adds), so it is no `difference`; it stays in
`by_method`, `tips` and the sales. `hand_ins` lists it per person (`amount + tips - received` is still to hand over, never below 0); a `cash_in`
that names her, with the corrections that point at it, moves what it says into `expected_cash`. Migration `20261225100000_pos_waiter_cash_handin.sql`;
v0.86.1, 2026-12-24, #208: the sums of a
count's variance live in `tamal_contracts.variance`, no field changes; v0.86.0, 2026-12-24, #202, Arturo decided: a supplier's CFDI becomes a purchase, additive:
`POST /v1/purchases/{id}/confirm` takes a `PurchaseConfirm` (each line is an ingredient, an expense or left out; `payment_method` when one is an
expense), `PurchaseLine` says what we would do with it, `Purchase.cancel` what cancelling would change, `PurchaseImportResult.already_saved`
replaces the `409` of an invoice imported twice; v0.85.0, 2026-12-24, #186, Arturo decided: import ingredients and recipes from a
spreadsheet, additive: `GET /v1/ingredients/import/template`, `POST .../import/read` (the file, answers the rows and what is wrong),
`POST .../import/check` (the rows again, corrected), `POST /v1/ingredients/import` (all or nothing) and `DELETE .../import/{id}` (undo);
an ingredient you already have keeps its cost unless its row says otherwise; v0.84.0, 2026-12-24, #184, Arturo decided: the simple Inventario. Goods in is one call,
`POST /v1/inventory/receipts` (quantity, total paid, `includes_iva`), kept as a confirmed purchase and undone with
`POST /v1/purchases/{id}/reverse`; `POST /v1/inventory/quick-counts` counts in one step, and `DELETE` undoes a count or a waste
entry; `unit_cost` on creating or editing an ingredient and `Ingredient.buys_with_iva`; a preparation has no stock of its own: a sale
or waste deducts the ingredients of its recipe and `POST /v1/inventory/production` answers `409`; additive but for that last one;
v0.83.0, 2026-12-24, #1236, Arturo decided: the food-cost target is per menu category, with an optional override per dish. The effective target of a dish is its own, else its category's, else the restaurant's (`TenantSettings.target_food_cost_pct`, 32 when unset); clearing a level falls back to the next. New: `DishCost.target_source` (`dish` | `category` | `restaurant`, so `DishCostDetail` too), `target_food_cost_pct` (percent points as a decimal string, 0 to 100, null = none) on `MenuCategory` and `MenuItem` and on `MenuCategoryUpdate` and `MenuItemUpdate` (a null clears it, leaving it out changes nothing, over 100 or not a number is `422`); set by who may change the menu (`catalog.write`); `DishCost.target_food_cost_pct`, `over_target`, `suggested_price` and the cost alerts use the effective target; the restaurant-wide food cost of the agent's `get_food_cost_pct` keeps the restaurant's. A POS device is sent no target (null). Migration `20261224140000`; v0.82.0, 2026-12-23, #1444 and #1445, proposed (recommended default; ERMO did not answer): no field changes, no migration; a join carries a person's take-off of a dish (whole, or the part a partial void took) to the copy of the same version on the order that stays: on a copy that order holds, a void by the person joining at the join's instant with nobody's authorization, which needs no `pos.void` when the order it came from, merged in at that instant in the same push, holds the take-off, the take-off would be allowed on that copy and the server held the fold that made the copy (section 5.1 rule 2f); otherwise the copy goes over voided and unsent; the corte counts the take-off once, on its own order (5.5); a copy of a superseded version, or of a line taken off, is checked against the line it copies when it charges nothing (no `price_changed`; a line taken off backs only a copy taken off); `data.copy_of` entries gain `at`, when the version was born, and of an unsent family the line born last counts (rule 10); HEADS-UP: main is 0.81.0 and no open PR claims 0.82.0; v0.81.0, 2026-12-23, #1440, proposed (recommended default; ERMO did not answer): no field changes, no migration; lines that name a line the order does not have in `replaces_line_id` are one family keyed by that id (section 5.1 rule 10; before, each was an ordinary line), and of an unsent family only a line no other live line names can count (a line beats the one it replaces whatever their clocks); a join's copies have ids made from each dish's version and the order they go into, a changed version goes with copies of its earlier versions, each naming the one before it, and the `merged_in` event's `data.copy_of` lists each copy's `{copy, dish, line}` (client rule 17); HEADS-UP: 0.80.0 is #1442 (TM-1441), so this takes 0.81.0; v0.80.0, 2026-12-23, TM-1441, proposed (recommended default; ERMO did not answer): additive, permission `pos.kitchen` (Cocina: see the tickets, "Listo" and "Deshacer"), held by owner, admin, manager, cashier, waiter and kitchen, not support; a `kitchen_ready` event by a person without it is stored and flagged `permission_missing`; migration `20261223140000_pos_kitchen_permission.sql`; HEADS-UP: main is 0.79.0 and no open PR claims 0.80.0; v0.79.0, 2026-12-23, #1250, proposed (recommended default; ERMO did not answer the details; he decided on 2026-12-15 that waiters may collect as a location setting and on 2026-12-22 that the cash counts in the cashier tablet's open shift): additive, `Location.waiters_collect` (default false; set with `POST`/`PATCH /v1/locations`, `settings.manage`; read-only on the POS) and `ShiftReport.hand_ins` / `hand_ins_omitted` (`HandIn`: `staff_id`, `count`, `amount`, `tips`: the cash in the shift's money (what `by_method` counts) taken by a person other than the one who opened the shift, on another device; at most 50, the biggest first; already in `by_method` and `expected_cash`); while the setting is on a waiter holds `pos.pay` and only that, for the app and for the push's checks (`permission_missing` otherwise); migration `20261223120000_location_waiters_collect.sql`; HEADS-UP: main is 0.78.0 and no open PR claims 0.79.0; v0.78.0, 2026-12-23, #1399, proposed (recommended default; ERMO did not answer): additive, `Payment.terminal_id` (the card terminal a card payment went through) and `PosSettings.card_terminals` (`CardTerminalRef`: id, name, `starts_on`, `ends_on`); migration `20261223100000_pos_payment_terminal.sql`; HEADS-UP: 0.77.0 is #1417 and no open PR claims 0.78.0; v0.77.0, 2026-12-22, #1393, proposed (recommended default; ERMO did not answer): no field changes, no migration; the automatic join of sent dishes (rule 2d) follows a chain of folds: a bill folded into one that is itself folded away in the same push is accepted when each move is automatic and has its copy; a price changed since the sale is still reviewed as `price_changed`; HEADS-UP: 0.76.0 is #1410 (Cocina), this takes the next number; v0.76.0, 2026-12-22, TM-1407, proposed (recommended default; ERMO did not answer): additive, order event kind `kitchen_ready` (`data` `{station_id, line_ids}`), migration `20261222190000_order_event_kitchen_ready.sql`; HEADS-UP: 0.74.0 was reserved for this PR by #1368, which landed as 0.75.0, so this takes the next free number; v0.75.0, 2026-12-22, #1289, proposed (recommended default; ERMO did not answer): additive, `SplitMode.by_seat`: the dishes with no seat are shared evenly by the checks of the split, the extra centavo to the first checks (section 4 rule 10; vectors `split_by_seat_*`); migration `20261222180000_pos_split_by_seat.sql` (enum value); 0.74.0 is #1410; v0.73.0, 2026-12-22, TM-1400, waits on ERMO's approval: additive, `GET/POST /v1/finance/card-terminals`, `PATCH /v1/finance/card-terminals/{id}` and `StatementLines.card_fees_by_terminal` (0.72.0 unused: #1368 became 0.75.0); v0.71.0, 2026-12-22, TM-1375, decided by Arturo, waits on ERMO's approval: additive, `StatementLines.inventory_shortage` (what the stock counts found missing, at cost; negative for a surplus); `gross_profit` subtracts it, so `net_profit`, `net_margin_pct` and the dashboard follow; migration `20261222110000_income_statement_shortage.sql`; v0.70.0, 2026-12-22, TM-1357, decided by Arturo, waits on ERMO's approval: additive, sales goals per branch and weekday, `GET /v1/finance/sales-goals` (`finance.read`, a page of `SalesGoalWeek`) and `PUT /v1/finance/sales-goals/{location_id}` (`finance.write`, `SalesGoalWeekPut`: the branch's whole week); migration `20261222100000_sales_goals.sql` (`sales_goal`); v0.69.0, 2026-12-22, TM-1356, decided by Arturo, waits on ERMO's approval: no field changes; `StatementLines.gross_profit` is `net_sales - cost_of_goods - waste_value`, so `net_profit`, `net_margin_pct` and the dashboard's `net_profit` and `gross_margin_pct` subtract waste too; `waste_value` stays its own line and `cost_of_goods` does not change; migration `20261222090000_income_statement_waste.sql`; v0.68.0, 2026-12-21, #1334, proposed (recommended default; ERMO did not answer): no field changes; the no-PIN "Deshacer cobro" no longer trusts the tablet's clock alone: a reversal that follows a payment the server already stored is exempt only when the server received it within 60 seconds of receiving the payment, else it is stored and flagged `permission_missing` (section 5.1 rule 2e); v0.67.0, 2026-12-21, TM-1319 (#1287 follow-up), proposed (recommended default; ERMO did not answer): no field changes, no migration; "Deshacer cobro" covers every cash payment of its taker, a part or split-part payment too, as a reversal alone when the bill stayed open (section 5.1 rule 2e); v0.66.0, 2026-12-21, #1309, proposed (recommended default; ERMO did not answer): no field changes; the corte's `voids_amount` and the `voided` rows after the close count the units a void of part of a line took (5.5; vectors case `partial_voids`); v0.65.0, 2026-12-21, #1287, proposed (recommended default; ERMO did not answer): no field changes, no migration; "Deshacer cobro": the person who took a whole cash payment may undo it within about 10 seconds with no manager's PIN, as a `reversal` with `reason_code: "undo_charge"` and a `reopened` event of the same instant, never a delete (section 5.1 rule 2e); v0.64.0, 2026-12-21, #1261, proposed (recommended default; ERMO did not answer): additive, `OrderLine.round_id`, the id of the round (one "Enviar") the line went out in: the device makes one per tap and stamps it with `sent_at` on every line the tap sends; set once with `sent_at` (the earliest `sent_at` stands, and its round id with it), null on a line from before or sent by an older device; migration `20261221090000_pos_line_round_id.sql` (`pos_order_line.round_id`); v0.61.0, 2026-12-21, #1201, proposed (recommended default; ERMO did not answer): additive, `Location.quick_notes` (up to 12 notes of 1 to 40 characters, no comma, none twice; empty means the app's starter list) and `Location.seats_enabled` (default false), also on `LocationCreate` and `LocationUpdate`; they reach the devices in the snapshot's `location`; set with `POST`/`PATCH /v1/locations` (`settings.manage`), read-only on the POS; migration `20261220120000_location_pos_options.sql` (`location.quick_notes`, `location.seats_enabled`); v0.60.0, 2026-12-20, #1246, proposed (recommended default; ERMO did not answer): additive, `Order.name` (up to 40 characters of free text, never blank) and its clock `Order.changed_at.name`, the optional name a waiter gives an order with no table (takeout, bar, "Sin mesa"); shown on the order's card, header, bill and kitchen ticket; migration `20261220110000_pos_order_name.sql` (`pos_order.name`, `name_changed_at`); section 5; v0.59.0, 2026-12-20, #1271, proposed (recommended default; ERMO did not answer): no field changes, no migration; a join of two bills of one table with sent dishes needs no manager's PIN when both join events are marked `data.automatic: true`, the bills were opened at most 5 minutes apart and neither has a payment, discount or split (section 5.1 rule 2d); v0.58.0, 2026-12-20, #1244, proposed (recommended default; ERMO did not answer): `PUT /v1/pos/menu-items/{menu_item_id}/availability` (`ItemAvailabilityRequest`, `ItemAvailability`, module `tamal_contracts.availability`), a manager marks a dish sold out ("agotado") or back from a POS device with their PIN; additive; migration `20261220100000_pos_item_availability.sql` (`menu_item_location.availability_changed_at`); section 5.11; v0.57.4, 2026-12-20, #1152, proposed: no field changes, no migration; `POST /v1/files` declares `413` `payload_too_large` (a file over 5 MiB) and `415` `validation_error` (the bytes are not a kind kept for the purpose), with the usual error body; the API already answered both; v0.57.3, 2026-12-19, #1130 and #1131, ERMO decided: no field changes, no migration; a kitchen ticket that did not come out (`paper_out`, `offline`, `cover_open`, no printer) no longer holds the lines back: the tablet marks them sent (`sent_at`, set once, earliest kept, and a `sent` event as for a printed ticket) and adds a `print_failed` event (none when the tablet has no printer); a `timeout` still leaves the lines unsent until the waiter answers; a bill shown on the tablet with no paper adds a `precheck_printed` event with `data.on_screen: true` (section 5.6); v0.57.2, 2026-12-18, #1098, proposed: no field changes, no migration; a PIN session stands behind an act new to the server only while the server's own clock at the push is within `pin_session_max` (plus the clock skew tolerance) of the session's `started_at`, so an act stamped inside an order's life or a new order's own `opened_at` cannot be backdated into an old session; an honest act arriving later is flagged `identity_unverified`, never refused (section 5.7); v0.57.1, 2026-12-18, #1092, proposed: no field changes, no migration; an act new to the server on an order it already holds, stamped more than twice the clock skew tolerance before the order's `opened_at`, is flagged `identity_unverified`, never refused (section 5.7); v0.57.0, 2026-12-18, #1090, proposed: no field changes, no migration; a `reopened` or `cancelled` event carries its cycle in `data.cycle` (the `reopen_count` it starts or ends) and the manager's proof signs it (message v3, section 5.7; a v2 proof or an event with no cycle is flagged `identity_unverified`, never refused); an order stored `cancelled` after something came of it counts only a manager's `cancelled` event of its current cycle, with no device clock, and a `sent` event counts as something sent (section 5.1); v0.56.1, 2026-12-18, #1088, proposed: no field changes, no migration; an order stored `cancelled` after a line was sent or a payment taken, with no `cancelled` event of its current cycle, is flagged `permission_missing` (and `identity_unverified` where proofs are checked), never refused (section 5.1); v0.56.0, 2026-12-18, #1082, proposed: a manager's proof of an order event (`reopened`, `cancelled`) signs the event's kind and the order's id (message v2; the v1 proof no longer checks and the order is flagged `identity_unverified`, never refused), so a reopen's proof does not pass for a cancel (section 5.7); no field changes, no migration; v0.55.0, 2026-12-17, #905, proposed: the pre-check's QR is a one-time pay link per check, made by the server when the tablet prints it (`POST /v1/pos/orders/{order_id}/checks/{check_id}/pay-link`, `CheckPayLink`, header `Tamal-Pay-Link` on the three guest routes), additive, no migration in the mock; v0.54.18, 2026-12-17, #1058, proposed: no field changes; a guest paying by QR is asked what the check still owes, its `due` less what another check of the table was paid above its own due (the credit of a check a later split dropped), never the gross `due`; `GuestCheck.due` is that amount, 0 when the credit covers the check (then `nothing_due`); shared vectors `net_dues.json`; v0.54.17, 2026-12-16, #1026, proposed: no field changes; a void that replaces one the server holds has its far-off manager approval checked as the device wrote it; a new fact that names another device is stored as the pushing device's and its far-off approval stays held `identity_unverified`, never refused; a far-off copy of a PIN session the server holds adds no `clock_skew` to the stored row; v0.54.16, 2026-12-16, #1036, proposed: no field changes; the `reprinted` event's `data` documents `void: true` for a copy of a cancellation ticket; v0.54.15, 2026-12-16, #1026, proposed: no field changes; the 256 KiB limit is measured after far-off instants are held at their 20-character edge, so a document over the limit only because of how long its far-off clock was written is accepted, never refused for its clock; v0.54.14, 2026-12-16, #1032, proposed: no field changes; the cash movement proof (message v2, changed in place: no tablet had shipped the v0.54.13 one) also signs the movement's shift, `created_by`, `corrects_id`, `reason_code`, expense category and note, so an approved correction cannot be pointed at another movement or shift; a movement whose `device_id` is not the pushing device's is stored and held `identity_unverified`, never refused; v0.54.13, 2026-12-16, #1030, proposed: no field changes; a manager's PIN proof for a cash movement signs its kind and amount (message v2, section 5.7), and a v1 proof from a tablet not yet updated is kept, held `identity_unverified`, never refused; the two limits of a recount are written in section 5.1 rule 6; v0.54.12, 2026-12-16, #1028, proposed: no field changes; the tablet and the server share a new corte vector, `shift_recount.json`, for a recount of an expected cash count; v0.54.11, 2026-12-16, #1023, proposed: no field changes; a manager's approval of a far-off document is checked against the instants as the device wrote them; the size limit is measured on the document as the server writes it, on arrival too; a far-off PIN session stored by one push still holds the work of a later push `identity_unverified` (kept, never refused); v0.54.10, 2026-12-15, #1016, proposed: no field changes; the calendar's last instant is 2199-12-31T23:59:59Z (whole seconds), so holding an instant at an edge never makes a document longer; the first 1 KiB of a document's `flags` (`FLAGS_ROOM_BYTES`: the marks the server adds, `clock_skew` among them) does not count toward `MAX_DOCUMENT_BYTES`, so a far-off clock never gets a sale refused as too big; a far-off PIN session's proof is checked against the time as sent; v0.54.9, 2026-12-15, #1009, proposed: no field changes; a document with an instant before 1970 or from the year 2200 on is stored with those instants held at 1970-01-01 or 2199-12-31T23:59:59.999999Z and flagged `clock_skew`, never refused (flag list below); v0.54.8, 2026-12-15, #1008, proposed: no field changes, only a code comment in the permissions (its TODO now names #1010); v0.54.7, 2026-12-15, #989 and #991, proposed: no field changes; the tablet reads the corte's times one way and ranks the corte's long lists with exact integers, with shared vectors `stray_payments_at_the_cap` and `after_close_refunds_at_the_cap`; v0.54.6, 2026-12-15, #970 and #981, proposed: no field changes; the tablet's own corte and its order discount sheet stop every sum at 2^53 - 1 centavos like the server's, and the shared vectors gain a corte of sums past the cap (`sums_past_the_cap`, `cash_out_past_the_cap`) and order totals at the top tax rate and in an equal split (`lines_past_the_cap_taxed`, `lines_past_the_cap_equal_split`); v0.54.5, 2026-12-15, #966, proposed: no field changes; the server is unchanged; the tablet reads the corte's instants to the microsecond as the server compares them, and the shared vectors gain voided rows, equal times, times under a millisecond apart (a refund 0.4 ms after a close included), an order cancelled twice and a device-made `qr` payment around a close; v0.54.4, 2026-12-15, #975, proposed: no field changes; an order whose line sums pass 2^53 - 1 centavos is stored and flagged `totals_mismatch` with `total`, `tax`, `discount` and `gross` of the order or a check at the cap, never refused as `out_of_range`, and the tablet's rules do the same, with shared vectors; v0.54.3, 2026-12-15, #972, proposed: no field changes; an order whose payments together pass 2^53 - 1 centavos is stored and flagged `totals_mismatch` with `paid` and `tip` at the cap, never refused as `out_of_range`; v0.54.2, 2026-12-15, #962, proposed: no field changes; every sum of the corte stops at 2^53 - 1 centavos so a rogue tablet's pushes cannot stop it from building, and the shared `qr_in_review` vectors gain a tip on a left-off row and a payment from another device; v0.54.1, 2026-12-15, #832, proposed: no field changes; the shared corte vectors (`vectors/shift_report.json`) now cover the long lists past their cap, and a tablet must equal the server on every field but `moved_sales`; v0.54.0, 2026-12-15, #954, proposed: `QrInReview.device_id` and `ShiftReport.qr_in_review_tips`, additive, no migration; v0.53.0, 2026-12-15, #950, proposed: `ShiftReport.qr_in_review`, `qr_in_review_omitted` and `qr_in_review_amount`, the `qr` payments of an order marked `device_qr_fact`, listed apart and in no money (section 5.5); additive, no migration; v0.52.1, 2026-12-15, #848, proposed: an order stored open whose latest `closed` event
(or `closed_at`) is later than its latest `reopened` event is stored and flagged `sync_conflict`; no field changes; v0.52.0, 2026-12-15, #903, proposed: the flag `device_qr_fact`
(`SyncFlag`), a mark the server sets when a device makes a `qr` fact and keeps with the order, so the
`permission_missing` hold of that fact ends with it and an unrelated hold on an order with the server's own QR
payment clears with its own cause (section 5.10); additive, with a migration for the flag list; v0.51.1, 2026-12-15, #931, proposed: a removal's
`discount_removed` event must carry the removal's own clock, and a lone surrogate in a note signs as U+FFFD;
v0.51.0, 2026-12-15, #920, proposed: a
manager's proof of a discount also signs its `reason_code` and `note` (message v3; the v2 proof no longer checks),
and a discount that disappears with no `discount_removed` event is flagged `identity_unverified` (section 5.7); no
field changes; v0.50.1, 2026-12-15, #888, proposed: the
big-tip rule (section 5.7) no longer depends on payment clocks, and for a check paid in full it is judged on the total it had when paid;
no field changes; v0.50.0, 2026-12-14, #847, proposed: the
event kind `discount_removed` (who took a discount or courtesy off, and when) and `ShiftReport.courtesy_items`
and `courtesy_items_omitted` (each courtesy with the person and the reason; section 5.5); additive, with a
migration for the event kind; v0.49.0, 2026-12-14, #847, proposed: a
manager's proof of a discount signs its kind and value (section 5.7); no field changes; v0.48.0, 2026-12-14, #900, proposed: `GET
/v1/locations/{id}/qr-pay` answers `QrPayStatus` (`location_id`, `qr_pay_enabled`) to `catalog.read`, so a manager can
read whether pay at the table is on without `settings.manage`; additive, read-only, no account details; v0.47.0, 2026-12-14, #870, proposed: pay at
the table by QR, all additive (section 9): `PaymentMethod.qr`, `OrderEventKind.qr_checkout_started` and
`qr_checkout_ended` (data `QrCheckoutStartedData`, `QrCheckoutEndedData`), six `PosSettings` fields, two optional pull
parameters (`outbox_count`, `outbox_oldest_at`), ten error codes, the `tableToken` scheme, the models of
`tamal_contracts.qr_pay` and twelve routes (the guest's, the table tokens, the payment account, a refund, the webhook);
the facts the server makes (section 5.10). Deploy order: an app that does not know `qr` or the two events refuses a
pulled order that holds them, so no location turns QR on before every paired device runs an app that knows them (section
9); v0.46.0, 2026-12-14, #858, proposed: `Payment.tip_approval`
(`TipApproval`: `authorized_by`, `authorization_proof`), a manager's PIN for a tip over 30 % of the check
(section 5.7), `BIG_TIP_PCT`, `is_big_tip`; additive; v0.45.0, 2026-12-14, #862, proposed: the flag `reference_redacted`, section 5.1;
v0.44.0, 2026-12-14, #319, proposed: a register with no
camera pairs with a typed code, `PairingCodeCreate.way` `qr` (default) or `typed`, `PairingCode.way`, `qr_text` null
for a typed code, `code` of lookup and pair take the token or `K7QM-4XD2` (section 5.8); additive; v0.43.2, 2026-12-14, #841, proposed: text only, no model
change: a close whose `opening_float` is a float the shift never had is stored and flagged `totals_mismatch`, and
`same_close` ignores a missing float (section 5.1 rule 6). Deploy order: a v0.43 tablet pushing to a v0.42 API has its
shift refused (models refuse unknown fields), so deploy the API and its migration before the app build; v0.43.1, 2026-12-14, #831, proposed: no
field changes; `sync_conflict` is also raised when a payment was reversed while the merged
order stood closed (section 5.2); v0.43.0, 2026-12-14, #718, proposed:
`ShiftClose.opening_float`, the opening float the close's `expected_cash` was summed from, `NonNegativeCents | None`
default null (a close from before v0.43), additive, set once with the close (section 5.1 rule 6); v0.42.0, 2026-12-14, #796, proposed:
`LinePriceApproval.server_verified`, the server's per-line mark that it proved the approval, `bool`
default false; v0.41.0, 2026-12-14, #632, proposed: the finance lists take
optional filters, all additive. `GET /v1/finance/expenses`: `location_id`, `start` and `end` (on the business date,
inclusive), `category_id`; `GET /v1/finance/recurring-expenses`: `location_id`, `active_on` (`starts_on` <= day and no
end or `ends_on` >= day; it decides alone, `include_inactive` is ignored); `GET /v1/finance/payroll`: `location_id`,
`start` and `end` (the entries that touch the range: `period_start` <= end and `period_end` >= start). A `location_id`
you cannot see is `404`, `start` after `end` is `422`, a `category_id` that matches nothing is an empty list (as the
costing routes); every filter works with the cursor; with none the answer is what it was; v0.40.0, 2026-12-14, #629, proposed:
`DishCost.category_id` (and so `DishCostDetail`) may be null, `UUID | None = None`: `GET /v1/costing/dishes`
lists a dish with no category (the importer can make them) with its cost like any other; a client that
read `category_id` as always set must handle null; the `category_id` filter still returns only that
category (the costing routes); v0.39.0, 2026-12-14, #791, proposed: the proof of a
`price_approval` is a new message version, `tamal/pin-authorization/v2`, that also signs the line's
`price` (section 5.7); the server no longer checks a stored approval again on another device's push;
v0.38.0, 2026-12-14, #750, proposed:
`OrderLine.price_approval` (`LinePriceApproval`: `at`, `authorized_by`, `authorization_proof`), a
manager's PIN allowing an open price under the dish's floor; the proof is for subject `line_price`
and the line's id (section 5.7); a line under the floor with a proven approval of a person who
holds `pos.discount` is stored without `price_changed`, one without it, or whose proof does not
check (also `identity_unverified`), is held as before; section 5.1; v0.37.0, 2026-12-14, #750, proposed: an
open-price dish can have its own price floor, `MenuItem.min_price` (integer centavos, per kilo when
sold by weight, set on `POST` and `PATCH /v1/menu/items`, a null clears it): the tablet refuses a
lower price and a new line under it raises `price_changed`; the sale is stored either way, and
with none set the 1 peso floor stays, sections 3 and 5.1; v0.36.0, 2026-12-14, #760,
proposed: `OrderLine.sold_by_weight`, whether the item was sold by weight when the line was
created, set once on the device, null for older lines, section 5.1 and rule 14 of the
client list; v0.35.1, 2026-12-14, #750, text only: the open-price texts say a line under 1 peso, or with another tax rate or option, is held, #746; v0.35.0, 2026-12-14, #732,
proposed: a cash shift flagged `totals_mismatch` is a `ShiftReviewItem` too
(`held_because` `totals_mismatch`), cleared with the same `clear`, which removes both flags,
section 5.9; v0.34.1, 2026-12-14, #718,
text only, proposed: a shift close with no `counted` rows is stored as sent and raises
`totals_mismatch`, never refused, section 5.2; v0.34.0, 2026-12-13, TM-694,
proposed: `Staff.editable` (required) says whether the caller may change that person, from the
caller's scope and role; and `PATCH /v1/staff/{id}` with `is_active: true` on a person who has a
PIN clears the PIN, as adding a location does (`has_pin: false`), so a re-activation is never a
PIN attempt and never `409` on the PIN; v0.33.0, 2026-12-13, #659,
text only, proposed: a count's expected quantities and unit cost are `costing.read` in the
database, and an alert of any kind but `low_stock` asks for `costing.read` there too, so a PIN
session reads neither, section 3 and section 6; v0.32.1, 2026-12-13, #678,
text only, proposed: a repeat of a pairing with a code the device is no longer paired with (it
was paired again with another code since) is `409 pairing_code_used`, section 5.8; v0.32.0, 2026-12-13, #648,
proposed: `purchasing.read` joins `PIN_SESSION_EXCLUDED_PERMISSIONS`, so a PIN session reads no
purchase, supplier or purchase price (`403`, the mock too), and a snapshot's
`PosStaff.permissions` is what a PIN session of the person's role holds
(`pin_session_permissions`), not the account's list, section 5.7; v0.31.0, 2026-12-13, #653, proposed: `PairingCode.id`,
`Device.pairing_code_id` and `GET /v1/devices?active=true`, section 5.8; v0.30.5, 2026-12-13, #655,
text only, proposed: a table merge's void is no move when the server refuses the other order only
as it writes it (the push is written again without it), nor when the same push voids the copy,
section 5.1 rule 2b; the database's proof columns take the one spelling of section 5.7 too;
v0.30.4, 2026-12-13, #627, text only,
proposed: the web build's browser profile holds the vault key too, so the threat table's
"Nothing" for a copy of the device's database does not hold for it, section 5.7; v0.30.3, 2026-12-13, #624,
proposed: a new pairing QR ends the earlier unused one of the same account, location and
device name (`410 pairing_code_expired` for the old one), section 5.8; v0.30.2, 2026-12-13, #627,
text only, proposed: a repeat of a pairing after the device was un-paired is `409
pairing_code_used`, section 5.8; v0.30.1, 2026-12-13, #626,
proposed: a proof has one base64 spelling (section 5.7); a void that replaces the one the server
holds needs, to change `was_prepared`, a PIN typed for it and, on a sent line, `pos.void`
(section 5.1 rule 2c); a table merge's void is stored not prepared only when its own push brings
a new copy of the line to the other order, and needs `pos.void` either way (rule 2b); a prepared
void backs no merge copy (section 5.2 `price_changed`); same-instant ties leave the offset out
(rule 2); v0.30.0, 2026-12-13, #643,
proposed: `costing.read` joins `PIN_SESSION_EXCLUDED_PERMISSIONS`, so a PIN session reads no dish
cost, margin, recipe, price or stock ledger (`403` on the routes that need it, cost fields null
elsewhere) and the mock answers the same, section 5.7, and `GET /v1/alerts` leaves out the cost
alerts for it, section 6; v0.29.0, 2026-12-12, #593,
proposed: a PIN session's permission list leaves out the back-office writes it cannot make
(`PIN_SESSION_HELD_WRITES`, `x-pin-session-held-writes`), a write with a PIN-shaped token is `403`
before the token is looked up, and the mock refuses those writes too, section 5.7; v0.28.4,
2026-12-12, #620, proposed: a void
the server holds changes only with a new PIN proof, else it is kept and the order flagged
`identity_unverified`, section 5.1 rule 2c; v0.28.3, 2026-12-12, #612, proposed: a table
merge's void is stored with `was_prepared: false`, so inventory takes the dish once, section 5.1
rule 2b and section 5.3 rule 17; v0.28.2, 2026-12-11, #590, text only: a PIN
session token reads (any write outside `/v1/pos/*` is `403`), and what its `401`s are, section 5.7;
v0.28.1, 2026-12-11, #600,
text only: the `settings_not_saved` message for a caller who cannot save settings names who can,
section 5.8; v0.28.0, 2026-12-11, #305,
proposed: `POST /v1/devices/pairing-codes` is refused with `422 settings_not_saved` until the
restaurant's settings are saved, `GET` and `PATCH /v1/settings` are on the real API, and
`default_tax_rate` may only be saved as `0.16` or `0.08`, section 3 "Settings" and section 5.8;
v0.27.3, 2026-12-11, #150: the `Idempotency-Key`
of a create is 1 to 255 characters, as the real API already answers, section 3; v0.27.2, 2026-12-11, #570, text only: turning a
menu item back on is refused while its category, a group or its station is archived, section 3;
v0.27.1, 2026-12-11, #569, text only:
`ModifierOption.ingredient_effects` (recipe quantities) is `[]` for a caller without
`costing.read` on user-token reads, as the real API since TM-555; v0.27.0, 2026-12-11, #564,
proposed: the storeroom's money, the stock ledger and recipes are costing data, as the database
has them since TM-562: `GET /v1/inventory/movements`, `GET /v1/recipes`, `GET /v1/recipes/{id}`
and `GET /v1/inventory/counts/{id}/variance` need `costing.read`, and the kitchen's reads answer
every cost as null and a production batch's `consumed` as `[]` for a caller without it,
section 3 "Inventory"; v0.26.0, 2026-12-10, #416,
proposed: `GET /v1/shifts/{id}/stray-payments` lists every stray payment of a shift, a page at a
time, in the order the report keeps its 50, for `sales.review` (section 3; section 5.5 rule 7);
v0.25.1, 2026-12-10, #481,
proposed, no new field: a new line that is the same as a line of an order merged into this one
(a table merge's copy) is checked against that line, not the menu, so an honest merge after a
price rise is not held `price_changed`, section 5.1; v0.25.0, 2026-12-10, #325, proposed: a manager
renames a device, `PATCH /v1/devices/{id}` with `{"name": ...}`, section 5.8; v0.24.1, 2026-12-10, #476,
no new field: a closed shift's moved sales rebuild an order ended only by `closed_at` or
`cancelled_at` with those columns and its status as the server last stored them by the count
(`pos_order.end_history`), not as they are now, so a later push of an earlier instant that
moves the sale is listed, section 5.5 rule 8 and section 8 (b); v0.24.0, 2026-12-10, #477, proposed: an item
sold by weight can have a minimum weight, `MenuItem.min_weight_kg` (kilos, from 0.001 to 1000, set on `POST` and
`PATCH /v1/menu/items`, a null clears it): a new line under it raises `price_changed`, and with none set
the 1 g floor stays, sections 3 and 5.1; v0.23.0, 2026-12-10, #410
as ERMO answered it: cash taken into a closed shift while no shift of its register is open goes
to the first shift opened on the register after it (within two open days), not to the closed
shift: on a closed Sunday it is Wednesday's (his example; the same on an open day with no
shift open is proposed), no new field, section 5.5 rule 3 and section 8;
v0.22.4, 2026-12-10, #473, text
only: the tax rate a new line is checked against is the tenant's default in effect on its order's
business date (a change of the default starts with the business date it is made in), and a line
received on another business date may be at the rate of the day received, or at its order's day's
when that is not lower, `price_changed`, section 5.1; v0.22.3, 2026-12-10, #296, proposed: a void,
a reversal or a shift close dated before the thing it acts on is a reset device clock, never
replaces a fact the server holds and raises `clock_skew`, section 5.1 rule 2a; v0.22.2, 2026-12-10, #466:
no new field; a closed shift's moved sales (section 5.5 rule 8) know when the server first stored
an order's `closed_at` or `cancelled_at`, so an order ended only by them is listed truly
(section 8); v0.22.1, 2026-12-10, #485, text only: the
`why_es` of a held merge says the products move to the order the merge ends in only when this
order is paid and that one is at this location and counts in full, and stay otherwise; v0.22.0, 2026-12-10, #463: a
new line received on another business date than its order's is also checked against the menu of
the server's business date at the push (`price_changed`, section 5.1), and the real API serves the
five menu item routes (section 3); v0.21.2, 2026-12-10, #456, text only: the
`why_es` of a held merge says that clearing moves its products to the other order (when both
are paid) and the payment stays, and the one of a `merged_away` row says the order keeps its
payment if it has one, section 5.9;
v0.21.1, 2026-12-10, #472:
a clear with no `lines_go_to_order_id` of a held merge whose lines would go down a chain is
answered `426 upgrade_required`, not `409`, section 5.9; the server's shift report counts a
cleared merge with no line of its own left as no ticket and no sale, like the day's sales,
section 5.5; v0.21.0, 2026-12-10, #470: a
new line of an item sold by weight under 1 g (`qty` below 0.001) raises `price_changed`, and a
refused mark (`403`) or an unknown `location_id` is answered after the permission check, section 3
and 5.1; v0.20.0, 2026-12-10, #457:
a held merge's review row names where a clearance moves its lines
(`SalesReviewItem.lines_go_to_order_id`), and a clear may send it back to be checked
(`SalesReviewDecision.lines_go_to_order_id`), section 5.9; v0.19.0, 2026-12-10, #410:
a payment taken into a closed shift goes to the register's next shift up to two open days of
business date later, not two calendar days: a day counts unless it is one of the location's
`closed_weekdays`, and the next shift's own day always counts (ERMO's "Count open days"),
section 5.5 rule 3 and section 8; the two-day bound itself came with #385, 2026-12-08, as text
with no version line; v0.18.0, 2026-12-10, #462: a
menu item can be marked `sold_by_weight` (any quantity, its price per kilo still checked), a new line
with an archived option or another tax rate than the menu's raises `price_changed`, and the real
API's `PATCH /v1/menu/items/{id}` sets `open_price` and `sold_by_weight`, sections 3 and 5.1;
v0.17.0, 2026-12-10, #383: a closed shift's report lists the sales that moved to another shift, or
came in, after its count (`ShiftReport.moved_sales`, `moved_sales_omitted`, `MovedSale`), section
5.5 rule 8 and section 8; v0.16.0, 2026-12-10, #310:
a live order line, or one of its options, at another price than the menu's on the order's business
date raises the flag `price_changed`, which holds the sale (`HoldCause.price_changed`), and a menu
item can be marked `open_price`, sections 5.1 and 5.9; v0.15.0, 2026-12-09: the
permission `sales.review`, in `PIN_SESSION_EXCLUDED_PERMISSIONS`, is what clearing, acknowledging
and setting the start date need, section 5.9; v0.14.0, #408: `payment_shifts` text, section 5.1; v0.13.1, 2026-12-08 (text
only): the days a start-date move names as being re-counted (`recounting_from`, `recounting_to`)
and the sales readers' `recounting` flag are only those with POS orders, section 5.9; v0.5, 2026-12-08: a device
pairs by scanning a QR, section 5.8; v0.6, 2026-12-08: the back office sees and clears held
POS sales and sets each location's Tamal start date, section 5.9; v0.7, 2026-12-08: a repeated
pairing proves it is the first device with a retry secret, and the pairing models refuse a
blank or over-long app version and a blank device name, section 5.8; v0.8, 2026-12-08: a shift
keeps each tablet's first and latest opening and close (`Shift.received`), one never seen before that
differs holds the shift (`sync_conflict`) until a person clears it from the held list, and the
cashier who closed it or a manager can recount, sections 5.1 rule 6, 5.2 and 5.9; v0.8.1,
2026-12-08: the standing recount is kept apart (`Shift.recount`), so a tablet's next value
never pushes it out, and a recount by another person than the one who made it holds the
shift instead of replacing it, section 5.1 rule 6; v0.9, 2026-12-08: an order's sale counts
in one shift report, the shift of its closing payment (an order with no payment, the shift open
on the device that ended it), each shift keeps its own payments' money, the report lists the
location's payments that name no shift of it (`stray_payments`), and `GET /v1/orders` filters
by `table_id`, section 5.5; v0.10, 2026-12-08: a sale is decided when its order first ends and
never moves, a closed shift keeps the money it counted and lists what changed after its close
(`after_close`), an order with no payment of a shift of its location goes to a shift of a
business date at most a day from its own, a payment taken after its shift's close is money of
the register's next drawer (`paid_into_closed`), and a snapshot carries the closed shifts its
orders' payments name (`payment_shifts`), section 5.5; v0.10.1, 2026-12-08: text only, a payment taken after a
close into the register's next drawer and reversed after that drawer's count stays in that
drawer's money, section 5.5 rule 3; v0.10.2, 2026-12-08: text only, `cannot_clear_own_hold`
also covers a hold the caller can't be shown not to have taken part in, with its three Spanish
lines, and the mock answers the real API's shipped rule, sections 2 and 5.9; v0.11, 2026-12-08:
a location's start date says which days are still being re-counted after a move
(`recounting_from`, `recounting_to`, `recounting_es`), and `too_many_orders` is deprecated,
section 5.9; v0.12, 2026-12-08: a shift report's `stray_payments`, `after_close` and
`paid_into_closed` list at most 50 rows each and count the rest (`*_omitted`), section 5.5
rule 7; keeping the values that stand on a held shift needs no new reason, and section 5.9
records ERMO's two decided rules, `ownerdate` and `warn`; v0.13, 2026-12-08: a shift's
`resolution.reason_by` names who wrote the kept reason, section 5.9, and one order's many rows
of a kind no longer all take its counted cash in `after_close`, section 5.5 rule 7; v0.14,
2026-12-09: a snapshot's `payment_shifts` also holds the closed shift that is the drawer of a
late payment, and the server report loads the next shifts of another register's closed shift
that a payment names, section 5.5 rule 3 and section 8, no field changed).
The POS half was drafted
for Guillermo to build against now; the ERP half is a first draft that Arturo owns and will
reshape as he implements it.

What the POS half settles: an order merges fact by fact, so any number of devices in any order
of arrival end the same (section 5.1); a push is checked one document at a time, and a document
that does not pass the models comes back `rejected` with code `invalid` while the rest is
merged (section 5.2); sync cursors, a snapshot for a device that starts in the middle of a
shift, and a pull that carries a changed location (section 5.5); what printing needs (section
5.6); who did it on a shared device, proven by the PIN typed (section 5.7); pairing (section
5.8); held sales and the Tamal start date (section 5.9). Every whole number of a POS document
that is not money stops at 9,999 (section 4).

| What | Where |
|---|---|
| The models | `packages/api-contracts/src/tamal_contracts/` |
| The contract of record (OpenAPI 3.1) | `packages/api-contracts/openapi/tamal.v1.json` |
| A server that answers every endpoint | `apps/mock-api` |
| The TypeScript types and client, generated from the OpenAPI file | `packages/api-client` (`@tamal/api-client`) |
| The money rules as code, and their test cases | `tamal_contracts/money.py`, `packages/api-contracts/vectors/totals.json` |
| The same money rules for the client, compared with the server's on random orders | `packages/money` (`@tamal/money`) |
| The sync merge rules as code (no database, no HTTP) | `packages/pos-core` (`tamal_pos_core`) |
| Roles and permissions | `tamal_contracts/permissions.py` |
| The PIN sums as code, and their test cases | `tamal_contracts/pin.py`, `packages/api-contracts/vectors/pin.json` |

```bash
TAMAL_ENV=development uv run uvicorn tamal_mock_api.app:app --port 8600     # then open http://127.0.0.1:8600/docs
uv run python -m tamal_mock_api.export_openapi         # rewrite the OpenAPI file
uv run python -m tamal_mock_api.export_openapi --check # fail if it is stale (CI runs this as a test)
pnpm generate:api                                      # then rewrite the TypeScript types (a test fails if they are stale)
```

## 1. Wire rules

1. JSON, `snake_case`. The base path is `/v1`.
2. **Money is an integer number of centavos.** `2800` is $28.00. Never a float, never a string.
   An amount is within ±(2^53 - 1), the integers a JSON number carries exactly in every client.
3. **Quantities, unit prices, percentages and rates are decimal strings**: `"1.5"`, `"0.168"`,
   `"34.1"` (percent points), `"0.16"` (a rate). A JSON number is refused, also a whole one
   (`2`), so no client ever rounds them through a float. Unit prices are pesos per unit,
   without IVA. Each kind has its digits: a quantity up to 12 before the point and 6 decimals,
   a percentage 3 and 4, a tax rate 1 and 4 and never negative (from `"0"` to `"9.9999"`).
   Zeros that change nothing (`"01.50"`) are not counted.
4. Instants are RFC 3339 with an offset. A `business_date` is a plain date in the location's
   time zone: a sale at 01:30 belongs to the day before when the cutoff is 05:00. Since v0.199.0
   (#1776): the cutoff counts to its seconds and any fraction (`05:00:30`), and every
   implementation reproduces `vectors/business_day.json` (summer time included).
5. Ids are UUIDs. **Whatever a POS device creates gets its id on the device** (UUIDv7).
6. A request with an unknown field is refused (422); inside a pushed POS document it makes only
   that document `rejected` (section 5.2). A client must ignore unknown fields in a response, so
   the server can add fields without breaking old apps.
7. People read Spanish, developers read English: every error carries `message` and `message_es`.
8. Text in a POS document is never blank: `null`, or at least one character that is not a
   space. The database refuses blank text, so the contract refuses it first.
9. The counts the money rules read (how many times a modifier is taken, the number `seq` of a
   check) are integers from 1 to 9,999: a JSON integer and nothing else, like money.

## 2. Cross-cutting behaviour

**Authentication.** Two bearer tokens, and three ways to hold one:

- `deviceAuth`: the token a device received when a manager paired it. Used by `/v1/pos/*`. It
  only works for the device's location. **It does not expire**: a tablet that was offline for
  a week must still be able to send what it sold, and there is nothing to renew it with.
  Un-pairing the device is what ends it (section 5.8).
- `userAuth`, as an **account session**: a person who signed in with their own account
  (Supabase Auth). Used by everything except `/v1/pos/*`.
- `userAuth`, as a **PIN session token**: a person who typed their PIN on a paired device.
  The device trades the proof of that PIN for a short-lived token (`POST /v1/pos/sessions`,
  section 5.7) and sends it where `userAuth` is asked. It carries the person's role without
  the permissions that need an account. `GET /v1/me` says which kind the caller is
  (`session`: `account` or `pin`).

Each fact inside a pushed document says which staff member did it (`by`) and who authorized
it (`authorized_by`), because an offline action cannot be authenticated when it happens. The
server checks both when the push arrives (section 5.7).

`401` has three codes, and the app does something different for each:

| `code` | What happened | What the app does |
|---|---|---|
| `device_revoked` | The device was un-paired. | Stops syncing, keeps what it has not sent, and offers to pair again. |
| `session_expired` | A PIN session token ran out, or its PIN session is over. | Asks for a new token with the same session; if that fails, asks for the PIN. |
| `unauthenticated` | Anything else: no token, a token the server does not know, a PIN proof that does not check. | An account session signs in again. |

**Permissions.** Each operation names the permission it needs in `x-permission`. The role to
permission table is `tamal_contracts.permissions`, and the OpenAPI file carries it as
`x-role-permissions`; `GET /v1/me` returns the caller's list and the app shows or hides modules
from it. Without the permission: `403`. A PIN session has its role's permissions minus
`PIN_SESSION_EXCLUDED_PERMISSIONS` and minus `PIN_SESSION_HELD_WRITES` (section 5.7);
`x-pin-session-excluded-permissions` and `x-pin-session-held-writes` in the OpenAPI file carry
those lists.

**Tenancy.** The tenant comes from the token, never from the request. Asking for another
tenant's row answers `404`, not `403`.

**Errors.** One body for every non-2xx answer:

```json
{"error": {"code": "version_conflict", "message": "...", "message_es": "...",
           "details": [{"field": "price", "message": "..."}], "request_id": "..."}}
```

| Status | `code` | When |
|---|---|---|
| 401 | `unauthenticated` | No token, or one the server does not know |
| 401 | `device_revoked` | The device was un-paired |
| 401 | `session_expired` | The PIN session token ran out, or the PIN session is over |
| 403 | `forbidden` | Missing permission |
| 403 | `role_not_allowed` | The role may not do this at this location (section 5.9) |
| 403 | `cannot_clear_own_hold` | The caller took part in the held order or cash shift, or that can't be ruled out (section 5.9) |
| 404 | `not_found` | Not there, or not yours |
| 404 | `pairing_code_invalid` | No such pairing code |
| 409 | `version_conflict` | You sent a `version` that is no longer current |
| 409 | `conflict` | A rule was broken (confirming a purchase with unmatched lines) |
| 409 | `idempotency_conflict` | Same `Idempotency-Key`, different body (for a push: different documents) |
| 409 | `pairing_code_used` | Another device already paired with this code |
| 409 | `device_id_taken` | This device id is already paired: to another location or restaurant, or still here |
| 409 | `not_held`, `not_informational` | Nothing to clear or acknowledge on that row now (section 5.9) |
| 409 | `sr_sales_on_or_after`, `held_sales_in_range` | The Tamal start date cannot move there (section 5.9). `too_many_orders` is deprecated since v0.11: no server answers it, and it is removed in the next breaking change |
| 410 | `pairing_code_expired` | The pairing code is too old |
| 402 | `plan_limit_reached` | The plan's photo captures for the month are used up |
| 413 | `payload_too_large` | A push over 1 MiB (section 5.2), or a file upload over 5 MiB (`POST /v1/files`) |
| 415 | `validation_error` | A file upload whose bytes are not a kind kept for its purpose (`POST /v1/files`; there is no separate `unsupported_media_type` code) |
| 422 | `validation_error` | The body does not match the contract |
| 422 | `settings_not_saved` | A pairing QR was asked for while the restaurant's settings are not saved (section 5.8) |
| 426 | `upgrade_required` | The app version is below `min_app_version`, or (since v0.21.1) a sales review clear that only an updated app can make (section 5.9). Never the answer to a push |
| 429 | `rate_limited` | Too many requests. Wait as long as `Retry-After` says |
| 503 | `unavailable` | The server cannot answer now. Wait as long as `Retry-After` says |

**`429`, `503` and `Retry-After`.** Any operation may answer them. `Retry-After` is a whole
number of seconds. A client waits that long and then sends the same request again; without
the header it backs off by itself. Nothing was stored. For the web build the API lists
`Retry-After` in `Access-Control-Expose-Headers`, or a browser hides it from the app; the mock
does. The error body is the usual one when the API itself answers; what stands in front of
the API may answer `503` or `413` with a body of its own, so a client reads the status first.

**Lists.** `{"items": [...], "next_cursor": "..."}`. Send `next_cursor` back as `cursor`.
`limit` defaults to 50 or 100 and is at most 200.

**Updates.** `PATCH` changes only the fields you send. Every mutable resource has a `version`;
send it back to get a `409` instead of overwriting someone else's change.

**Deletes.** `DELETE` archives. History that points at the row is kept, and reports still show it.

**Retries.** Creates accept an `Idempotency-Key` header of 1 to 255 characters (an empty or longer
one is `422`): the same key replays the first answer.
Every `create...` operation takes it, a menu item and a modifier group included.

- **The POS push takes one too**, and for a push the key stands for the **documents**,
  not the bytes: `sent_at` is new on every attempt and is left out of the comparison. The
  same key with the same documents replays the first answer; with other documents it answers
  `409 idempotency_conflict`. The key is optional: a push with no key, or one whose key the
  server has forgotten, is merged again, and merging the same documents twice changes nothing
  (section 5). What the key adds is the very same answer, without the work.
- **Pairing needs none.** Creating a pairing code takes no key (a second code does no harm,
  and each lasts minutes). `POST /v1/devices/pair` is repeatable by itself: the same code from
  the same `device_id` pairs again until the code expires (section 5.8).
- **Not settled:** `import_purchase_cfdi`, `import_purchase_photo` and `upload_file` create
  something and take no key. They belong to the ERP half and are left as they are; see
  section 8.

**App version.** The app sends `X-Tamal-App-Version` on every request. Below the minimum, the
API answers `426` and the app must update. **A push is never answered `426`**: a device that
was offline over a forced update must still deliver what it sold, so the app pushes its
outbox first and updates after. The snapshot and the pull do answer it. `GET /v1/health`
needs no token and says the minimum, so an app can know before it tries.

## 3. Endpoint map

Generated from the OpenAPI file on 2026-12-02. If this table and the file disagree, the file wins.

**Session**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/health` | Is the server there | `nothing` |
| GET | `/v1/me` | Who am I and what may I see | `any login` |

**POS sync**

| Method | Path | What it does | Needs |
|---|---|---|---|
| PUT | `/v1/pos/factura-requests/{id}` | Write down a guest's invoice data from a device, added by id (#1904, section 5.16) | `device token` |
| POST | `/v1/pos/factura-requests/{id}/done` | A manager marks a guest's factura as made (#1904) | `device token` and the manager's PIN session (`pos.reopen`) |
| PUT | `/v1/pos/menu-items/{menu_item_id}/availability` | A manager, or the cook, marks a dish sold out, or back, from a device (v0.58.0, #1244; v0.145.0, #1664) | `device token` and a manager's PIN proof, or the marking person's PIN session (`pos.sold_out`) |
| POST | `/v1/pos/sessions` | Get a token for a PIN session | `device token` |
| GET | `/v1/pos/shifts/{id}/report` | Read a shift report from a device | `device token` |
| GET | `/v1/pos/snapshot` | Everything a device needs to sell at one location | `device token` |
| GET | `/v1/pos/sync/pull` | What changed after a cursor | `device token` |
| POST | `/v1/pos/sync/push` | Send what the device created or changed | `device token` |

**Orders and shifts**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/orders` | List orders | `reports.read` |
| GET | `/v1/orders/{id}` | Read an order with its full trail | `reports.read` |
| GET | `/v1/shifts` | List cash shifts | `reports.read` |
| GET | `/v1/shifts/{id}` | Read a shift report | `reports.read` (an open shift also `pos.reopen`, since v0.143.0) |
| GET | `/v1/shifts/{id}/stray-payments` | List every stray payment of a shift (v0.26) | `sales.review` |
| GET | `/v1/closed-shifts` | List closed shifts to read a corte again (#2000) | `pos.shift` (without `reports.read`: only one's own) |
| GET | `/v1/closed-shifts/{id}` | Read a closed shift's corte (#2000) | `pos.shift` (without `reports.read`: only one's own) |
| GET | `/v1/factura-requests` | The invoice data guests left, oldest first (#1904, section 5.16) | `pos.reopen` |

**Sales review** (section 5.9; the writes also follow the approval rule there)

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/sales/review` | POS sales held or not whole, to review | `reports.read` |
| POST | `/v1/sales/review/{order_id}/clear` | Clear a held sale | `sales.review` + rule |
| POST | `/v1/sales/review/{order_id}/acknowledge` | Mark a merged-away order as seen | `sales.review` + rule |
| GET | `/v1/sales/cutovers` | Every location's Tamal start date | `reports.read` |
| GET | `/v1/sales/cutovers/{location_id}` | Read a location's Tamal start date | `reports.read` |
| PUT | `/v1/sales/cutovers/{location_id}` | Set, move or remove a location's Tamal start date | `sales.review` + rule |

**Menu**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/menu/categories` | List menu categories | `catalog.read` |
| POST | `/v1/menu/categories` | Create a menu category | `catalog.write` |
| GET | `/v1/menu/categories/{id}` | Read a menu category | `catalog.read` |
| PATCH | `/v1/menu/categories/{id}` | Update a menu category | `catalog.write` |
| DELETE | `/v1/menu/categories/{id}` | Archive a menu category | `catalog.write` |
| GET | `/v1/menu/items` | List menu items | `catalog.read` |
| POST | `/v1/menu/items` | Create a menu item | `catalog.write` |
| GET | `/v1/menu/items/{id}` | Read a menu item | `catalog.read` |
| PATCH | `/v1/menu/items/{id}` | Update a menu item (real API: the marks since v0.18, every field since v0.22, see below) | `catalog.write` |
| DELETE | `/v1/menu/items/{id}` | Archive a menu item | `catalog.write` |
| GET | `/v1/menu/modifier-groups` | List modifier groups | `catalog.read` |
| POST | `/v1/menu/modifier-groups` | Create a modifier group | `catalog.write` |
| GET | `/v1/menu/modifier-groups/{id}` | Read a modifier group | `catalog.read` |
| PATCH | `/v1/menu/modifier-groups/{id}` | Update a modifier group | `catalog.write` |
| DELETE | `/v1/menu/modifier-groups/{id}` | Archive a modifier group | `catalog.write` |

The real API's `PATCH /v1/menu/items/{id}` (since v0.18, #462; the rest of the menu routes: #463)
takes `MenuItemUpdate` and answers `MenuItem`, as the mock, on an account session (never a PIN
session). It changes only `open_price` and `sold_by_weight`; a body that sets any other field (but
`version` and `location_id`) answers `422 validation_error` and changes nothing. An item every
location sells needs a scope over every location, so a manager of one location marks only that
location's own items (`403` otherwise); another tenant's or an out-of-scope item is `404`; an old
`version` is `409 version_conflict`. Each change writes one audit row (`menu_item.marked`, the marks
before and after; since v0.21 the database writes it with the change); the same values again write
none. The answer is the item as a device at `location_id` sees it (the body's; else the item's own
location; else the caller's first location with a price today), with `price` 0 when it has none
there today. Since v0.21 the permissions are checked first: a `location_id` the caller cannot see
is `404 not_found` ("menu item", as any out-of-scope row) only after them, and changes nothing.

Since v0.22 (#463) the real API serves the five menu item routes (the categories and modifier
groups are still the mock's), on an account session only (never a PIN session; never the WhatsApp
agent's tools, which go through `propose_change`). The two reads need `catalog.read`; they show an
item as a device at a location sees it (the `location_id` asked, else the item's own, else the
caller's first location with a price today), and a location's list holds its own items and those
every location sells. The writes need `catalog.write` and follow the marks' rules above:

- `PATCH` changes any field of `MenuItemUpdate`. A field of the item itself (name, short name,
  category, kind, SKU, order, `is_active`, the marks, `min_weight_kg` since v0.24.0,
  `modifier_group_ids`) of an item every location
  sells needs a scope over every location (`403` otherwise). A location's `price`, `tax_rate`,
  `station_id` and `is_available` are for the body's `location_id`, else the item's own location,
  else every location (a scope over all of them); one location in scope is enough for its own
  values, so a manager sets her location's price of a dish every location sells. Another location
  than an item's own is `422`. A new price or tax rate starts today (the location's business date)
  and never changes past sales: the price row in effect ends yesterday, or one that starts today is
  changed. A null clears `short_name`, `sku`, `station_id` and (since v0.24.0, #477)
  `min_weight_kg`, (since v0.37.0, #750) `min_price`, (since v0.83.0, #1236) `target_food_cost_pct` and (since v0.104.0, #1544)
  `description`, and puts `tax_rate` back to the tenant's default; on any other field it is
  `422` (`allergens` is cleared with `[]`; an allergen not in `Allergen` is `422`). A `min_weight_kg` under 0.001 or over 1000 is `422 validation_error`. A body of the marks
  alone with a `location_id` of another location than the item's own is `422` too (since v0.24.0,
  #488). A station needs one location. A category, group
  or station the catalog does not have (or has archived), a group listed twice, or a station of
  another location is `422 validation_error` with the field in `details`, and changes nothing.
  Since v0.27.2 (#559, #570) turning an item back on (`is_active` true on an archived item) is also
  `422 validation_error` while its category, one of its modifier groups or its station (at a
  location) is archived, even when the body names none of them: `category_id`, `modifier_group_ids`
  or `station_id` is in `details`, and the item stays archived. The same request can fix it: send
  another `category_id`, the item's full `modifier_group_ids` list (it replaces every link, so links
  to groups not in it go, archived ones included), or another `station_id` (or null) for that
  location. One
  audit row per change, `menu_item.updated`, with only the fields that changed (a location's under
  `at`); a body of the marks alone is still `menu_item.marked`. Every change moves `version`.
- `POST` with no `location_id` makes an item every location sells, priced the same at each (a scope
  over every location); with one, that location's own item priced there (`404` for a location out
  of scope). Audit row `menu_item.created`. An `Idempotency-Key` replays the first answer.
- `DELETE` archives the item (`is_active` false, hidden from the devices' next pull, kept for
  reports), with the scope of a field of the item; again is `204` and changes nothing. Audit row
  `menu_item.archived`.

**Floor and stations**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/floor/areas` | List areas | `catalog.read` |
| POST | `/v1/floor/areas` | Create a area | `catalog.write` |
| GET | `/v1/floor/areas/{id}` | Read a area | `catalog.read` |
| PATCH | `/v1/floor/areas/{id}` | Update a area | `catalog.write` |
| DELETE | `/v1/floor/areas/{id}` | Archive a area | `catalog.write` |
| GET | `/v1/floor/tables` | List tables | `catalog.read` |
| POST | `/v1/floor/tables` | Create a table | `catalog.write` |
| GET | `/v1/floor/tables/{id}` | Read a table | `catalog.read` |
| PATCH | `/v1/floor/tables/{id}` | Update a table | `catalog.write` |
| DELETE | `/v1/floor/tables/{id}` | Archive a table | `catalog.write` |
| GET | `/v1/stations` | List stations | `catalog.read` |
| POST | `/v1/stations` | Create a station | `catalog.write` |
| GET | `/v1/stations/{id}` | Read a station | `catalog.read` |
| PATCH | `/v1/stations/{id}` | Update a station | `catalog.write` |
| DELETE | `/v1/stations/{id}` | Archive a station | `catalog.write` |

**Staff and devices**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/devices` | List paired devices | `devices.manage` |
| POST | `/v1/devices/pair` | Trade a pairing code for a device token | `pairing code` |
| POST | `/v1/devices/pairing-codes` | Create a pairing QR for a new device | `devices.manage` |
| POST | `/v1/devices/pairing-codes/lookup` | See what a pairing code is for, without spending it | `pairing code` |
| PATCH | `/v1/devices/{id}` | Rename a device | `devices.manage` |
| DELETE | `/v1/devices/{id}` | Un-pair a device | `devices.manage` |
| GET | `/v1/staff` | List staff | `staff.manage` |
| POST | `/v1/staff` | Create a staff member | `staff.manage` |
| GET | `/v1/staff/{id}` | Read a staff member | `staff.manage` |
| PATCH | `/v1/staff/{id}` | Update a staff member | `staff.manage` |
| DELETE | `/v1/staff/{id}` | Archive a staff member | `staff.manage` |
| PUT | `/v1/staff/{id}/pin` | Set a person's PIN | `staff.manage` |
| GET | `/v1/locations/{id}/staff-today` | Who works today at a location (v0.169.0, #1736) | `pos.reopen` |
| GET | `/v1/locations/{id}/tablets` | How the location's tablets are (#1927) | `pos.reopen` |
| GET | `/v1/locations/{id}/device-clocks` | Tablets with a wrong clock (TM-2153) | `alerts.read` |

**Who works today** (v0.169.0, #1736, proposed, recommended default "caja-con-fondo"). A manager's
Caja says "Hoy trabajan: Ana, Beto, Chuy". `GET /v1/locations/{id}/staff-today` lists every person
who typed their PIN on a device of the location during its business day (a PIN session: the POS's
sign-in), once, at their first session of the day (`since`, the device's clock), the first in
first, a tie by name, then id; a session the server flagged `identity_unverified` counts for nobody.
Only someone who may reopen (`pos.reopen`: owner, admin, manager) is told, with their own account or
a PIN session's token (`tamal_pos_core.staff_today.may_see_staff_today`, vectors
`staff_today.json`); anyone else is `403` before the location is read, a location not the caller's
is `404`. It names people, never money: an open shift's figures stay `pos.reopen`'s (5.5, #1666).

**Tablets with a wrong clock** (TM-2153). `GET /v1/locations/{id}/device-clocks` (`alerts.read`)
answers `list[DeviceClock]`: each paired (not un-paired) tablet of the location whose latest push
was sent more than the clock skew tolerance (5 minutes, `DEFAULT_CLOCK_SKEW_TOLERANCE`) from the
server's clock, by name, then id. A row has the tablet (`device_id`, `device_name`), the person of
its latest PIN session the server holds (`staff_id` and its display name `staff_name`, so a
manager on a PIN session, who may not list the staff, reads the name; null: none), `ahead_ms`
(within ±10^13 ms, held at that edge; the tablet's clock
less the server's at that push; positive = ahead, negative = behind) and `seen_at` (the server's
clock then). A tablet leaves the list once it pushes again with a right clock. The POS's Alertas
shows one line per tablet, "La tablet de Ana tiene la hora mal (27 h adelantada)" (proposed). A
location not the caller's is `404`.

**How the location's tablets are** (#1927, proposed, recommended default "tablets-al-dia").
At closing a manager asks "¿todo al día?" of every tablet, not only the one in her hand.
`GET /v1/locations/{id}/tablets` lists every paired device of the location (an un-paired one is left
out), by name, at most `TABLETS_MAX` (100): `connected` when the server heard from it within
`connected_within_seconds` (180) of `server_time`, by the server's clock; `last_seen_at`
(`pos_device.last_seen_at`, written at most once a minute); `unsent`, what its latest pull said it had
not sent (`outbox_count`, section 9), null when no pull said it since its pairing or since its last push
began (the push empties the report); `this_device` for the device of the caller's PIN session. Only
someone who may reopen is told, with their own account or a PIN session's token
(`tamal_pos_core.tablets.may_see_tablets`); anyone else is `403` before the location is read, a location
not the caller's is `404`, a device token is `401`. It names devices, never tokens, salts, ids, folio
prefixes, people or money; the rows are read as the backend after those checks, since `pos_device`'s
policy asks `devices.manage`, which a PIN session never holds. The tablet sends `outbox_count` (the
orders, shifts and cash movements of the location still on their way; a refused one is not) and
`outbox_oldest_at` (when some wait) on every pull since #1927. The mock keeps every device's
report for this list, but its guest checkout gate hears only the demo device's (browser tests share one
mock); the real gate is unchanged.

**Settings**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/locations` | List locations | `catalog.read` |
| POST | `/v1/locations` | Create a location | `settings.manage` |
| GET | `/v1/locations/{id}` | Read a location | `catalog.read` |
| PATCH | `/v1/locations/{id}` | Update a location | `settings.manage` |
| GET | `/v1/settings` | Read the restaurant's settings | `catalog.read` |
| PATCH | `/v1/settings` | Change the restaurant's settings | `settings.manage` |

**The restaurant's settings** (v0.28, #305, proposed). The real API serves `GET` and `PATCH
/v1/settings` for the caller's restaurant (account session; the database checks `settings.manage`
again). A restaurant that never saved them is read as the starter settings: IVA 16 %, tips 10, 15
and 20 %, and short Mexican-Spanish lists of void, discount, cash movement and waste reasons, all
editable. The first `PATCH` of such a restaurant saves the whole document, even when the values it
sends equal the starters, so a settings screen confirms them by sending its form. A body with no
field to change is `422 validation_error`. After the first save, a `PATCH` changes only the fields
it sends (a null leaves a field alone), the same values again write nothing, and a `version` that is
no longer current is `409 version_conflict`. `default_tax_rate` is `0.16` or `0.08` and nothing
else (`422 validation_error` otherwise): a sold line keeps the rate it was sold at. Percentages are
0 to 100, at most 10 tips and 50 reasons per list, each reason with its own `code` and a label of
1 to 120 characters. Every change
is audited and reaches the devices in their next pull. Settings are saved when the restaurant's
document holds the rate, the tips and the four reason lists (`app.tenant_settings_saved`).

`chart_colors` (TM-2056, proposed) is the color of each concept in the charts: `supplies`,
`payroll`, `expenses`, `fixed_costs`, `commissions` and `dish_cost`, each a `PaletteColor` key
(`naranja`, `lila`, `celeste`, `rosa`, `amarillo`, `azul`, `lima`, `arena`, `durazno`, `gris`), never
a hex code: the app decides how each looks. A `PATCH` that changes one sends all six; a restaurant
that never saved them reads the starters. Profit and sales keep fixed colors and are not here.

**Inventory**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/ingredients` | List ingredients | `inventory.read` |
| POST | `/v1/ingredients` | Create a ingredient | `inventory.write` |
| GET | `/v1/ingredients/{id}` | Read a ingredient | `inventory.read` |
| PATCH | `/v1/ingredients/{id}` | Update a ingredient | `inventory.write` |
| DELETE | `/v1/ingredients/{id}` | Archive a ingredient | `inventory.write` |
| POST | `/v1/inventory/adjustments` | Opening balance or a manual adjustment | `inventory.write` |
| GET | `/v1/inventory/counts` | List physical counts | `inventory.count` |
| POST | `/v1/inventory/counts` | Start a physical count | `inventory.count` |
| GET | `/v1/inventory/counts/{id}` | Read a count | `inventory.count` |
| POST | `/v1/inventory/counts/{id}/close` | Close a count | `inventory.write` |
| PUT | `/v1/inventory/counts/{id}/lines` | Save counted quantities | `inventory.count` |
| GET | `/v1/inventory/counts/{id}/variance` | Theoretical versus real | `costing.read` |
| GET | `/v1/inventory/movements` | The stock ledger; `newest_first` puts the last to happen first (v0.132.0) | `costing.read` |
| GET | `/v1/inventory/production` | List production batches | `inventory.read` |
| POST | `/v1/inventory/production` | Record a production batch | `inventory.write` |
| GET | `/v1/inventory/stock` | What should be on the shelf | `inventory.read` |
| GET | `/v1/inventory/waste` | List waste | `inventory.read` |
| POST | `/v1/inventory/waste` | Record waste | `inventory.waste` |
| GET | `/v1/recipes` | List recipes | `costing.read` |
| POST | `/v1/recipes` | Create a recipe or a new version of one | `inventory.write` |
| GET | `/v1/recipes/{id}` | Read a recipe | `costing.read` |
| GET | `/v1/storage-areas` | List storage areas | `inventory.read` |
| POST | `/v1/storage-areas` | Create a storage area | `inventory.write` |
| GET | `/v1/storage-areas/{id}` | Read a storage area | `inventory.read` |
| PATCH | `/v1/storage-areas/{id}` | Update a storage area | `inventory.write` |
| DELETE | `/v1/storage-areas/{id}` | Archive a storage area | `inventory.write` |

**The storeroom's money is costing data** (v0.27, #564, proposed; the database since TM-562,
`02-data-model.md` section 3.4). The stock ledger, recipes and a count's variance need
`costing.read`: a sale's or a dish's waste movements add up to the recipe, and the variance
shows what the count expected. The kitchen (`inventory.read`, `inventory.count`,
`inventory.waste`) keeps stock on hand, counts, waste and production quantities, and a cashier
records waste; for a caller without `costing.read` every cost in those answers is null
(`Ingredient.current_cost`, `StockItem.unit_cost` and `value`, `WasteEntry.value`,
`ProductionBatch.unit_cost`, `CountSummary.difference_value`), and a production batch's
`consumed` (ledger rows) is `[]`. Every role that holds `inventory.write` holds `costing.read`
today, so the writes (`POST /v1/recipes`, adjustments, production, closing a count) answer
their costs as before. The real routes read the costs through the `costing.read` tables
(`waste_entry_cost`, `production_batch_cost`, `ingredient_price`, the ledger) with a left join,
so RLS gives the null; none is built yet (#178, #205). A count's expected quantities and their
unit cost are `costing.read` in the database (`stock_count_expected`, since v0.33, #659; before,
`inventory.write`, which the database leaves a PIN session), and the
variance and `CountSummary.difference_value` are summed from the ledger (`02-data-model.md`
section 4), which row-level security gives only a caller with `costing.read`, for a count in their
tenant at a location they can see: the count list answers
`difference_value` null to the kitchen, and the variance route answers `403` without
`costing.read`.

**A recipe someone else changed is not written over** (#2231). `POST /v1/recipes` takes an
optional `recipe_version`: the `recipe_version` of the recipe the sender saw, 0 when the target
had none. It is compared with the recipe in effect today, in the transaction that saves and under
its locks, so of two saves over the same version only one goes in. Another version is `409
version_conflict` and nothing is saved; the same recipe again writes nothing and answers the
stored one, whatever the number says. Not sent: saved as before. An ingredient's price, and the
recipe of a preparation the recipe uses, are not changes of this recipe. Limit: a draft over a
confirmed recipe and a recipe that starts on a later day are not protected by the version, since
it is compared with the recipe in effect today (no screen sends either).

**Purchasing**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/purchases` | List purchases | `purchasing.read` |
| POST | `/v1/purchases` | Create a draft purchase | `purchasing.write` |
| POST | `/v1/purchases/import/cfdi` | Turn a supplier's CFDI XML into a draft purchase | `purchasing.write` |
| POST | `/v1/purchases/import/photo` | Turn a photo of a supplier note into a draft purchase | `purchasing.write` |
| GET | `/v1/purchases/{id}` | Read a purchase | `purchasing.read` |
| PATCH | `/v1/purchases/{id}` | Edit a draft purchase | `purchasing.write` |
| POST | `/v1/purchases/{id}/confirm` | Confirm a purchase | `purchasing.write` |
| POST | `/v1/purchases/{id}/reverse` | Reverse a confirmed purchase | `purchasing.write` |
| GET | `/v1/purchase-orders` | List purchase orders | `purchasing.read` |
| POST | `/v1/purchase-orders` | Save a purchase order | `purchasing.write` |
| GET | `/v1/purchase-orders/{id}` | Read a purchase order | `purchasing.read` |
| POST | `/v1/purchase-orders/{id}/cancel` | Cancel what is pending of an order | `purchasing.write` |
| POST | `/v1/purchase-orders/{id}/receipts` | Receive a delivery of an order | `purchasing.write` |
| GET | `/v1/purchasing/capture-usage` | Photo captures used this month | `purchasing.read` |
| GET | `/v1/purchasing/reorder-suggestions` | What to order, grouped by supplier | `purchasing.read` |
| GET | `/v1/suppliers` | List suppliers | `purchasing.read` |
| POST | `/v1/suppliers` | Create a supplier | `purchasing.write` |
| GET | `/v1/suppliers/{id}` | Read a supplier | `purchasing.read` |
| PATCH | `/v1/suppliers/{id}` | Update a supplier | `purchasing.write` |
| DELETE | `/v1/suppliers/{id}` | Archive a supplier | `purchasing.write` |

Saving an invoice (`POST /v1/purchases/{id}/confirm`) can say what it is, and all of it is one
transaction (TM-2232):

- **`purchase_order`: a delivery of this order.** Its goods that the order asked for count as
  received, in the base unit, also what is over (`extra_base`); the others only enter the stock. One
  invoice is of one order. It carries the order's lines as the person saw them: when what came is
  not that any more, or the order was cancelled or came whole, `409` and nothing is saved. An order
  of another supplier, location or restaurant answers the same `404` as one that does not exist;
  one that names no supplier can be of any invoice, and goes on naming none. Reversing the invoice makes what it brought pending again.
- **`same_goods`: typed by hand before.** Only what the invoice brings is cancelled, each line whole
  though the quantity is another. What it does not bring stays as it was (stock, price, day, order)
  in a purchase of its own. One that does not stand any more is `409`:
  another standing invoice took it, whole or in part, or somebody cancelled it. One of another
  supplier is `422`. `GET /v1/purchases?deliveries_for={id}` lists what was typed of an order and
  this invoice may be, whatever its date. Reversing the invoice does not bring back what was typed: its stock goes out, and an
  order has it pending again.
- Both together: a delivery of an order already counts for it, so `purchase_order` can only name
  that same one (another is `422`). It links nothing: it makes a change of the order meanwhile a
  `409`. An order the person saw cancelled is not named.
- The same request again changes nothing. An invoice already saved without that order is `409`.

**Costing**

Each dish's `target_food_cost_pct` is its effective target and `target_source` says where it comes from: `dish` (its own, `PATCH /v1/menu/items/{id}`), `category` (its menu category's, `PATCH /v1/menu/categories/{id}`) or `restaurant` (`PATCH /v1/settings`, 32 when unset). `over_target` and `suggested_price` use it (since v0.83.0, #1236).

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/costing/dishes` | Cost, food cost % and margin of every dish | `costing.read` |
| GET | `/v1/costing/dishes/{menu_item_id}` | Where a dish's cost comes from | `costing.read` |
| GET | `/v1/ingredients/{id}/price-history` | Price history of an ingredient | `costing.read` |

**Finance**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/finance/card-terminals` | List card terminals | `finance.read` |
| POST | `/v1/finance/card-terminals` | Create a card terminal | `settings.manage` |
| PATCH | `/v1/finance/card-terminals/{id}` | Update a card terminal | `settings.manage` |
| GET | `/v1/finance/expense-categories` | List expense categories | `finance.read` |
| POST | `/v1/finance/expense-categories` | Create a expense category | `finance.write` |
| GET | `/v1/finance/expense-categories/{id}` | Read a expense category | `finance.read` |
| PATCH | `/v1/finance/expense-categories/{id}` | Update a expense category | `finance.write` |
| DELETE | `/v1/finance/expense-categories/{id}` | Archive a expense category | `finance.write` |
| GET | `/v1/finance/expenses` | List expenses | `finance.read` |
| POST | `/v1/finance/expenses` | Create a expense | `finance.write` |
| GET | `/v1/finance/expenses/{id}` | Read a expense | `finance.read` |
| PATCH | `/v1/finance/expenses/{id}` | Update a expense | `finance.write` |
| DELETE | `/v1/finance/expenses/{id}` | Archive a expense | `finance.write` |
| GET | `/v1/finance/income-statement` | Real profit for a period | `finance.read` |
| GET | `/v1/finance/payroll` | List payroll entries | `finance.read` |
| POST | `/v1/finance/payroll` | Create a payroll entry | `finance.write` |
| GET | `/v1/finance/payroll/{id}` | Read a payroll entry | `finance.read` |
| PATCH | `/v1/finance/payroll/{id}` | Update a payroll entry | `finance.write` |
| DELETE | `/v1/finance/payroll/{id}` | Archive a payroll entry | `finance.write` |
| GET | `/v1/finance/recurring-expenses` | List recurring expenses | `finance.read` |
| POST | `/v1/finance/recurring-expenses` | Create a recurring expense | `finance.write` |
| GET | `/v1/finance/recurring-expenses/{id}` | Read a recurring expense | `finance.read` |
| PATCH | `/v1/finance/recurring-expenses/{id}` | Update a recurring expense | `finance.write` |
| DELETE | `/v1/finance/recurring-expenses/{id}` | Archive a recurring expense | `finance.write` |
| GET | `/v1/finance/sales-goals` | List the sales goals by branch and weekday | `finance.read` |
| PUT | `/v1/finance/sales-goals/{location_id}` | Replace a branch's sales goals | `finance.write` |

`Expense.created_by` is the staff member (the movement's `created_by`) when `cash_movement_id` is
set, and the account that wrote it otherwise. A cash out of a POS drawer makes its expense by
itself; a correction of that cash out (or of a correction of it) sets the expense to the cash
out's amount minus every correction that points at it, and an amount of 0 or less removes the
expense (a later correction can bring it back). Since v0.185.0 (#1760, proposed, "corrige-su-cajon")
only the corrections in the cash out's own shift and location, through corrections of that shift,
count: as in the drawer (money rule 14), one filed in another shift changes nothing (migration
`20261227200000_pos_expense_own_drawer.sql`, which syncs again every expense a correction changed).

An expense category has a `color` (TM-2056, proposed), a `PaletteColor` key. Created without one,
it gets the first color of the palette no category of the restaurant uses, inactive ones included;
with the ten used, the least used one. Two categories may share a color; one outside the palette is
`422`. "Sin categoría", which the server finds by name for a drawer's cash out with no category, is
neither renamed nor deactivated, and an inactive category cannot take its name (`409 conflict`);
its color can change.

The income statement (v0.69.0, TM-1356; v0.71.0, TM-1375): `gross_profit` = `net_sales` -
`cost_of_goods` - `waste_value` - `inventory_shortage`; `net_profit` = `gross_profit` - `expenses` - `payroll` - `card_fees`, and
`net_margin_pct` is it over `net_sales`. Food thrown away is a cost of sales, on its own line. A
dish voided after it was cooked is in `waste_value` only (its sale is given back).
`inventory_shortage` is minus the value of the `count_adjustment` movements of the period, by
their own business day: positive is missing stock, negative a surplus, a movement with no value
counts 0, and `manual_adjustment` never counts. Waste already left the expected stock, so it is
not counted again. A cost counted as $0 is always said in `quality.missing_es` (TM-1376), with
several locations summed over them all: the pesos of the sales of dishes with no recipe (below
10 %; from 10 % the "Margen poco confiable" sentence says it, never both), how many ingredients
moved with no price, and how many sold lines were not taken from stock. So is what is not in the profit at all
(TM-1377): the pesos of confirmed purchase lines with no ingredient, never subtracted (a purchase
also recorded as an expense would count twice), and how many closed orders held for review add no
sale and no cost. `tips` and
`discounts` are memo lines. `data_since` (TM-2233) is the business day of a location's first sale,
so a client can tell "no history yet" from "closed", which are both zeros. Its first expense or
payroll says it only when it never sold; a recurring expense, waste or a count never do. A sale is one
this statement counts: a paid bill of Tamal, or a day or dish with sales imported from Soft
Restaurant; an open, held, left-out, cancelled or voids-only bill is not one. With several locations it
is the day of the last one to start by `end`, among those the caller sees: one that starts later is
left out, so a new location does not reach periods from before it. It is null when none had started by
`end`, and absent from an older server. A client that compares two periods takes the later of their
two dates, and does not compare when the older period starts before it. The dashboard's `net_profit` and `gross_margin_pct` are the
statement's.

Sales goals (v0.70.0, TM-1357): at most one per branch and weekday (`weekday` 1 = Monday ... 7 =
Sunday), `amount` in centavos, more than 0, without IVA. A weekday not listed has no goal. The
list has one item per branch the caller can see, with `goals: []` when it has none. `PUT` replaces
the branch's whole week in one transaction (an empty list clears it), so sending it again changes
nothing and it takes no `Idempotency-Key`; a repeated weekday, a weekday outside 1 to 7 or an
amount of 0 or less is `422`; a branch out of the caller's scope is `404`. There is no history:
a changed goal also changes how past weeks read.

Card terminals (v0.73.0, TM-1400): a branch's terminals, each with one `fee_pct` (credit and debit
not apart), `starts_on` and `ends_on` (the last day it is used; both included). Writing needs
`settings.manage`; there is no delete. A card payment is of the only terminal in use at its branch on
the order's business day; with none, or two or more, it is of none. `lines.card_fees_by_terminal`
gives per terminal `charged` (card amounts plus tips) and `fee`; the fees add up to `card_fees`
exactly at every granularity, `terminal_id: null` is what had no terminal (at the general
`card_fee_pct`), and it is empty with no card payments. A change of a terminal also changes past
days. `margin_after_card_fee` of a dish stays on the general percentage.

Which terminal took a card payment (v0.78.0, #1399): `Payment.terminal_id`, set once with the
payment and never changed after (null on cash and on a card payment of a tablet that did not say).
The tablet knows the branch's terminals from `PosSettings.card_terminals` (all of them, ended ones
too, oldest first; a change of one is a `settings` change in a pull). On a card payment it takes
the terminals in use on the order's `business_date`: none, it asks nothing and sends none; one, it
sends that one with no extra tap; two or more, the cashier picks, also offline. The server never
refuses a sale for it: an id it does not know, of another branch or outside its days is stored as
sent. The card fee line counts a payment under the terminal it names when that terminal belongs to
the branch and is in use that day; otherwise as if it named none (the only terminal in use that
day, else the general `card_fee_pct`).

**Reports**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/reports/dashboard` | The owner's home screen in one call | `finance.read` |
| GET | `/v1/reports/sales` | Sales grouped one way | `reports.read` |
| GET | `/v1/reports/voids` | The voids of business days, one row each (#1970) | `reports.read` |
| GET | `/v1/reports/losses` | Money lost: missing in counts, wasted, and paid over the cost before a rise | `finance.read` and `costing.read` |

Today's sales (v0.182.0, #1757, proposed, recommended default "ventas-hoy", waiter loop r36): `GET /v1/reports/sales` takes
`start` and `end` together, or neither; one alone is `422 validation_error`. With neither, the days are the location's business
day now: the server's clock in the location's time zone with its `business_day_cutoff` (the corte's boundary, so 1 a.m. is still
the evening before), never a device's clock; the answer's `start` and `end` name it. For `hour`, `staff`, `item` and
`payment_method`, a caller who sees several locations names one (`location_id`, else `422`). `group_by` `hour` and `staff` are worked out from the POS bills whose server-set
`business_date` is in the days (`tamal_pos_core.day_sales`, held bills included, as on the corte): a closed bill that counts as
a ticket is a sale of its `totals.total` (no tip). `hour`: one row per local hour a bill closed in, `key` `2026-12-27T23:00`,
`label` `23:00`, in time order across midnight, no `tips`. `staff`: the bill's total split by who held the table at each payment
(the hand-overs the server verified, as "Mi turno"), `tickets` the bills each person held when they closed, `tips` the tips of
every standing payment of the days' bills to who held the table when it was taken; `key` the person's id, `label` the name; the
biggest sale first. Rows carry no voids, and a person's row no discounts; the total carries both, and on a day one shift sold
the total's `net_sales`, `tickets`, `tips`, `discounts` and voids are that corte's. Needs `reports.read`: a manager's PIN session
reads it ("Ventas de hoy" on the tablet); a cashier, a waiter or a cook is `403`. The real API answers these four groupings
for at most 7 days (`day`, below, for more). A longer period or another grouping gets `422`.

TM-2238 adds `group_by=day`, for at most 366 days (`422` past it), with the same permission and location rules. One row for
every business date from `start` to `end`, days with nothing too, `key` and `label` the date (`2026-12-27`). A row is what
the report of that day alone totals (`net_sales`, `tickets`, `discounts`, `tips`, `dish_refunds`, the same rules as below),
with no voids. The total is the range's, as the other groupings', voids included. Up to 7 days the server reads what the
other groupings read, so they agree. For a longer period it adds up in the database the bills that need no rule of their
own and reads the documents of the others (merged ones, dish refunds, partial voids), all in one statement, so a push
that lands meanwhile is all in or all out; it never reads the sales facts, so a bill those could not take counts all the
same. A plain bill whose stored document is outside the contract is counted there, while the reports of up to 7 days
leave it out and log it.
Since TM-1859 (#1859, proposed, recommended default "mas-vendido", waiter loop r59), `item` too, from the same bills, days,
permission and location rule. By default ("Lo más vendido hoy" on the tablet), one row per dish (`key` the menu item's id, `label` the
name its latest line was sold under); `units` the units paid for on closed bills that count as tickets (a voided or replaced
line, the units a courtesy freed, all of a bill a courtesy freed or that was left at $0.00 (#1854's close, a staff meal) and the units a dish refund the rule accepts gave back are
out, as the corte counts them); `net_sales` the lines' `amounts.net` (their own discount and their share of the bill's out)
less what those refunds gave back; most units first, then the most money, then the label. The total is the other groupings'
(the corte's `net_sales`), plus `dish_refunds`: what those refunds gave back, so the rows' `net_sales` plus it are the total's,
to the centavo (while no sum reaches the cap). A refund the rule does not accept (`over`) takes no dish, except one over only
because it names a unit a courtesy freed (#1750): it takes the units paid for it covers.
Since TM-2030 (proposed, recommended default, waiter loop r105), `hour` and `staff` say the dish refunds too, as the corte's
"Devoluciones": the total and every row carry `dish_refunds`, and `net_sales` keeps the sale (the corte's), so
`net_sales - dish_refunds` is the corte's "Venta neta (con IVA)" and the screen's "Vendido", and the rows' add up to the total's.
A refund counts as the corte counts it: each `dish_refunded` the contract reads whose payment is on its bill (over the rule or
not), at its `amount` (never its tip), on the business date of its own `at` (the location's time zone and cutoff), never before
its bill's (#1687's rule), for a bill of a business date up to 7 days before it (`REFUND_REACH_DAYS`, as the corte reads them);
the server reads those older bills only for their refunds. `hour`: the local hour of its `at` (a row may hold only a refund:
`tickets` 0, `net_sales` 0). `staff`: who held the table when the payment it gives back was taken (whom that payment's sale is
credited to), else who held the bill when it closed; rows sort by `net_sales - dish_refunds`. The tip a refund gave back comes
off the total's `tips` and that waiter's on the refund's day (the corte's `dish_refund_tips`), never below 0.

TM-2237 adds `group_by=payment_method` and the optional query parameter `item_refunds_by_date=true` for `group_by=item`.
Both follow the same `day_refunds` rule as hour and waiter above. For every row and total, subtract `dish_refunds` from
`net_sales` once. A refund alone has zero sales and positive refunds. The amount returned excludes tips.

- `payment_method` keys rows by payment method (the corte's Spanish labels). Each standing payment of a closed
  ticket contributes its `amount`, excluding change and tips. Reversals and QR in review contribute nothing.
  Payments count in time and id order up to the discounted bill total. `unpaid` ("Sin cobro") appears for a
  shortfall or for a closed $0 bill (a courtesy) that no standing payment names: one ticket and $0.
  `tickets` counts each bill once per method that a standing payment names, even when a late discount leaves that
  payment no sale, and once in the total. A refund follows its `payment_id`.
  `tips` includes standing payments of open bills too, less tips returned, floored at zero per method and independently
  for the total, as for waiters.
- `item` with the flag counts paid units sold in the requested business dates, less units from those sales returned
  within the same dates. A refund of an earlier bill affects only `dish_refunds`, leaving the period's units intact.
  The row keeps its sales before refunds. A refund alone has zero units and zero sales. The parts of one whole-bill refund
  share one list of dishes. Amounts without a reliable dish (over the rule or only some payment parts in the period)
  go under `unassigned` ("Sin platillo"). Omitting the flag preserves the tablet ranking and totals described above.

Today's voids (#1970, note `changes/contract/TM-1970.md`, proposed, recommended default "anulaciones-del-dia", waiter loop r90): `GET /v1/reports/voids`
takes `start` and `end` as `GET /v1/reports/sales` does (together or neither; neither is the location's business day now, by
the server's clock; at most 7 days), and `location_id` (a caller who sees more than one location names one, else `422`; one it
does not see is `404`). It answers a `VoidsReport`: every dish taken off after a station got it (the corte's voids,
`corte_voids.counted_voids`, a carried copy of a joined bill once) on the location's bills whose server-set `business_date` is
in the days, open, closed or cancelled (`tamal_pos_core.day_voids`). Each item is a `DayVoid`: the corte's `VoidItem` (dish,
units, gross in centavos, reason, made or not, `by`, `authorized_by`, `at`) plus the bill's `table_label`; oldest first, the
most recent 200 kept (`items_omitted` the rest); `count` and `amount` cover every one; `staff_names` names each person an item
names (`?` for one the tenant does not have). Needs `reports.read`: a manager's PIN session reads it ("Cancelaciones" in
"Ventas de hoy" on the tablet); a cashier, a waiter or a cook is `403` and reads nothing. Nothing here writes.

**Alerts**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/alerts` | List alerts | `alerts.read` |
| POST | `/v1/alerts/{id}/ack` | Mark an alert as seen | `alerts.read` |

**Files**

| Method | Path | What it does | Needs |
|---|---|---|---|
| POST | `/v1/files` | Upload a photo or a document | `any login` |
| GET | `/v1/files/{id}` | Get a short-lived link to a file | `any login` |

**Pay at the table** (since v0.47.0, #870, proposed; section 9)

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/guest/bill` | The table's open bill, as the guest may see it | `table token` |
| POST | `/v1/guest/checkouts` | Start paying one check | `table token` |
| GET | `/v1/guest/checkouts/{id}` | The guest's own checkout and receipt | `table token` and `Tamal-Receipt-Key` |
| POST | `/v1/locations/{id}/tables/{table_id}/pay-token` | Create or rotate a table's pay-at-table token | `catalog.write` |
| DELETE | `/v1/locations/{id}/tables/{table_id}/pay-token` | Revoke a table's pay-at-table token | `catalog.write` |
| GET | `/v1/locations/{id}/pay-tokens` | Which tables have a live pay-at-table token | `catalog.read` |
| GET | `/v1/locations/{id}/qr-pay` | Whether pay at the table is on at the location (v0.48.0, #900) | `catalog.read` |
| GET | `/v1/locations/{id}/payment-account` | The location's payment account and whether QR pay is on | `settings.manage` |
| POST | `/v1/locations/{id}/payment-account` | Connect or finish the location's payment account | `settings.manage` |
| PATCH | `/v1/locations/{id}/payment-account` | Turn pay at the table on or off | `settings.manage` |
| POST | `/v1/pos/orders/{order_id}/checks/{check_id}/pay-link` | A one-time pay link for a check, for the pre-check's QR (v0.55.0, #905) | `device token` |
| POST | `/v1/pos/qr-payments/{payment_id}/refund` | A manager's full refund of a QR payment | `device token` and a manager's PIN proof |
| GET | `/v1/pos/qr-payments/{payment_id}/refund` | The refund of a QR payment | `device token` |
| POST | `/v1/webhooks/payments/{provider}` | The payment provider's events | `provider signature` |

Not in v0, on purpose: customer invoicing (waits for the provider decision), registering
push-notification tokens, subscription billing, transfers between locations.

## 4. Money rules

The device computes every amount offline and the server computes it again. Both must get the
same centavos. The rules, implemented in `tamal_contracts.money`:

1. **Integer centavos.** No float appears in any implementation.
2. **Prices include IVA.**
3. **Line gross** = `qty x (price + sum(modifier.price_delta x modifier.qty))`, rounded
   half up, once, and never below 0 (modifiers can take off more than the price). `qty` can be
   a decimal (items sold by weight). The price with its modifiers is itself an amount:
   within ±(2^53 - 1) centavos.
4. **Line discount** comes off the gross: a percent (rounded half up), an amount (capped at
   the gross), or a courtesy (all of it). Since v0.181.0 (#1744, proposed, recommended default
   "cortesia-por-plato") a courtesy with `qty` frees only that many units when the line's
   quantity is a whole number above it: their split-evenly share of the gross,
   `qty x (gross div n)` plus one centavo for each of the first `gross mod n` units (n the
   line's quantity), integers only; otherwise (a quantity that is not a whole number, or `qty`
   as many as the line or more) all of it. A tablet never puts `qty` on a line sold by weight.
   An order discount ignores `qty`.
5. **Order discount** comes off the sum of what is left of the lines, and is then shared out to
   the lines in proportion with the largest-remainder method (ties go to the earlier line), so
   the lines still add up to the order. A discount for one check of a split is simply a line
   discount on its lines. "Earlier" is the order every merged document has: by `created_at`,
   then by `id` (section 5). A device must keep its lines in that order before it computes.
   Since TM-2111 (proposed, recommended default "tope-descuento", waiter loop r118) a percent
   with a `cap` (`Discount.cap`, centavos) takes the percent rounded half up once, then at most
   the cap: `min(base, round(base x percent / 100), cap)`. A tablet sets it when a manager's PIN
   allows a percent off the whole order: the percent of this base when the PIN was typed, the
   pesos the PIN sheet showed. So a dish rung later never takes the discount past it, a dish taken
   off lowers it under it, and a new PIN gives a new cap (vectors `percent_capped`,
   `percent_under_cap`). Since TM-2277 (ERMO, 2027-01-01, "descuento-grupo", waiter loop r155) a
   percent on the order may carry a `scope`: `food` ("Solo comida") covers the lines whose
   `OrderLine.kind` is set and is not `drink`, `drinks` ("Solo bebidas") the lines whose kind is
   `drink`; a line with no kind (an older device's) is in neither group. The base is then what is
   left of the lines of that group alone, the percent is rounded once on it (and held at the cap,
   when there is one), and it is shared out over those lines alone; every other line keeps its
   price. A group with no lines takes nothing (vectors `percent_food_only`,
   `percent_drinks_only_odd_centavos`, `percent_group_with_no_lines`, `percent_food_capped`). A
   line's `kind` is set once, copied from the menu when rung; the server holds a line whose kind
   is not the menu item's `price_changed`, as it holds a wrong price. A copy a join, a move or a
   change makes keeps the kind of the line it copies exactly, never the menu's kind of today: a
   join's copy with another kind than its line is checked against the menu as a new line.
6. **Line net** = gross - discounts. A line that does not count has net 0, no discount and
   no tax, and keeps its gross for the trail. A line counts unless it was voided (`void`) or
   another line replaced it (`superseded_by`, section 5.1 rule 10). Wherever these rules say
   "the lines", they mean the lines that count.
7. **IVA of a line** = `net - round_half_up(net / (1 + tax_rate))`. Tax is computed per line
   and summed, never recomputed on a total. A tax rate is never negative, so the tax is
   between 0 and the net.
8. **Totals**: `total` = sum of nets; `tax` = sum of line taxes; `subtotal` = `total - tax`;
   `gross` = `total + discount`, what it would cost with no discount (the sum of the gross of
   the lines that count). It holds for the order and for every check, also in an equal split.
9. **Split by item**: each check sums its own lines.
   **A dish some checks share** (`share_check_ids`, since v0.131.0, #1618, proposed): it is no
   one check's own. Divide its `net`, `tax` and `discount` (after rule 6's discounts) each
   evenly between the checks in `share_check_ids`, taken by `seq` (then id), the leftover
   centavos to the first of them, and add each part to that check. So $90.01 shared by checks
   1 and 2 is $45.01 and $45.00, and the checks still add up to the order. It holds in a split
   by item and in a split by seat (where such a dish is never among the shared dishes with no
   seat), and for a check left out of the split too; an equal split ignores it (every check
   already shares every line). The order's totals and the line's own amounts do not change.
   **Since v0.163.0 (#1695, proposed, recommended default): the dishes that exactly the same
   checks share are one pool.** Add up their `net`, `tax` and `discount` and divide each once,
   as above, so three $85.00 dishes shared by three checks are $85.00 each (not $85.02, $84.99,
   $84.99). What each dish shows on a check is its own even split, its leftover centavos handed
   to the checks in turn (by `seq`), dish by dish in id order, each dish starting at the check
   where the one before stopped; a check's dish parts then add up to its part of the pool
   (`share_parts` in `money.py`, `shareParts` in `@tamal/money`, shared vectors `shared_pool_*`).
   A pool of one dish is the rule above.
10. **Split in N equal parts**: `total`, `tax` and `discount` are each divided by N, the
    number of checks; the leftover centavos go to the first checks in `seq` order. $1,000.00
    in 3 is $333.34, $333.33, $333.33. Every check carries `equal_part` with `parts` = N, and
    the `part` values in `seq` order are exactly 1..N (what the receipt prints: "1 de 3");
    any other numbering does not pass the models.
    **Split by seat** (`split_mode` = `by_seat`, since v0.75.0, #1289, proposed): a line with a
    `seat` belongs to its `check_id`, as in a split by item; a line with no seat is shared. Add
    up the amounts of the shared lines that count (after rule 6's discounts), divide their
    `total`, `tax` and `discount` each by the number of checks that are `in_split`, the
    leftover centavos to the first of them in `seq` order, and add each part to that check's
    own lines. A check left out of the split (`in_split: false`) gets no share and keeps the
    lines that point at it. It needs at least two checks in the split; no check carries
    `equal_part`. With no shared line it equals a split by item.
11. **Tips are not sales.** `tip` is the sum of the tips of the live payments; never taxed.
12. **Paid and due**: `paid` = sum of live payment amounts (a payment's `amount` is what was
    applied to the check, without tip and without change); `due` = `total - paid`.
13. **Cash**: `tendered = amount + tip + change`.
14. **Expected cash of a shift** = opening float + cash payments (amount + tip) + cash in
    - cash out - withdrawals + corrections. Since v0.203.0 (#1810, proposed, recommended default
    "corregir-cambio") plus, for each of those cash payments, the `difference` of its counted
    `change_corrected` (its `change` less the change given: `tamal_pos_core.change_fix`, the
    corte's `change_fixed`). Since v0.137.0 (#1656, proposed) a drop to the safe
    is a withdrawal (reason `SAFE_DROP_REASON`): Caja's "Efectivo en caja ahora" is this sum,
    the same one the close saves as "Debía haber". Since v0.176.0 (#1758, proposed) a
    correction of a tip payout (pointing at a `tip_payout` of the shift, directly or through
    other corrections, or marked `tip_amount_mismatch`) is not among the corrections: a payout
    is never corrected, so its effect stays its own amount. Since v0.185.0 (#1760, proposed,
    "corrige-su-cajon") only a correction whose chain of corrections reaches a movement of this
    shift other than a `tip_payout` is among the corrections: one whose chain reaches a payout
    or a correction marked `tip_amount_mismatch` (an unmarked correction that points at a
    marked one included), reaches a movement that is not this shift's (another shift's, one
    the server does not hold yet, never sent or refused), or loops, is in no drawer. A tablet
    writes a correction in its movement's own shift and never of a payout; read from the
    shift's own movements alone, so any order of arrival ends the same (shared vectors
    `packages/pos-core/tests/vectors/uncounted_corrections.json`).
15. **A check is paid** when it has a live payment and nothing is due (`paid > 0` and
    `due <= 0`); otherwise it is open. The status is computed with the amounts, never typed.
16. **A suggested tip** = `round_half_up(total x percent / 100)`, for each percent of
    `PosSettings.tip_presets_pct`, on the `total` of the check or order being paid: with IVA,
    after discounts. `tip_suggestions` in `tamal_contracts.money`, `tipSuggestions` in
    `@tamal/money`. A suggestion is printed or shown; it becomes a tip only when a payment
    carries it.

`vectors/totals.json` has 18 cases with hand-computed results. Any implementation passes when,
for each case, recomputing the order's amounts and check statuses from its facts gives back the
document exactly.
A property test checks 1,000 random orders: the checks always add up to the order.
The client's implementation is `@tamal/money` (`packages/money`, TypeScript). It reads the same
file, and CI computes thousands of random orders with both and compares every amount.

**Limits.** Both implementations refuse exactly the same facts, and neither rounds one to fit:

| Fact | Allowed |
|---|---|
| Any amount, given or computed (a gross, a total, a tip, what is due) | Integer centavos within ±(2^53 - 1); most cannot be negative |
| A line's `price` plus its modifiers | Within ±(2^53 - 1) centavos |
| `qty` of a line | Above 0, up to `999999999999.999999` |
| `percent` of a discount | Above 0, up to `100`, 4 decimals |
| `tax_rate` | From `0` to `9.9999`, 4 decimals |
| `qty` of a modifier, `seq` of a check, `seat` of a line, `guests` of an order, `part` and `parts` of an equal split (`parts` from 2, and equal to the number of checks: money rule 10) | 1 to 9,999, an integer and nothing else |
| `reopen_count` of an order, `count` of a denomination in a shift's close | 0 to 9,999, an integer and nothing else |
| A tip percent (`tip_presets_pct`) | From `0` to `999.9999`, 4 decimals |

9,999 is the one limit of every whole number in a POS document that is not money: no
restaurant comes near it for any of them, and one limit is one rule to remember. `gross` is an
amount like the others: an order whose lines do not fit together before the discount is
`rejected`, whatever the discount leaves of them.

A fact outside its limit does not pass the models: in a pushed document that document comes
back `rejected` with code `invalid` (section 5.2), elsewhere the request answers `422`; the
device gets a `MoneyError` before it ever sends it. Facts inside their limits can still add up to an
amount beyond 2^53 - 1; that order is `rejected` (section 5.2), except the sums of an order or a check (`paid`, `tip`, `total`, `tax`, `discount`, `gross`): payments or lines that together pass the cap stop it there (v0.54.3, #972; v0.54.4, #975). Both implementations do the same, with a vector. CI checks both sides of every
limit with both implementations.

**Money lost** (`GET /v1/reports/losses`, #210; `tamal_contracts.losses`). Three parts for some
business days, and no peso in two of them. Each location is worked out alone and then added, so a
surplus in one never pays for a shortage in another.

- `shortage`: per ingredient, the differences over tolerance of the closed counts (as the variance
  route; under half a g or ml, or 0.05 of a piece, is rounding), added across counts, so what a later
  count found again comes off. Only an ingredient that is short in the end is listed. Null while no
  location has a count in those days, and `total` with it.
- `waste`: the income statement's `waste_value` of the same days, by ingredient.
- `price_rises`: each standing purchase that raised an ingredient's cost 20 % or more over the one
  just before (the ratio to four decimals, as the alerts), for the paid quantity: what was paid less
  that quantity at the old cost, both without IVA.
  - The cost just before is the last one set, by an invoice, a receipt (of that same morning too) or
    a person. A typed or imported cost is no purchase and adds nothing. An invoice dated the day a
    person typed a cost before it does not become the cost, so it raised nothing.
  - What was missing or wasted since then, at that location, is taken off the quantity
    (`counted_elsewhere_qty`), never below zero: it is in the other parts at the new cost already.
    What a later count found again is not missing.
  - Only what was lost at more than the old cost (its value over its quantity) is taken off: lost at
    the old cost, it holds nothing of the rise.
  - Each lost quantity comes off one rise, the newest first; what is left of it goes on to the rise
    before.
- `total` is the sum of the parts, and each part the sum of its lines. What has no cost adds nothing.
- `uncounted_location_ids` says which locations have no count in those days: their shortage is not
  known, so the total is not complete. This figure lives here alone:
  `Dashboard.detected_losses` is always null.

## 5. POS sync

A device syncs with three calls. Pairing comes before them (section 5.8), and who did what
travels inside the push (section 5.7).

```
pair once ──► GET /v1/pos/snapshot ──► loop:  POST /v1/pos/sync/push   (when the outbox has something)
                                              GET  /v1/pos/sync/pull   (every few seconds, and after a push)
```

**Snapshot.** Everything for one location: the restaurant (`tenant`), settings, menu,
modifier groups, areas, tables, stations, staff with the PIN verifiers made for the device
that asks (section 5.7), open orders, open shifts, what those shifts are made of
(section 5.5), and a `cursor`.

**Pull.** Everything that changed after a cursor: catalog rows as `upserts` and `deleted_ids`;
the `location` and the `settings`, whole, when they changed; orders, shifts and cash movements
as whole merged documents. It includes what the same device pushed, so the device converges on
exactly what the server has. `has_more` means call again now. `reset_required` means the
cursor cannot be trusted (too old, or not one this server gave out): push the outbox, then
take a snapshot.

**Push.** Up to 200 PIN sessions, 50 shifts, 200 orders and 200 cash movements, as whole
documents, in a body of at most 1 MiB (`MAX_PUSH_BYTES`, 1,048,576 bytes; beyond it the whole
push answers `413` and nothing is stored). The answer has one result per document (`applied`,
`merged`, `unchanged`, `rejected`). It has no cursor (section 5.5). The counts are the most
the models take; the size is what a device plans for. Two hundred orders of a long service
can pass a megabyte, so a device fills a push by size, keeps well under the limit, and sends
the rest in the next one. One document is at most 256 KiB as JSON (`MAX_DOCUMENT_BYTES`,
262,144 bytes, not counting the first 1 KiB of its `flags`, the server's marks): a bigger one comes back `rejected` with code
`invalid`, unread (a document whose excess instants written long could account for is read first and measured as below), and the rest of the push is merged. The size is also measured on the document as the server writes it, so one a device wrote shorter that is over the limit once written is answered the same way, on arrival (#1023). It is measured with every instant before 1970 or from 2200 on already held at its edge (20 characters, section 5.1 `clock_skew`): a document over the limit only because a far-off clock was written long (`2200-01-01T00:00:00.123456Z`) is accepted, never refused for its clock (#1026). The one exception is the #1023 rule above: an instant written shorter than the server writes it (`2026-01-01T00:00Z`) is longer once written, and a document over the limit by then is still answered `invalid`. The tablet has no size guard of its own today; one it adds measures the document as written with its instants at the calendar's edges, never longer than that. The server counts the bytes it reads, not only the `Content-Length` header.

### 5.1 How documents merge

The rules are code in `packages/pos-core` (`tamal_pos_core.merge_push`): pure functions that
take the stored document and the pushed one, with no database. The mock calls it today and
the real API will, so the mock already shows the same conflicts and flags.

A document a device sends means "this is what I know", never "this is all there is". Something
missing from a push is unknown to that device, not deleted.

**The promise.** Any number of devices can work on one order offline. Whatever order their
pushes arrive in, however many times each is repeated, and whether a device pushes its own
copy or one it already merged with what it pulled, the server ends with the same order. This
holds because every part of an order has a rule that does not look at who arrived first:

| Kind of fact | Which | When two versions meet |
|---|---|---|
| **Added, and never changed** | Lines, payments and events of an order. What a line is: `menu_item_id`, `name`, `qty`, `price`, `tax_rate`, `modifiers`, `note`, `seat`, `station_id`, `replaces_line_id`, who and when. A whole payment except `reversal`. A whole event. The order's `location_id`, `business_date`, `folio`, `opened_at`, `opened_by`, `device_id`. A check's `label`. | Union by id. Nothing is ever removed. |
| **Set once** | A line's `sent_at` (with its `round_id`, since v0.64.0) and `void`. A payment's `reversal`. The order's `merged_into_order_id`. `closed_at` and `cancelled_at` within one `reopen_count`. A shift's `close`. | The earliest one stands (by its own instant: `sent_at`, `void.at`, `reversal.at`, `close.at`). A device that does not have it cannot clear it. |
| **Has its own clock** | In `Order.changed_at`: `table` (`table_id` and `table_label`), `guests`, `assigned_to`, `note`, `name` (`name`, since v0.60.0, #1246: the optional name of an order with no table; clearing it is a change too, so set the clock), `channel`, `discount`, `split` (`split_mode`, which checks are `in_split`, and their `seq`), `pickup` (`pickup_at`, since v0.160.0, #1649: going back to "Ahora" is a change too, so set the clock; `pickup_due_at` is the server's and follows it, section 5.12). In `OrderLine.changed_at`: `check` (`check_id`, and since v0.131.0 `share_check_ids`, #1618: they change together), `discount` and `hold` (`held`, since v0.166.0, #1714: letting a dish go is a change too, so set the clock; equal clocks keep `true`; section 5.13). | The value with the later clock wins, fact by fact. A fact with no clock is as it was created: older than any change. Since TM-2184 (proposed): a line whose discount was ever written (it has one, or a clock) that charges the same as the line its `replaces_line_id` names (same `menu_item_id`, `qty` and gross) takes that line's `discount` and its clock when that clock is later, so a removal or a new discount on an old version reaches a carried one (section 5.7). |
| **Only moves forward** | `status` with `reopen_count`. A check's `fiscal_status`. | The step that is further on wins (below). |
| **Computed by the server** | Every amount, a check's `status`, `equal_part`, `in_split`, the `seq` of a check outside the split, a line's `superseded_by`, `flags`, the merged `updated_at` (the later one). | Worked out again after each merge. What a device sent is replaced. |

The details:

1. **One clock per fact.** With one clock for the whole order, the device that wrote last
   would put back every value it held, also the ones it never touched. So the table,
   the guests, the waiter, the note, the channel, the order's discount and the split each
   carry the instant of their own last change, and so do the check and the discount of every
   line. A device that changes the note cannot undo a change of table it never saw. Removing a
   discount is a change: it moves the clock. `updated_at` decides nothing in a merge.
   Since TM-1883 ("Nota de mesa"): the shared vector `vectors/order_note.json` holds
   what a tablet writes when it edits a table's note (`note` and `changed_at.note`) and what the
   server stores after two tablets' edits arrive in either order; the tablet and `merge_order`
   both run it.
   Since TM-2153 (proposed, recommended default, waiter loop r131): a clock a push stamped in
   the future (past the server's clock when the push arrives by more than the clock skew
   tolerance, 5 minutes) is never stored as it came. When the push's own `sent_at` is off by
   more than the tolerance too, the clock is moved back by that gap (the instant the fact
   happened, on the server's clock); otherwise, or when the moved clock is still in the
   future, it is held at the server's clock when the push arrived. A fact whose pushed value
   equals the stored one keeps the stored clock, so a fast tablet pushing its order again
   changes nothing. Then the usual later-clock rule runs: the server never stores a clock past
   its own, a tablet whose clock runs hours ahead cannot beat a right tablet's later change in
   any order of arrival, and its own changes keep their order (`tamal_pos_core.future_clocks`).
   A clock behind is left as it came (it cannot be told from an old fact). A tablet that knows
   its gap stamps on the server's clock (see the flag `business_date_adjusted`).
2. **Ties.** Two changes of one fact with the same clock: the value whose JSON sorts last
   wins. Two set-once facts at the same instant: the one whose JSON sorts first stands, with
   its instant left out (since v0.30.1, #626: the offset `at` is written in picks nothing; two
   that differ only in that offset are ordered by their whole JSON). Two
   different `merged_into_order_id` (it has no instant): the lower id. These choices mean
   nothing; they exist so that every server and every order of arrival picks the same one.
2a. **A fact cannot be older than what it acts on** (v0.22.3, proposed, #296). A void dated
   before its line's `created_at`, a reversal before its payment's `created_at`, a close
   before the shift's `opened_at`: the device's clock was reset, and "the earliest stands"
   would let it replace every real fact. "Before" allows the 5 minutes of the `clock_skew`
   flag (section 5.2), and the subject's date is the one the server stored. When the server already
   holds a void, reversal or close for that line, payment or shift, the pushed one never
   stands (a close is still recorded in `Shift.received` and holds the shift for a person to
   pick); when it holds none, it is kept, so nothing is lost. Either way the server raises
   `clock_skew` on the document, which holds the sale for a person like any flag. Exception:
   a subject dated in the future (past the server's clock by more than those 5 minutes) is
   itself a wrong clock, so the rule does not apply to its facts and the earliest stands as
   before.
2b. **A table merge's voids are no waste** (v0.28.3, proposed, #612). A merge voids the live
   lines of the order it empties and copies them onto the other order: the dish moved, nothing
   was thrown away. Inventory reads `void.was_prepared: true` as waste (the depletion job), so
   such a void would take the dish from stock twice, as waste and again through the copy. A
   merge's void is one of a line of an order with `merged_into_order_id`, dated (`void.at`)
   exactly at one of the order's `merged_out` events (the app writes both in one action,
   section 5.3 rule 17). Since v0.30.1 (#626, proposed) it counts as a move only when the same
   push brings the void (the server did not hold it) and the order it was merged into, with a
   `merged_in` event at that instant and a new copy of the line: a line the server did not hold,
   with the same `menu_item_id`, `qty`, `price`, `tax_rate` and `modifiers`, not superseded,
   sent if the line was (rule 17), created no more than 5 minutes before or after the merge's
   instant, and not voided by the same push (v0.30.5, #655). One copy moves one line: the
   copies are shared out among every order of the push merged into that one, by order id and
   then line order. A pushed order the server refuses before it writes (another location's,
   unreadable, amounts beyond the contract) shows no copies; since v0.30.5 (#655) neither does
   one it refuses only as it writes it (the database refuses it, or it grows past the document
   limit): the server undoes the push's writes and writes it again with that order refused, so
   the merge's voids are stored as sent. The server stores a moved line's void with `was_prepared: false`, whatever the
   device sent, and refuses nothing; the devices see it so on their next pull. Any other void
   keeps what was sent: a merge's void with no copy in its push (the dish is on no order: if the
   device says prepared, it was thrown away), one dated before the event (a dish thrown away and
   then the table merged is still waste), one dated after it (another tablet, offline, voided a
   line the merge never saw, so never copied), and every void of an order with no `merged_out`
   event. A tablet that breaks rule 17 (the emptied order and the other one in two pushes) gets
   no move: the void stays as sent and the copy is checked against the menu. Whether moved or
   not, a merge's void of a sent line needs `pos.void` like any void (section 5.2
   `permission_missing`; #626, proposed): a waiter's merge is held for a manager to look at.
2c. **A held void changes only with a new proof** (v0.28.4, proposed, #620). A void that
   would replace the one the server holds for a line (one dated earlier, or one at the same
   instant whose JSON sorts first, rule 2) is a new act and is asked the same proof as a first
   void (section 5.7): a PIN session of its `by` on the pushing device, and the authorization
   proof of its `authorized_by` for that line at its own `at`. A different void at the held
   void's own millisecond never counts as proven: a proof names the person, the device, the
   line and the instant in whole milliseconds, not the reason or `was_prepared`, so whatever
   proved the held void would prove it too. The held void sent back with any `at` in its
   millisecond (cut to the millisecond, say) and in any offset is no change and raises nothing.
   Since v0.30.1 (#626, proposed) a replacement that changes `was_prepared` (waste into a dish
   back in stock, or the reverse) needs a PIN typed for exactly that void: an `authorized_by`
   (it may be the same person as `by`) with its authorization proof. A PIN session alone does
   not prove it: a session covers any act of its person on the device for up to 12 hours. One
   that keeps `was_prepared` (two tablets voided the line offline) is proven by a session as
   before. And when the line was sent, its `by` or its `authorized_by` must hold
   `pos.void`, as any void of a sent line needs: a waiter's own proven void does not replace a
   manager's waste. Without all that, and whenever the server's own rules would
   change a held void with no pushed void behind it (a merge dated at its instant, rule 2b),
   the server keeps the void it holds and flags the order `identity_unverified`. It refuses
   nothing: the rest of the push is merged. A proven replacement by someone who may void the
   line stands; the void it replaced is not kept. A pushed void dated after the held one never
   stood, so it is asked nothing. Proofs
   that do not hold make this depend on the order of arrival (an unproven void that arrived
   first stays, flagged), and so do two different voids of a line in the same millisecond, even
   by different people (the first to arrive stays; the other is flagged). Proven voids at
   different milliseconds do not.
2d. **An automatic join of sent dishes needs no manager's PIN** (v0.59.0, proposed, #1271;
   recommended default, ERMO did not answer). Two tablets that open one free table make two
   bills, and the tablet that made the newer one joins it into the older (rule 17). A void of a
   sent dish and the cancel of the bill are `pos.void` acts (section 5.2 `permission_missing`),
   so a waiter's join was held. The server leaves out of that check exactly these acts, and no
   others, when all of this holds for the pushed bill and the one it is merged into (both in
   the same push, as rule 17 asks, and the other bill still open): both have a `table_id` and the same one; their `opened_at`
   (set once) differ by at most 5 minutes; neither has any payment (a reversed one too), any
   discount (the order's or a dish's) or a split (`split_mode` not `none`); the bill's
   `merged_out` event (`data.into_order_id` the other bill) and the other's `merged_in` event
   (`data.from_order_id` this bill) of one instant both carry `data.automatic: true` (the
   tablet writes it when its own rule joined the bills with no one's choice and no manager's
   proof, also when the waiter's tap on "Unir" runs that rule); the void is of a dish voided at
   that instant of which the other bill holds a copy this push brings: a line the server did not
   hold, created exactly at that instant, live, with the same item, quantity, price, tax rate
   and options and the dish's `sent_at` (one copy covers one dish, across every bill of the push
   merged into that one); and the cancel is the `cancelled` event with `data.reason: "merged"`
   and `data.into_order_id` the other bill, with no sent dish left live on the bill. A bill's
   cancel after a reopening is still held by the cancel-cycle rule (v0.57.0, #1090). The
   join's own acts the server already holds are not asked again: a sent dish's void by nobody's
   authorization at the bill's automatic `merged_out` instant, and the `merged` cancel, in a
   document held with no `permission_missing` (the cancel only while no sent dish is live on
   the bill and no payment is new), so a push repeated after a lost answer, or one that follows
   a payment on the other bill, does not hold what was clean. No other void or cancel is
   covered by this. Every other case keeps the rule above: a join
   someone chose, bills opened more than 5 minutes apart, a payment, discount or split on
   either, another table, a dish with no new copy. The join is audit-logged as automatic by its
   events. No field changes: `data` is free-form; no migration.
   **A chain of folds** (v0.77.0, #1393, proposed, recommended default). Three tablets that open
   one table in the same moment can fold a bill into one that another tablet is folding away (B
   into A, C into B); the tablet that made C's dishes then moves them on from B to A (the app's
   rescue, #1268). The join rule above also accepts the first hop (C into B) although B is
   already cancelled and merged into another bill of the push, when the copy of the dish on B was
   itself moved on by an exempt void of B's own (the second hop, judged by this rule, at most 8
   bills deep): one dish, two voids, one copy that stands live on the bill that stays. Every bill of the
   chain was opened within 5 minutes of the bill that stays, not only of its neighbour. The
   pushes of a chain may reach the server one by one: a bill held `permission_missing` for
   its join is judged again by each later push, and its copies the server already held count
   again (a held bill's voids were never accepted, so its copies are not used up). A live copy
   on a cancelled bill covers nothing. A menu price changed since the sale is not covered: the
   copies are new lines the server checks against the menu, so a manager reviews them as
   `price_changed` (the rule of section 5.2), never a lost sale.
2e. **"Deshacer cobro" needs no manager's PIN** (v0.65.0, proposed, #1287; recommended
   default, ERMO did not answer). After a whole cash payment closes a bill, the person who took
   it may take it back for about 10 seconds. The undo is two new facts, never a delete: the
   payment's `reversal` with `reason_code: "undo_charge"` (no `authorized_by`, no proof) and a
   `reopened` event of the same instant with `reason_code: "undo_charge"`, no `authorized_by`,
   `data.cycle` (rule 3) and `data.payment_id`. They merge like any reversal and reopening
   (set once; the higher `reopen_count` wins), so the undo is the same offline, after the
   payment synced, and when a second tablet still pushes the closed copy. A reversal is a
   `pos.void` act and a reopening a `pos.reopen` act (`permission_missing`, section 5.2); the
   server leaves out of that check exactly these two acts, and no others, when: the payment is
   `cash` and `reversal.by` is its `created_by`; the reversal has no `authorized_by` and is
   dated 0 to 30 seconds after the payment's `created_at` (the tablet offers the button for
   10); and either (a) the bill did not close with this payment (no `closed` event or
   `closed_at` from 5 seconds before it up to the reversal with no `reopened` event between
   that close and the reversal, the undo of the payment that closed the bill included: a part
   payment, a split part with others still owing, an undo after an earlier cycle's close or
   after a reopening lifted this payment's close; the dates are the tablet's word, like every
   fact): the reversal alone is the undo, the bill being open
   already, and a `reopened` event naming it is not exempt; or (b) it closed the bill: no
   other payment was taken from this payment's moment up to the reversal (it is the one that
   closed the bill), and the event is by the same person at the same instant and names the
   payment in `data.payment_id`, each of the two acts exempt only with the other. From
   v0.67.0 (TM-1319, proposed, recommended default; ERMO did not answer) (a) covers every
   payment, not only the one that closed the bill. Anything else (a card payment, someone
   else's payment, later, an earlier payment of a closed bill, no event for a closing one)
   keeps the manager rule and is stored and flagged, never refused. From v0.68.0 (#1334,
   proposed, recommended default; ERMO did not answer) the dates are not enough: the
   server's own clock decides. The exemption holds only if the server received the reversal
   at most 60 seconds (`RECEIPT_BOUND`) after it first stored the payment (the database
   records both instants itself, `pos_payment.created_at` and `reversal_received_at`, set
   once, never from a device). A later one is stored, never refused, the payment never
   rewritten, and flagged `permission_missing`, as an act without its permission is, from
   the stored receipts on every push after. A payment and its undo that arrive in one push
   (offline) are 0 apart: the dates, at most 30 seconds apart, are all there is, as before
   (the undo then equals never having charged). A tablet that was offline between the charge
   and the undo, or whose push waits more than a minute, needs the manager. The undone payment
   leaves every total (`paid`, the corte, "Mi turno") like any reversed payment, and the two
   facts are the audit trail. No field changes; no migration. From v0.124.0 (#1610, proposed,
   recommended default; ERMO did not answer) a `card` payment is undone the same way, for a
   terminal that failed after the cashier recorded the payment: every condition above holds
   with `card` in place of `cash`, and its windows are wider, the tablet offering the button
   for 60 seconds on the Cobrado sheet only, the reversal dated at most 90 seconds after the
   payment, and the server receiving it at most 120 seconds after it first stored the
   payment. `transfer`, `other` and `qr` keep the manager rule. Each method's windows are in
   the shared vectors `vectors/undo_charge.json`, which the server and the tablet test
   themselves against.

2f. **A join carries a take-off to the other copy of the dish** (v0.82.0, proposed, #1444;
   recommended default, ERMO did not answer). Two tablets that fold one bill into two bills of
   a table leave a copy of its dish on each, with one id per bill (client rule 17). When a
   person takes the copy off one bill (whole, or part of it: the voided line of a partial void)
   and that bill then joins the other, the join writes the take-off on the other copy too: a
   void at the join's instant, `by` the person joining, no `authorized_by`, the take-off's
   `reason_code`, not prepared; on a copy the order that stays does not hold yet, the copy
   goes over voided with no `sent_at`. On a sent copy that void is a `pos.void` act; the server
   leaves it out of that check, and no other, when the order's `merged_in` event from the bill
   S is at that instant and by that person; S as the push leaves it is merged into the order
   with a `merged_out` event at that instant, and the server held S open and unmerged or never
   held it (the join brings both bills); S is on the order's table as the server held both;
   the server did not hold the copy voided (the void is new with the join); S holds a line
   voided before that instant (or up to the clock tolerance after it, unless it is the join's
   own void of a line it moves), with a void the server already held or the push proves, that
   would be allowed on the copy (its `by` or `authorized_by` holds `pos.void`); the copy is
   that line's dish (item, quantity, price, tax rate, options) with the id a join gives that
   line's version on the order (`stableId("line", version, order)`), the line itself a fold
   copy (S's `copy_of` names its version and its own id is that version's on S: a dish rung on
   S backs nothing), sent at the same instant as that line (by the devices' stamps: a dish sent
   apart was cooked apart); and the server held that
   copy on the order before the push, with the same dish and `sent_at`, named as that
   version's copy in the `copy_of` of a `merged_in` event it held there, from a bill it holds
   merged into the order or into S, holding a line of that version (to tie it, the push reads
   only for a void it brings that a join may have carried, only the bills those events name
   for that copy, of the device's location, and at most 50: past that none). Ids and
   `copy_of` are the device's, so they prove nothing until the server holds the fold.
   Otherwise the order is held `permission_missing`.
   Held unchanged by an order not flagged `permission_missing`, it stays accepted on later
   pushes, unless one leaves the copy on a check with a payment stamped at or before the void and
   not reversed by then: it brings such a payment, moves the copy onto a check that has one
   (v0.105.0, #1539), or splits the order so the copy is shared by a check that has one
   (v0.112.0, #1539 item 9); an order held for it stays held whatever arrives later. Since v0.107.0 (#1539 item 8) the
   corte counts the carried void once with the take-off when it ties the two from the orders it
   reads, and counts both otherwise (5.2).
   **A copy sent after its carry reached the server** (v0.114.0, #1539 item 1, proposed,
   recommended default): when the join reached the server before the fold that made the copy,
   it stored the copy voided and unsent (no PIN). When a later push, without S, brings that
   copy sent under that very void, the server leaves the void out of the `pos.void` check, and
   no other, when: it held the void unchanged on the unsent copy, by no `authorized_by`, and did
   not hold the order `permission_missing`; it held a `merged_in` event on the order at the
   void's instant and by its person from S, and S merged into the order with a `merged_out`
   into it at that instant, on the order's table; S as it held it (not `identity_unverified`)
   holds a fold copy taken off before that instant (or up to the clock tolerance after it),
   allowed on the copy, the same dish, sent at the copy's instant, whose version's id on the
   order is the copy's; and the order as the push leaves it has a `merged_in` event naming the
   copy as that version's copy, from a bill the server held before the push (in the push, or
   named by the held order's events), merged into the order or into S, holding a line of that
   version with the same dish. To tie it the push also reads S (the bills of the held order's
   `merged_in` events at such a void; at most 50 with the others). Otherwise the order is held
   `permission_missing`. The residual is the one above, no wider.
   **A join that carries a carried void** (v0.118.0, #1539 item 3, proposed, recommended
   default): two devices that still saw a dish live fold S into two orders A and B of the
   table; the device that rang it carries the take-off on to the copy on A, the order the
   server holds S merged into ("A take-off that raced a fold" below), and B's copy stays charged
   until A joins B. The join carries A's carried void, by no `authorized_by`, onto B's copy. The
   server leaves it out of the `pos.void` check when everything above holds except that the void
   on A's line would itself be allowed, and instead: A's line is a fold copy the server held on A
   (as for B's copy: the same dish and `sent_at`, named as that version's copy by a `merged_in`
   event A held from a bill merged into A or B); its void has no `authorized_by`, is no fold's
   `merged` move, and is one A's own rules take as the push leaves A (a carry the server held
   and accepted, or one this push brings that "A take-off that raced a fold" or a join's carry
   takes; a carry of a carry is not read for A itself), so a carry and its join in one push end
   as when they arrive apart; and a bill C behind B's copy (the bill of a `merged_in` event B
   held naming the copy as that version's, merged into A or B), as the server held it before
   the push (not `identity_unverified`), holds a line of that version with the same dish, sent
   at the copy's instant, taken off by a person (no `merged` reason) before A's carry (or up to
   the clock tolerance after it), with a void that would be allowed on the copy. Otherwise B is
   held `permission_missing`; so is B when C's take-off reaches the server in the same push as
   the carry and the join (pushed apart, B goes off). Residual, one copy wider than above: once
   A holds an accepted carry, any device, modified, can write a fold copy of that dish on B (the
   server cannot tell it from a real fold, as above) and join A into B; and the device that rang
   a dish taken off with a manager's PIN can fold C into A and into B after the take-off with
   copies it sends to the kitchen again, carry onto A and join A into B. Either way two cooked
   dishes per take-off leave with no PIN; the corte counts the second as a void of its own, since
   it ties a carry only to the take-off on the joined order (#1565), so it shows there. The
   server's own receive times (#1539 items 4 and 7) would order the folds against the take-off.
   Known limits: a take-off of a dish not sent on S at
   the instant its copy was sent on the order that stays (unsent there, or sent apart) is held
   `permission_missing` for a manager (never refused, the dish is off on every bill; #1539; kept
   as is since v0.118.0, item 2: a dish sent apart was cooked apart, so a manager looks).
   Left open: the fold the server holds behind a copy may have
   reached it after the take-off, and a device can write a line with the copy's id and a
   `merged_in` naming it, so once a dish that came by a fold is taken off, a modified device
   can take a new line of that dish off on another bill of the table with no PIN; from v0.105.0
   to v0.106.0 that void counted in the corte; since v0.107.0 (#1539 item 8) it counts once with
   the take-off when the corte ties them (5.2), so one such dish per take-off goes unseen, the
   take-off itself counted, by whoever made it (the server's receive times would not close it: a manager
   signed in on a modified device orders the pushes as it likes). No field changes; no
   migration.

   **A take-off that raced a fold** (v0.101.0, proposed, #1447; recommended default, ERMO did
   not answer). A person takes a dish off bill S while another device, which still saw it
   live, folds S into the order: the earlier void stands on S (rule 2b) and the fold's copy
   stays live on the order. The device that rang the dish (its `device_id`), once it holds S
   folded straight into the open order, carries the take-off on (client rule 17): the copy's
   void `by` the person on that device, no `authorized_by`, the take-off's `reason_code`, not
   prepared, at one instant with a `merged_out` event on S into the order and a `merged_in`
   event on the order from S (`data`: `from_order_id`, `line_count` 0, `automatic` true,
   `carried_take_offs`, the number of copies; none when the stranded-dish rescue moves dishes
   at that instant: the void is at its events); nothing on a check that took a payment. On a
   sent copy the server leaves that void out of the `pos.void` check, and no other, when: the
   push comes from the device that rang S's line (its `device_id`); the order has a
   `merged_in` event from S at the void's instant and by its person, and S as the push leaves
   it a `merged_out` event into the order at that instant; the server held S merged into the
   order, on the order's table, before the push; the server did not hold the copy voided;
   the server held the fold that made the copy (a `merged_in` event on the order from S at an
   instant S has a `merged_out` into it, whose `copy_of` names the copy as a version's copy,
   the copy's id that version's on the order, the copy held there with the same dish and
   `sent_at`); and S holds a line of that version (its own id, or S's `copy_of` names it),
   the same dish, sent at the copy's instant, voided by a person (no fold's `merged` void)
   before that fold and before the carried void (or up to the clock tolerance after either;
   a take-off stamped after the fold never gets here, since the fold's own `merged` void is
   then the earlier one and stands), with a void the server held or the push proves that would
   be allowed on the copy.
   Otherwise the order is held `permission_missing`. Since v0.105.0 (#1539, proposed), none of
   the carried voids of this rule (a join's included) is left out of the check on a copy whose
   check, as the server held it or as the push leaves it, took a payment stamped at or before
   the void and not reversed by then (the order is held `permission_missing`: the dish would
   leave a paid check). Since v0.112.0 (#1539 item 9, proposed, recommended default) a dish
   every check of the split shares (any dish of an equal split, a dish with no seat in a split
   by seat, by the split as the server held it or as the push leaves it) is on every check, so a
   payment on any check of the order counts (since v0.131.0, #1618, a dish some checks share,
   by its `share_check_ids` as held or as pushed, is on each of those checks, so a payment on
   any of them counts); the device carries no raced take-off onto such a
   copy, while a join's carry is still written there and held by the server. Known limits
   (#1539): the split is read as the server held it before the carrying push or as that push
   leaves it, never as it stood at the void, so a split that stops sharing the copy (an equal
   split made a split by dish, the copy on an unpaid check), stamped before the carry, holds
   nothing when it reaches the server first and holds the order when it arrives with or after
   the carry; and a carry the server accepted is read again on every later push, so a split
   that later makes the copy shared holds the order, even one stamped after the take-off;
   since v0.107.0 (#1539 item 8) the corte counts a carried void once with
   the take-off it ties it to, and both otherwise (5.2). Not carried (#1539): a take-off the fold came before (the fold's own void stands, so
   the dish stays on the order), a fold into an order that was folded on in turn, a copy a
   second device's fold of S left on another order of the table (since v0.118.0 it goes off
   with no PIN when that order and this one are joined: "A join that carries a carried void"
   above), a copy on a
   check that took a payment, an order that stays already closed, a device that never comes
   back; a second fold of S by a device that had not seen the first carries the take-off only
   from the device that rang the dish (since v0.114.0, #1539 item 6b, its events have ids of
   their own, client rule 17; a device before 0.114.0 writes the first fold's ids, so its void
   is held). Once a dish rung on S is taken off
   with a manager's PIN, the device that rang it, modified, can fold S after the take-off with a
   copy it sends to the kitchen again and carry the void on to it with no PIN; from v0.105.0 to
   v0.106.0 that void counted in the corte; since v0.107.0 (#1539 item 8) the corte counts it
   once with the take-off it carries (5.2), so that second cooked dish goes unseen, one per
   take-off, the take-off itself counted, by whoever made it. No field changes; no migration.

   **The server's receive times order a take-off** (v0.126.0, #1539 items 4 and 7, proposed,
   recommended default). The server keeps, by its own clock and never a device's, when it stored
   the void each line holds (`pos_order_line.void_received_at`; a void that replaces it, rule 2c,
   is a new receipt) and when it first stored each order event (its row's `created_at`). In the two carries above (a join's, and a take-off that raced a fold), a
   person's take-off (no fold's `merged` reason) on S counts as before the carried void also
   when the server held it unchanged before the push that brings the carry, whatever the
   stamps say (a slow clock carrying, or a fast one taking off); and, for a take-off that raced
   a fold, as before that fold also when the server stored it strictly before it stored the
   fold's `merged_in` event. Such a take-off stands on S even when stamped after the fold: a
   push whose fold's own `merged` void (no `authorized_by`, not prepared) would replace a
   person's void the server holds without a proof of its own has it put back (rule 2c) and,
   since this version, raises no `identity_unverified` for it (the honest race of a device that
   still saw the dish live). The device that rang the dish carries any person's take-off that
   stands on S onto the copy, without comparing stamps. A void stored before this version has
   no receipt until its line is next written (that write's time, a late bound) and is judged by
   its stamps until then: during the change-over a carry of such a take-off stamped more than the
   tolerance after the fold is held `permission_missing` (the copy off, a manager looks) where an
   older device left the copy charged. Still not carried: a take-off that reaches the server
   after the fold and is stamped after it (the fold's move is the earlier void and stands, so
   the dish stays on the order for a manager), and one a fold proven by a person who may void
   the line replaced (rule 2c). The corte (5.2) reads the orders only, as a device's must equal
   it: a carry of a take-off stamped more than the clock tolerance after the fold or the carry
   is not tied to it, and both count (more voids, never fewer). No field changes; migration
   `20261226090000_pos_line_void_received.sql`.

2g. **A joined table stays taken** (v0.223.0, proposed, recommended default, #1830, waiter loop
   r52). A join of two tables leaves the joined bill cancelled and its table with no open order,
   but the table is still occupied while the bill that took it in is open: the tablets show it
   "Unida a Mesa 5" and open that bill from it. The join's `merged_in` event names the tables the
   joined bill held in `data.from_table_ids` (its own table first, then those it had taken in;
   canonical ids; an older join has none, and a tablet reads the joined bill's table when it still
   holds it). When a push brings an order that is open, on such a table (as the server holds the
   joins: `PushContext.joined_tables`, from `app.pos_push_context` rows of kind `joined_table`:
   the table, the holding bill and the joined bill's `cancelled_at`, the earliest when two
   bills took one table; the holding bill is the open one a chain of joins ends at, at most 20
   joins), not the holding bill, not itself joined away, and opened after the join (or up to the
   clock tolerance before it: two tablets' clocks are compared), the server stores it as sent
   and flags it `sync_conflict` (`tamal_pos_core.joined_table`), never refusing it: a tablet that
   had not heard of the join seated a party on a table somebody holds, and a manager merges or
   moves the order (the tile says "Mesa unida a Mesa 5 · revisar"). It is worked out again each
   time that order is pushed, so it goes at its next push after it is joined, moved, closed or
   cancelled, or after the holding bill closes. An order opened well before the join (two
   tablets at once) is not flagged. No field changes; migration
   `20261229050000_pos_push_context_joined_tables.sql`; minimum app unchanged.
2h. **The sender's quick void needs no manager's PIN** (TM-2049, proposed, recommended default
   "anulacion-rapida", waiter loop r108; revises `08-pos-design.md` §5.6 Anular). The waiter who
   sent a dish may take it back for 90 seconds after Enviar (`vectors/quick_void.json`
   `ui_ms`), with no PIN and no "¿Ya se preparó?": a `LineVoid` with `quick: true`, no
   `authorized_by` or proof, and `was_prepared: false`. Voiding a sent line needs `pos.void`;
   the server leaves that check out for that line only when all of these hold
   (`tamal_pos_core.quick_void`), and otherwise stores the void, never refuses it, and flags the
   order `permission_missing` for a manager:
   - the void's `by` made the line (`created_by`), and no `sent` event names the line with
     another `by`; the line is not what a partial void left of another line (once per line);
   - the void is dated from the line's `sent_at` up to 120 seconds after it (`dates_ms`, the
     tablet's word);
   - the server's clock: it stored the line as sent in an earlier push
     (`pos_order_line.sent_received_at`, stamped once by the database, never by a device) and
     received the void at most 120 seconds after that (`receipt_ms`; `void_received_at` for a
     void it holds, else its clock at this push). A send and its void that arrive in one push
     (offline) are not exempt: a manager looks;
   - not started: no `kitchen_ready`, `served`, `line_remade` or `allergy_checked` event names
     the line that the server received no later than the void or that is dated no later than it
     (counted or not). A "Listo" received and dated after the void does not take it back.
   The verdict is worked out again on every push from the stored receipts, so arrival order and
   who pushes later do not change it; a missing receipt never exempts. A void a join carries to
   a copy (rule 2f) is judged by that rule, not this one. Before a quick void the tablet
   pushes the send; if that push does not get through (offline), it falls back to the PIN flow. The corte lists it with
   `VoidItem.quick` ("sin PIN · anulación rápida", 5.5), never on a bill held
   `permission_missing`. "Cambiar por otro" on the line is this
   void plus a new unsent line of the replacement, two ordinary facts. Additive
   (`LineVoid.quick`, `VoidItem.quick`); migration adds `pos_order_line.sent_received_at` and
   `void_quick`; an older app never marks a void quick and keeps the PIN path.

3. **Status.** Within a `reopen_count` it only moves forward: open, then closed or cancelled;
   closed beats cancelled, because one device was paid and the sale happened. A reopening
   adds a `reopened` event and raises `reopen_count`; the higher `reopen_count` wins and
   brings its own `closed_at` and `cancelled_at`. At the same step, the earliest `closed_at`
   (or `cancelled_at`) stands. A check's `fiscal_status` moves forward the same way: none,
   requested, in_global, stamped. **A table released** (#1922, proposed, recommended
   default (waiter loop r74) "liberar-mesa"): when the last unsent dish of a table's bill
   nothing came of is taken off (no line ever sent, no `sent` event, no payment at all), the
   tablet frees the table with the bill's ordinary `cancelled` event (no permission, 5.2),
   marked `data.released: true` (with `data.cycle`, no `authorized_by`, `reason_code`
   `opened_by_mistake`). Nothing changes in this rule: the release stands. A line another
   device added or sent meanwhile is kept by id like any line, and the order is stored and
   flagged `sync_conflict` (5.2), never refused, whichever arrives first (shared vectors
   `packages/api-contracts/vectors/table_release.json`, `tamal_pos_core.release`).
4. **The split and the checks.** The checks of an order are one fact, the split. The split
   that was written last gives `split_mode`, the checks that are `in_split` and their `seq`.
   Nothing is ever moved to make a split fit: a line keeps the check its own clock says, and
   a payment keeps the check it was taken for. So a check that the last split does not
   include **stays in the order while a line (its `check_id`, or since v0.131.0 one of its
   `share_check_ids`), a payment or an invoice (`fiscal_status` not `none`) points at it**, with `in_split: false` and the next free `seq`. When nothing
   points at it any more it leaves the document. In an equal split every check of the
   document shares the total, and `equal_part` is its position by `seq` over the number of
   checks. A check `in_split: false` raises `sync_conflict`: a person moves the line or
   settles the payment.
5. **Order inside a document.** Lines and payments are listed by `created_at`, then `id`;
   events by `at`, then `id`; checks by `seq`. This is the line order the money rules use for
   ties. An id that appears twice in one document counts once (the first).
6. **Shifts.** The opening (`device_id`, `opened_at`, `opened_by`, `opening_float`) is fixed
   at creation: the first one is kept. Of two closes the earliest is kept; `status` follows
   `close`. Since v0.8 no device can make another device's value disappear: `received`
   (`ShiftReceived`, set by the server, ignored on push) lists the openings and closes the
   server received for the shift, each with the device whose push brought it (`device_id`; null
   for one received before v0.8) and the server's clock (`received_at`); the amount is the
   opening's `opening_float` or the close's `counted_cash`, in centavos. From each device it
   keeps its first opening and its latest, and its first close and its latest
   (`SHIFT_RECEIVED_PER_DEVICE`, latest by the server's clock): a newer value replaces only
   that device's latest, never its first nor another device's. The number of devices is
   bounded by the devices paired at the location. A replaced value held the shift when it
   arrived; sent again, it is new again.
   - A pushed opening or close that equals one already received is not new: a push that
     still holds the shift open, or repeats what it had, raises nothing and is `unchanged`,
     also after a person cleared the shift. Equal means the same facts: instants as instants,
     `counted` in any order; `business_date` is not compared (the server may adjust it).
   - A new one that differs from the kept one raises `sync_conflict` on the shift (section
     5.2), whichever is kept, except a qualifying recount.
   - **A recount**: after the close, the person who closed the shift (`close.by`, with
     `pos.shift`) or a person who may reopen (`pos.reopen`: a manager, owner or admin) counts
     the drawer again. The device pushes the shift with a new close: an `at` later than the
     kept close and than every close that device sent before, that person in `by`, the new
     count, and `recount_reason` (why; required). It stands, with no flag, only if that
     person typed their PIN on the pushing device (section 5.7), the shift is neither held
     nor resolved with a count, and no recount stands yet or the standing one is that same
     person's (since v0.8.1); another cashier's recount does not stand. A recount by another
     person than the one who made the standing recount (the closer after a manager, or a
     manager after the closer) changes money someone already saw, so it never replaces it:
     it holds the shift. Otherwise it is another close: it holds
     the shift, and a person picks in the clearance (an unproven one also raises
     `identity_unverified`). The kept close never changes: the recount is in `received`, and
     the push's audit row shows it.
   - **The closer's recount needs another manager's PIN** (since v0.155.0, #175, proposed,
     recommended default "recontar-pin", keeps design 08 section 6.2's blind count): the person
     who closed the shift saw "Debía haber" and the difference, so their recount also stands
     only when `close.authorized_by` names someone else who holds `pos.reopen` and
     `close.authorization_proof` is that person's PIN proof of this very recount, typed on the
     pushing device (message `tamal/pin-authorization/v2` with subject `shift_recount`: the
     shift, the recount's `at`, its `by`, `counted_cash` and `recount_reason`; section 5.7). A
     manager who closed their own shift follows the same rule; a manager counting another
     person's shift needs none. Without it the recount is stored, never refused, holds the shift
     (`sync_conflict`) and flags it `permission_missing`; a proof made for anything else (a cash
     movement, another reason, count, person, instant or shift) flags it `identity_unverified`.
     A recount the server takes as the first close (sent before the close it follows: only a
     modified tablet) is the kept close and is flagged the same way, with no hold; and a shift
     that holds two different counts with no reason by the kept close's person is flagged
     `permission_missing` besides its hold.
     `tamal_pos_core.recount_pin`, the tablet's `recountPin.ts`, vectors `recount_pin.json`; the
     corte prints the first count beside each recount, with who allowed it and when.
   - **The only manager allows her own** (TM-2264, proposed, recommended default
     "recuento-marcado"): a closer who holds `pos.reopen` may name herself in
     `close.authorized_by` (with her own PIN proof of the recount, as above) when the server's own
     staff records, as the push arrives, show no other active person of the location with a PIN
     on record (whether or not the server can open that person's key) who holds `pos.reopen`
     (vectors: `self_approved`). It then stands like an approved one, and
     the corte prints "Recontado sin segundo gerente · <name>". Self-allowed otherwise (another
     such person exists, the closer may not reopen, or the server cannot tell who has a PIN), the
     pushed shift is `rejected` with code `needs_second_manager` before anything of it is stored:
     a manager's act that has not happened yet, not a sale (5.2). A close the server already holds
     was judged when it arrived and is never refused or flagged later.
   - **Known limits of a recount** (#1030, proposed; not fixed, written so nobody counts on
     more): (1) cash a tablet only receives after a recount, stamped before it (a payment
     another device pushed late), is not added by that tablet to its expected cash; the
     server's own sum has it, so the two can differ; the server's sum is the one that stands.
     (2) A late payment that one recount counted and that is reversed later
     stays in the next recount's expected cash: a recount sums what the server held at its
     time and is not recomputed backwards.
   - **The standing recount** (since v0.8.1, `recount`, a `ShiftReceived` set by the server
     and ignored on push): the last recount that stood, in the order the server applied
     them (the pushes of a location wait for its sync lock), not the order of the requests'
     clocks. It is kept apart from `received`, so the next value from the same tablet (a
     tablet several people share) never pushes it out; storage grows by one value per
     shift at most. A later recount by the same person replaces it. A device that sends it
     again sends nothing new. While the shift is held, a person can pick its count in the
     clearance as one a device sent.
   - **What stands** (the shift report, the held list): a person's `resolution` (section
     5.9); else, while the shift is held, the kept opening and close; else the kept opening
     and the standing recount (`recount`), or the close. The cashier's count (`close`, with the expected cash
     the device computed) is stored as sent; the server's own expected cash is in the shift
     report.
   - **The float a close was summed from** (since v0.43, #718, proposed): a close carries
     `opening_float`, the float that stood on the device when it closed (a clearance it had
     pulled, else the shift's opening float), the one its `expected_cash` was summed from. It is
     part of the close, so set once with it (the earliest close stands with its own). The cash a
     closed shift was counted against, on a tablet that no longer holds its orders, is the
     standing close's `expected_cash` plus the float that stands minus this one: a clearance made
     while the shift was open is already in the sum when the device had pulled it, and is not
     when the device closed offline before pulling it. A close from before v0.43 has none: a
     float cleared while open (`resolution.counted_cash` null) is then taken as already in the
     sum, and one cleared with a count as not. The server's report sums from the documents and
     the float that stands, so it never needs it.
   - **A float the shift never had** (since v0.43.2, #841, proposed): a close whose
     `opening_float` is none of the floats the server knows for the shift (the kept opening's,
     any opening in `received`, the clearance's) is stored as sent and raises `totals_mismatch`,
     once, when the server first sees that close; it never refuses. Only the latest clearance is
     kept, so a float of an older clearance can raise it too: a person looks and clears it.
     A close echoed without `opening_float` (a client from before v0.43, or one that drops keys
     it does not know) is the same close as the stored one, not a conflict; a different float is
     another close; a close stored with no float keeps none when a later echo carries one (and
     that float is not checked). Two closes at one instant: the one that sorts first as text,
     the float included, stands, whichever arrives first. A corte of a shift held for
     `sync_conflict`, or flagged `totals_mismatch`, prints "EN REVISIÓN: CORTE NO DEFINITIVO"
     (the tablet's ticket).
7. **Cash movements** are append-only: the first version of an id is the one, with the flags
   it got when it arrived. A mistake is a new `correction` that points at it.
8. **Things that are not here yet.** A payment or a cash movement may point at a shift the
   server has not received. It is stored anyway.
9. **A push is processed** PIN sessions first, then shifts, then orders, then cash
   movements, and the results come in that order. The same id twice in one push merges in
   turn. A PIN session is append-only, like a cash movement: the first version of an id is
   the one.
10. **A line that replaces another.** A line never changes (rule 2 of section 5.3), so a
    waiter who changes the quantity of a line nobody sent yet makes a new line. If the app
    voided the old one, two devices that changed the same line would each add their own: the
    table would end with two lines where everyone meant one. So the new line names the
    one it replaces (`replaces_line_id`, fixed like the rest of what a line is) and the old
    line is **not** voided. Lines joined by `replaces_line_id` are one **family**: the same
    dish on the same order, as it was changed. In a family:

    - a voided line never counts;
    - a line a station received (`sent_at`) counts: the kitchen made it, so it is charged;
    - when no line of the family was sent, the one created last counts (by `created_at`,
      then `id`) of the lines that no other live line of the family names in
      `replaces_line_id` (since v0.81.0, #1440, proposed: a line beats the one it replaces
      whatever their clocks, so the count never depends on which device's copy of a line
      the server got first); since v0.82.0 (#1445, proposed) a join's copy is compared by
      when its version was born, the `at` its `merged_in` event's `data.copy_of` names for
      it (none: its `created_at`), so of two unsent changes two devices folded apart, the
      one made last counts, not the one folded last; an `at` counts only with its offset, no
      later than its own event plus the clock tolerance (to the microsecond), since v0.122.0
      (#1565, proposed) only in one strict RFC 3339 form (`2026-12-25T09:00:00.123456-06:00`:
      upper-case `T` and `Z`, whole seconds, at most six digits of fraction, `Z` or `+hh:mm`,
      a real date and time, from 1970 to the calendar's last instant), for a copy whose id is its
      version's on the order, and in an entry whose `copy`, `dish` and `line` are UUIDs in
      their canonical form (8-4-4-4-12 hex digits, any case);
    - every other line is **superseded**: `superseded_by` names the line that counts in its
      place (the last one, when several do), and the line counts for nothing in the money
      rules.

    `superseded_by` is worked out again on every merge from what the lines are, like an
    amount. It is never written by a device and never sticks, so the answer cannot depend on
    who arrived first. Two devices that changed the same unsent line end with one line: the
    later change. When the order is sent, that line goes to the kitchen and the others stay
    superseded for good. A superseded line is no void: nothing was taken back, no permission
    is needed, and it is not counted as one. If two lines of one family were both sent (two
    devices each changed the line and sent it before they heard of each other), both count,
    because both were made, and the order gets `sync_conflict`: a person voids one. If one
    device sent the line while another replaced it, the line that was sent counts and the
    replacement is superseded: the kitchen has the first version, and after the next pull
    the waiter sees that and adds what is missing. Since v0.81.0 (#1440, proposed): lines
    that name a line the order does not have are one family keyed by that id (before, each
    was an ordinary line). A join's copies of the changed versions of one dish name the
    dish's first copy on the order, which no join may have brought (client rule 17), so
    they count once.

**What "never changed" means for a broken client.** The contract forbids sending a second,
different version of a line, a payment, an event, an order header or a check label. If a
client does it anyway, the server keeps the version it stored first (the tables are
append-only for these) and, when the money differs, raises `totals_mismatch`. This is the one
place where the order of arrival decides, and only a bug reaches it.

### 5.2 Results, rejections and flags

**Results.** `applied`: the id was new. `merged`: the stored document changed. `unchanged`:
it did not (a repeat, or an old copy). A result's `flags` are the flags of the stored document
after the merge, so a repeat gets the same answer. The `flags` a device sends are ignored.

A `rejected` result says why twice: `code` for the app, `message` for a developer.

| `code` | Why | What the app does |
|---|---|---|
| `wrong_location` | The document, the push itself, or the shift a cash movement points at belongs to another location; or the id is already another location's document. | Nothing to retry. The device is paired to another place than its data says: report it. |
| `wrong_device` | The push names another device than the one whose token sent it, or a PIN session says it is another device's. | Nothing to retry: a bug, or a copied database. Report it. |
| `out_of_range` | An amount, or a number the merge would give a check, is beyond what the contract can carry (section 4). | Nothing to retry: show the document to a person. |
| `needs_second_manager` | TM-2264: the shift's new close is the closer's recount allowed by herself, and the server's staff records show another active person of the location with a PIN who may reopen, or the closer may not reopen (section 5.1 rule 6). Nothing of the shift is stored; the first count stands. | Keep the first count and say so: another manager must allow the recount. |
| `invalid` | The document does not pass the contract's models (a closed order without `closed_at`, blank text, two checks with one `seq`, an unknown field, a fact outside its limit). `message` lists the failing fields and the rule each broke; it may name ids and field names the device sent, never free-text values such as names or notes. | Nothing to retry: show the document to a person, and report it (a bug in the client). |

`code` is `null` on every result that is not `rejected`.

**The server never refuses a sale that already happened.** `rejected` is only for a document
that does not pass the models (`invalid`, below) or belongs to another location: its `location_id` is not the device's, its id
already belongs to another location's document, the push itself names another location or
another device than the token's (then every document in it is rejected), a cash movement's
shift is another location's, or its
amounts (or the number the merge would give one of its checks) are beyond what the contract
can carry; and for one manager's act that is not a sale, a closer's recount allowed by herself
while she is not the location's only manager with a PIN (`needs_second_manager`, TM-2264). (Payments or lines each inside the cap that together pass it are no such case: the order is stored with `paid`, `tip`, `total`, `tax`, `discount` and `gross` at 2^53 - 1 centavos and flagged `totals_mismatch`, since v0.54.3, #972 and v0.54.4, #975; `due` follows from `total` and `paid`.) The same answer is given when the stored document is outside the limits of
section 4, which only a document stored before those limits can be, or when the stored document
is of a kind the server's API does not know yet (a database upgrade that landed first).

Each document of a push is checked on its own. One that does not pass the models comes back
`rejected` with code `invalid`, in its place among the results, and every other document of the
push is merged as usual: one bad order never drops the good sales sent with it. A PIN session
that is `invalid` stands behind nothing, so the work done in it is flagged
`identity_unverified`. The whole push answers `422` only when the envelope is wrong
(`device_id`, `location_id`, `sent_at`, an unknown field, a list over its limit) or a document
has no readable `id` (a UUID), because no result could name it: both are bugs in the client.
Everything else is stored and flagged:

| Flag | Kind | Meaning |
|---|---|---|
| `totals_mismatch` | happened | The device's amounts differ from the server's. The server's are stored. |
| `unknown_menu_item` / `unknown_staff` | describes | The id is not in the catalog (archived, or never synced). |
| `device_qr_fact` | happened | Since v0.52.0 (#903): a device made a `qr` payment, a `qr_checkout_*` event or a reversal of a `qr` payment (section 5.10). Server-set, kept with the order; the order is also `permission_missing` while it has it. |
| `permission_missing` | describes | A void, discount, reopening, payment, sale (line, send, split), shift opening or closing, or a cash movement without the permission or an authorizer. Since v0.92.0 (#1474, proposed) also a close that leaves a waiter's cash at the table (`ShiftClose.hand_ins_left`) by someone without `pos.reopen`. Since v0.99.0 (#1524) also a correction of a receipt of another open shift's cash (`from_shift_id` with `covers_payment_ids`) pushed once the server holds that shift closed, or a correction of a movement the server does not hold (sent before it), by someone without `pos.reopen`: it changes nothing in that closed corte while flagged. Since v0.185.0 (#1760, proposed) also a correction of a movement the server holds in another shift than the correction's, by someone without `pos.reopen`: it counts in no drawer nor expense (money rule 14). Since v0.203.0 (#1810, proposed, "corregir-cambio") also an order with a `change_corrected` the server marked `unproven` as it arrived (no manager's PIN with `pos.reopen`, and not written by the payment's taker holding `pos.cash_movement` while the server held the payment's shift open): it counts in no drawer. Since #1527 (a server rule, no wire change) also a correction of a receipt of the cash a closed shift left with a waiter (`from_shift_id` without `covers_payment_ids`) by someone without `pos.reopen`. Such a receipt, or a correction of one, flagged `permission_missing`, `unknown_staff` or `identity_unverified` receives nothing in that closed corte while flagged (`HandIn.received_after_close`, `pending`, `left_shifts`, and what `duplicate_hand_in` counts as received); it stays in its own drawer's expected cash (since v0.185.0, #1760, a correction only while its chain reaches a movement of that drawer: money rule 14). Since TM-2001 (#2001, proposed, recommended default "unir-con-descuento") also an order with a percentage or a courtesy on the whole of it (`Order.discount`; an amount never grows) and a `merged_in` event at or after that discount's `at`, not marked `data.automatic` (a tablet's own fold of one table's bills, rule 2d, or rescue of its stranded dishes), with a live line of the order created at its exact `at` (a copy it brought), whose `by` and `authorized_by` both lack `pos.discount`: the dishes that came in fell under a discount nobody gave for them (client rule 17). Read on the merged document: taking the discount off, or giving it again after the join, ends it. |
| `duplicate_hand_in` | happened | Since v0.95.0 (#1496, proposed): a receipt of the cash a closed shift left with a waiter (`CashMovement.from_shift_id`) took what the receipts of that closed shift and waiter the server held (or earlier ones in the same push) received above what the close left with her (`ShiftClose.hand_ins_left`; nothing for a waiter it does not list, or a closed shift of another location): most often two drawers counting the same cash. Both are stored and stay in their drawer's expected cash; the drawer without the cash corrects its receipt (the tablets show it on each receipt). Set when it arrives; it holds nothing. Since v0.96.0 (#1502, proposed) a manager's write-off of that cash (`write_off`) counts as accounted for beside the receipts, so a write-off of cash already received, or a receipt of cash already written off, is flagged the same way. Since v0.99.0 (#1524) a receipt of another shift's cash flagged `permission_missing`, `unknown_staff` or `identity_unverified` covers no payment, so a redo of it is not flagged. Since v0.100.0 (#1521, proposed) what the close left with her is read as the corte reads it with the standing receipts of other open shifts that name the shift (`HandInLeft.payments`; `amount` for a close without them), and a receipt of another shift's cash, or a correction of one, that arrives once the server holds that shift closed and takes what its close left below what was already received or written off is flagged too (judged as if it stood). Since v0.120.0 (#1576, proposed) a payout of a waiter's card tips (`tip_payout`) that names a payment a stored receipt or payout already names is flagged the same way; its amount still left its drawer. A payout flagged `permission_missing`, `unknown_staff` or `identity_unverified` names no payment, so the cashier's payout after it is not flagged. |
| `tip_not_theirs` | happened | Since v0.123.0 (#1591, proposed): a `tip_payout` names a payment the server holds as it arrives that is not a card tip of the waiter it pays (`from_staff_id`): another waiter's (who held the order when it was paid), another location's, not a card payment, or with no tip. Stored, never refused (its cash left the drawer); whatever the flag, that tip stays owed to its own waiter on every device. Since v0.133.0 (#1632, proposed) a cash payment taken into a drawer (not `at_table`) on a table (`table_id`) by someone other than that waiter is paid like a card one: a cash payment at the table, one she rang in herself, or one of a sale with no table, is not hers to be paid; and a payout naming a payment the server holds as reversed when it arrives is flagged too (it reads what has arrived, not when each was made). Since v0.136.0 (#1592, proposed): whichever arrived first, a tip a standing payout paid whose payment was reversed stays paid and is listed on the corte (`ShiftReport.tips_paid_reversed_items`); the flag is only the arrival mark. |
| `tip_amount_mismatch` | happened | Since v0.123.0 (#1591, proposed): as a `tip_payout` arrives, its amount is below the tips of the payments it names that the server holds, or the server holds them all and its amount is not their sum. Holds nothing. Since v0.176.0 (#1758, proposed): also a `correction` whose target, as the server holds it when the correction arrives, is a `tip_payout` or a correction so marked; stored, never refused, and in no drawer's expected cash (money rule 14). Since v0.185.0 (#1760, proposed): also one whose chain of corrections, as the server holds them when it arrives (up to 16 links past its target), reaches a payout or a marked correction, so a correction of a correction that arrived before its payout is marked. One that arrives before its payout is not marked (`permission_missing` without a manager, #1524); it counts in no drawer all the same (money rule 14). |
| `tip_paid_self` | happened | Since v0.123.0 (#1591, proposed): the person who wrote a `tip_payout` (`created_by`) is the waiter it pays, and no manager authorized it (`authorized_by` empty, herself, or someone without `pos.reopen`). Holds nothing: a manager looks at it. |
| `sold_out_sent` | happened | Since v0.134.0 (#1626, proposed): a line reached the kitchen while its dish was agotado at the order's location: the server first learned it was sent (new with `sent_at`, or held unsent until this push) and its `sent_at` is at or after the instant of the mark the server holds as the push arrives (`menu_item_location.availability_changed_at`; any send when the mark has no instant). A tablet offline, or one whose menu had not caught up. Stored as sent, never refused; a void of the line changes nothing (the kitchen got it). A join's copies are not checked (the line they copy is, on its own order). Holds nothing. The Cocina screen marks the dish while the menu still holds it agotado. Accepted (proposed, #1639): two tablets sending the same line can end differently by arrival order (a later `sent_at` that arrives first flags the order; the earlier one arriving after it does not clear it). |
| `hand_over_unverified` | describes | Since v0.127.0 (#1602, proposed): the order has a `waiter_changed` the server does not count toward who held it (marked `unproven`: no PIN session of its maker, or a maker who was neither its `from`, its `to` nor a manager with `pos.reopen`, and not vouched for; or its `from` did not hold the order by the hand-overs counted before it, chained from `opened_by`), or its `assigned_to` is not who the counted ones leave holding it (a reassign with no hand-over). Worked out on every push; it goes when a manager's `event_vouched` makes the history whole. Holds and refuses nothing: card tips follow the counted hand-overs only, and a payout of a tip they leave in doubt is flagged `tip_not_theirs` (`CashMovement.covers_payment_ids`). A `waiter_changed` dated later than the server's clock past the clock skew tolerance is marked `unproven` as it arrives. |
| `held_on_closed_bill` | describes | Since #2170 (proposed, recommended default, waiter loop r134): a line held "En espera" (`held: true`) that its closed bill did not settle. Either it was sent (`sent_at`) while the order was closed: at or after a `closed` event, or `closed_at`, with no `reopened` event between that close and the send (an older tablet's close; the kitchen may cook for a table that left; a void of the line changes nothing); or the order is `closed` with the line still on hold (unsent, not voided, not superseded: the guests paid for a dish nobody makes; another tablet held it while the pay sheet was open). A closed bill never sends a held dish (5.13). Stored as pushed, never refused. Worked out from the document on every push (the hold, the send, the void, the close and reopen events), so any order of arrival ends the same. Holds nothing: a manager looks. Accepted: the send and the close may be dated by two devices' clocks, so a send just before the close from a tablet whose clock runs ahead can be flagged too. |
| `table_cash_cleared` | happened | Since v0.92.0 (#1474, proposed): a new payment the device marked `at_table` was stored as plain drawer cash (not cash, or not taken by a waiter of a location whose waiters collect). It tells the device its copy differs (the next pull brings the server's); it holds nothing. |
| `identity_unverified` | happened | Nothing proves that the person named did it: no PIN session of theirs covers it (or, on an order the server holds, it is stamped before the order opened, v0.57.1, or it reaches the server after the session's window ended, v0.57.2), or an authorization has no valid proof (section 5.7), or a cash movement names another device than the one pushing it (#1032). |
| `business_date_adjusted` | happened | The device's business date did not match the location's cutoff. |
| `shift_closed` | happened | Cash arrived that the count of an already closed shift could not have had. |
| `clock_skew` | happened | The device clock is far from the server's. |
| `duplicate_folio` | happened | Another order of the location has the same folio on that business date. |
| `sync_conflict` | describes | Devices disagreed: the merge kept everything (an order, or a shift's openings and closes in `received`), and a person has to make it fit. |
| `price_changed` | happened | Since v0.16 (#310): a line arrived charged at another price than the menu's that day (since v0.18 also another tax rate, or an archived option; since v0.22 also off the menu's price of the day the server received it; since v0.22.4 the tax rate is the one in effect on the day received, or on the order's day when not lower; since v0.25.1 a table merge's copy of a line is checked against that line instead). It holds the sale (section 5.9). |
| `reference_redacted` | happened | Since v0.45.0 (#862, proposed): a payment's `reference` held a card number or a CLABE, which the server never keeps. It stored the reference with those digits replaced by `*` (same length; the last four digits may stay) and did not refuse the sale; it does not hold it. A run of 16 digits or more (neighbouring words made of digits, split by spaces, dashes or any other sign, a stray number beside it included) is masked whether or not it is a valid number; a run of 13 to 15, or any group of whole words of it that adds up to 13 to 19 digits, is masked when it passes the Luhn check or, at 18 digits, the CLABE check digit; for any method but `transfer` so are 13 digits or more anywhere in the text. A word with a letter in it (a tracking key) is never tested. The same is done to the reference of a stored order the next time it is pushed. |

A flag that **happened** stays on the document (nothing in v0 clears it; one exception: a
shift's `totals_mismatch` is cleared with the shift's clearance, section 5.9, and a replay of the
same close does not raise it again, since v0.35). A flag that
**describes** the document is worked out again on every push: it goes away when the document
is right again, and it never depends on who arrived first. Two exceptions: `sync_conflict` on a
shift stays until a person clears it (section 5.9): a device that sends the kept value again
does not make the other one go away; and, since v0.43.1, `sync_conflict` on an order for a
payment reversed while it stood closed (below), which no later fact can undo. Exactly when each one is raised:

- `totals_mismatch`: (a) the amounts on the pushed document are not what the money rules give
  for that same document. They are not compared with the merged document: a device that has
  not seen another device's line is not wrong. (b) For a line the server already has, the
  device sends facts that give another gross or another `tax_rate`; or for a payment, another
  `amount`, `tip` or `method`. The server keeps its own. Since v0.108.0 (#1560, proposed), also
  a payment whose reversal the server holds sent with a different reversal by another device
  than the one stamped on it (`PaymentReversal.device_id`; any device when it has none; since
  #1829, any device, its own included, when either reversal is a `change_method` one): the
  earliest reversal stands as before, and it keeps the stamp the server gave it first. (c) On a shift: its close has no
  `counted` rows (since v0.34.1, #718; a counted empty drawer is a row with count 0). The close
  is stored as sent: it already happened on the tablet, so refusing it would leave the shift
  open here for ever; the flag stays on the shift until a person clears it (listed since v0.35,
  #732, section 5.9).
- `sync_conflict`, when the merged order has any of: a check that was paid more than it owes
  (two devices charged it, or a line was voided or discounted after it was paid); status
  closed with something still due (since TM-1994, #1994: unless a counted walkout of its
  current cycle stands and its `data.amount` is what is due, section 5.5 "A guest who left
  without paying"); status cancelled with a live payment; a check with
  `in_split: false`; a check whose live tips together are more than its `total` (two tablets
  offline whose tips were each under the cap, or a void or discount that took the total below
  the tips; stored as sent); two lines of one family that were both sent (section 5.1, rule 10);
  since v0.43.1 (#831, proposed) a payment whose `reversal.at` falls when the merged order
  stood closed, that is its latest `closed` event or `closed_at` up to then is later than its
  latest `reopened` event (a reopening dated before the reversal counts as open, in the same
  push or whenever it arrives). The reversal is stored, never refused (it still needs its
  manager proof); the tablet reopens first. Facts are never removed, so this cause does not go
  away by itself: a person can clear the hold (section 5.9), but the order is held again on its
next flagged change, as for any `sync_conflict` of an order (no carry-over). A tablet
  whose clock is behind the one that reopened can raise it by mistake. Since v0.52.1 (#848,
  proposed) also an order stored `open` whose latest `closed` event (or `closed_at`) is later
  than its latest `reopened` event by more than the clock-skew tolerance (5 minutes), which
  nobody reopened (a `reopen_count` above the
  `reopened` events is `permission_missing`'s case instead). It is worked out again on every
  push, so a `reopened` event that arrives later, from any device, ends it. Since #1922
  (proposed) also an order that stands cancelled by releases only (every `cancelled`
  event of its current cycle, or with no cycle, is marked `data.released: true` with no
  `authorized_by`; 5.1 rule 3) and holds a line not voided and not replaced: another device
  added or sent it where the releasing tablet saw no dish. A person's own cancel of the cycle
  leaves its unsent dishes on purpose and raises nothing. A sent line also needs `pos.void` for
  the cancel, as before (`permission_missing`).
  Since v0.241.0 (#1854, proposed, recommended default "cerrar-en-cero", waiter loop r58) also
  an order stored `closed` with no payment standing that holds a line that counts named by no
  `closed` event's `data.line_ids`: "Cerrar cuenta · $0.00" closes a bill its discounts or
  courtesies leave at $0.00 with no payment (open, a line that counts, total 0, nothing due, no
  payment standing; `tamal_pos_core.zero_close.closes_at_zero`, the tablet's `canCloseAtZero`,
  shared vectors `packages/api-contracts/vectors/close_at_zero.json`), and its `closed` event
  names in `data.line_ids` (canonical ids) the lines that counted then. A dish another tablet
  added meanwhile is kept and the bill is held, in any order of arrival, also when a 100 %
  discount of the whole bill makes that dish free too (nothing is due, so the rule above never
  sees it); a close with no payment that names nothing is held the same way, and so is a bill
  whose $0.00 closes name more different lists than its reopenings plus one (a second close,
  with no reopening between, naming a dish added after the first; a reopening counts once per
  `data.cycle`, and the `reopened` half of a "Deshacer cobro" never counts). Two tablets that
  close the same bill with different views (one added a free dish first) are held the same
  way. Counted, never read by clocks: a reopening of an earlier, paid cycle still allows one
  more list, and a tampered tablet can name a dish it has yet to add in its one close (its
  limit is the PIN its 100 % discount needed). An id in another spelling (upper case, no
  dashes) names nothing. The corte counts
  such a bill like any closed one: its discount in `discounts`, each courtesy in
  `courtesy_items`, nothing in sales, voids or waste; the kitchen keeps its dishes as sent.
  Each device may have been right about what it knew, and the money rules have nothing to
  report: this flag is for that.
- `sync_conflict` on a shift: a push brought an opening or a close the server had not
  received, and it differs from the kept one (section 5.1, rule 6), in either order of
  arrival; or a recount that does not qualify (since v0.8.1 also a recount by another person
  than the one who made the standing recount). The shift is held: it stays until a person
  clears it from the held list (section 5.9), and the next new value holds it again. While
  held, the report is summed from the last resolution, else from the kept opening and close,
  and carries the flag in `shift.flags` and the values in `shift.received`. A shift is no
  sales fact, so the flag holds no sales.
- `unknown_menu_item`, `unknown_staff`, `permission_missing` look at the merged document.
  `permission_missing` covers what the permission table gives to `pos.void` (the void of a
  line that was sent, a table merge's too, section 5.1 rule 2b; a payment reversal, a
  `cancelled` event; since v0.56.1, #1088, an order stored `cancelled` with a line sent, a
  `sent` event (since v0.57.0) or a payment, and no `cancelled` event of its current cycle, has
  nobody to check and is held too. Since v0.57.0 (#1090, proposed) the cycle is no device
  clock: a `cancelled` event approved by a person who holds `pos.void` (`authorized_by`, whose
  proof signs the cycle, section 5.7) counts only when its `data.cycle` equals the order's
  current cycle, its `reopen_count` or the highest `data.cycle` of a `reopened` event if
  higher. A `cancelled` event nobody with `pos.void` approved counts only while the order was
  never reopened (cycle 0, no `reopened` event). An event with no cycle (a tablet not yet
  updated) never counts, and a `reopened` event with no cycle still needs the counting cancel
  to be stamped later than it (strict). A late event ends `permission_missing`,
  `identity_unverified` stays), `pos.discount` (any discount)
  and `pos.reopen` (a `reopened` event). Either `by` or `authorized_by` must hold it.
  Since TM-2111 (proposed, recommended default "tope-descuento") a percent on the whole order
  that rests on a manager's PIN (`by` does not hold `pos.discount`) and has no `cap` (an older
  tablet) is held too when it takes more now than it took on the dishes that counted at its `at`
  (rung at or before it, not taken off or replaced by then; a dish whose own discount changed
  after it counts as nothing then, so a dish discount added after the PIN holds the order too,
  #2128): the PIN covered only those
  (`tamal_pos_core.discount_cap`). A new PIN (a later `at`), or taking dishes off, ends the hold.
  A capped percent never grows past its cap (section 4 rule 5): a device whose amounts took more
  is stored and flagged `totals_mismatch`, never refused. Since TM-2277 ("descuento-grupo") a
  percent for one group (`Discount.scope`) counts only that group's dishes, then and now, so a
  drink rung after a "Solo comida" PIN holds nothing. Several dishes discounted with one
  manager's PIN are one `pos.discount` act each: every line carries its own discount, its own
  `authorized_by` and its own proof (subject `line_discount`, its own id), all made from the one
  PIN, and each is checked alone.
  It also covers `pos.pay` (the person who took a payment, `created_by`; a payment has no
  authorizer; since v0.241.0, #1854, the `by` of a `closed` event with `data.line_ids`, a close
  at $0.00 with no payment), `pos.shift` (who opened a shift and who closed it, `opened_by` and `close.by`; a
  shift has no authorizer) and `pos.cash_movement` (a cash movement's `created_by` or its
  `authorized_by`, either one). It also covers `pos.sell` (#838, proposed): who added a line
  (`created_by`) and who did a `sent` or `split_changed` event (`by`; since v0.158.0, #1693, a
  `table_changed` too: a move needs `pos.sell`, never a PIN); selling has no authorizer,
  and a person the server does not know gets only `unknown_staff` for it. Since TM-850
  (proposed) the person an order is assigned to (`assigned_to`, a hand-over) needs `pos.sell` too.
  `sync_conflict` is also raised when the order's `table_id` is not a table of the device's
  location (archived ones count); the order is stored as sent. Otherwise a person the
  server does not know gets both `unknown_staff` and `permission_missing`, as with a void.
  **Cancelling an order nothing came of needs no permission**: when no line of the order was
  ever sent to a station and it has no payment at all (live or reversed), its `cancelled`
  event asks for nothing, like taking back a line nobody sent. An order opened by mistake is
  closed by the waiter who opened it. The rule looks at the merged order, so if another
  device sent a line meanwhile, the flag appears.
- `identity_unverified`: section 5.7. Raised once, when the unproven thing arrives; it stays.
- `price_changed` (since v0.16, #310; ERMO's decision of 2026-12-10, "Flag any change",
  `docs/decisions/pos-sync.md`): the push brings a line the server did not have (voided or
  superseded ones too) whose `price` is not the menu price in effect at the location on the
  order's `business_date` (the `menu_item_price` row the snapshot would read that day; for a new
  order, the date the server works out), or there is no such price; or whose `qty` has a
  fraction, unless the item is marked `MenuItem.sold_by_weight` (since v0.18: its `price` is per
  kilo and any quantity is fine, the price per kilo is still checked, and a weight that charges 0
  centavos at a price above 0 is held; since v0.21, #470, so is a weight under 1 g, `qty` below
  0.001, a typo such as 0.0001 for 1 kg; since v0.24.0, #477, proposed, so is one under the item's
  own `MenuItem.min_weight_kg` when set, such as a whole plate of 0.1 kg rung as 0.001); or whose `tax_rate` is not the menu's that date (since
  v0.18: the price row's rate, else the tenant's `default_tax_rate`, as the snapshot gives it; a
  new default puts every menu item in the devices' next pull; since v0.22.4, #473, proposed, the
  default in effect that date: a change of the default starts with the business date it is made
  in, so an order of an earlier day sent after it is checked at its own day's rate); or one of whose `modifiers` is off the catalog:
  another `price_delta` or `group_id` than the option's, an option the catalog does not have or
  has archived (since v0.18), a group the item does not offer, an option with a negative
  `price_delta` taken more than once (in one entry or several), or more such options of a group
  than its `max_select`. Higher or lower, any difference. A line of an item marked
  `MenuItem.open_price` ("precio abierto": market fish, the daily special) skips the price and
  quantity check only (since #746, proposed): a line of it under 1 peso (per kilo when sold by
  weight) or under its own `min_price` (since v0.37.0, #750, proposed: integer centavos, per
  kilo when sold by weight; a line is held when its `price` or its price after its options is
  under it, or when a part of a plate of an item not sold by weight is rung; it never lowers the
  1 peso floor; since v0.38.0, #750, proposed, a proven `price_approval` lifts the dish's own
  floor for that line, down to 1 peso (since v0.39.0, #791, proposed: never under it), never a
  line that charges nothing or a part of a plate),
  charging less than 1 peso in all, or with another tax rate or option than the
  catalog's still raises it; a line of an item the catalog does not know is
  `unknown_menu_item`'s. Since #1930 (proposed, recommended default "platillo-libre",
  waiter loop r78), a line of the location's `MenuItem.off_menu` item (a dish not on the menu:
  the waiter typed its `name`, `price` and `station_id`) is checked as an open price (the 1 peso
  floor on its price and on what it charges, no part of a plate, its tax rate, no options) and is
  never compared with a menu price; above `Location.off_menu_pin_above` a unit (default 30000,
  $300.00) it raises `price_changed` unless a manager's proven `price_approval` comes with it
  (the same proof as an open price's, by a person who may discount). Stored either way, never
  refused. A discount sent as a discount leaves `price` at the menu's and is
  `permission_missing`'s business (`pos.discount`). Since v0.22 (#463, proposed), when the server
  receives the line on another business date than the order's (a tablet that backdates an order,
  or a new line on an order of an earlier day), its `price` must also be the menu's on the server's
  business date at the push: a tablet cannot sell at yesterday's lower price by sending
  yesterday's `opened_at`, and an order rung before midnight and sent after it is held only when
  the price changed between the two days. Its `tax_rate` must be the menu's on the server's
  business date, or on the order's when that rate is not lower (since v0.22.4, #473, proposed;
  v0.22.0 asked for both): a tablet that was offline sold at its day's rate, and one that
  backdates an order to book less IVA is held. Since v0.25.1 (#481, proposed), a line a table
  merge copied is checked against the line it came from instead of the menu, when the merge and
  the copies come in one push. A new line created no more than 5 minutes before the merge is a
  copy when an order the same push merges into this one (sets its `merged_into_order_id` to this
  one, with its `merged_out` event) had, before this push, a live line with the same
  `menu_item_id`, `qty`, `price`, `tax_rate` and `modifiers`, not superseded, that this push
  voids (at most 5 minutes before that `merged_out` event, or after it) with a void that stands
  not prepared (since v0.30.1, #626, proposed: a dish thrown away was not moved, so a line like
  it is a new sale). That order must have
  been held by the server unmerged, with no `merged_out` event, no `closed_at` or
  `cancelled_at` and without `price_changed`, and be of the one business date this order's new
  lines are checked on (a backdated order or one of another day is checked against the menu as
  before), and the server must store it merged into this one: when it refuses that order (for
  example `wrong_location`, `out_of_range`, or the database refuses it), it stays live and
  unmerged and the copies are checked against the menu. Each such line backs one copy: lines this order already holds that match and were
  created since 5 minutes before the merge use theirs first. So an honest merge after a price
  rise is not held; copies sent in another push than the merge, and a line the merged order
  gains in the same push, are checked against the menu. Each line is checked once, when it first
  arrives, so a later change of the menu neither clears the flag nor raises it for lines already
  stored; the flag stays and the order's sale is held until a person clears it (section 5.9). The
  app should sell at the snapshot's price, take a discount for anything cheaper and offer a price
  only for open-price items. Proposed by the agent, not decided by ERMO: options and fractional
  quantities count, discounts are not price changes, a day with no menu price is held, the
  sold-by-weight mark, archived options and the tax rate (#462), the 1 g minimum weight (#470),
  and `catalog.write` (owner,
  admin, manager) sets the marks (on the real API since v0.18, section 3).
- `business_date_adjusted`: decided once, on the first push, from `opened_at`, the location's
  time zone and its cutoff. The server's date is stored. Since TM-2153 (proposed, recommended
  default, waiter loop r131): when the device's clock is off (the push's `sent_at`, the
  document's `updated_at` or its `opened_at` past the clock skew tolerance: `clock_skew`), a
  new order or shift is filed on the business day of the server's own clock when the push
  arrives, not of `opened_at`: a sale a tablet 27 h ahead makes today is in today's sales and
  corte, never tomorrow's. It is stored, never refused; `opened_at` stays as the device sent it
  and `clock_skew` stays for audit. A sale a skewed tablet made offline on an earlier day is
  filed on the day it arrives (its clock cannot tell). A tablet that knows its gap from the
  server (`server_time` of its sync answers) stamps every new fact, its PIN session's
  `started_at` included, with its own clock plus that gap, frozen for the PIN session, so its
  facts and its session stay on one clock and ordinary skew does not reach the server. Its
  `sent_at` stays on its own clock (the managers' list of tablets with a wrong clock reads it),
  so such a tablet's sales are still filed on the day they arrive: one made offline before the
  cutoff and pushed after it lands on the next day (#2166 would need the stamping clock in the
  push).
- `shift_closed`: a payment or a cash movement the server did not have, for a shift that
  was closed before this push arrived, **and** that the cashier's count could not have
  included: it was created after the close (`created_at` later than `close.at`), or on
  another device than the shift's own (`Shift.device_id`). What the shift's own device took
  before it closed the shift was in the drawer when it was counted, so it raises nothing,
  whenever it arrives. This is what lets a drawer be opened and closed with no network: the
  device may push the closed shift in one push and its payments in the pushes that follow,
  in either order. A payment or a cash movement may also point at a shift the server has not
  received yet: it is stored, and nothing is raised. A shift closed by the same push does
  not count as closed before it.
- `clock_skew`: the push's `sent_at` is more than 5 minutes from the server's clock, either
  way, or a document's `updated_at` (a cash movement's `created_at`) is more than 5 minutes
  ahead of it. Only documents the push changed are marked. Also (#1009): a document with any
  instant before 1970 or from the year 2200 on (a reset or hostile clock) is stored with that
  instant held at the edge of the calendar (1970-01-01T00:00:00Z or 2199-12-31T23:59:59Z)
  and flagged; the sale is never refused for its clock: the edge is written as short as the
  server writes any instant, and the first 1 KiB of the flags does not count toward
  `MAX_DOCUMENT_BYTES` (#1016); the limit is measured after the instants are held at the
  edge, on arrival too (#1026). A far-off PIN session's proof is checked against its
  `started_at` as the device sent it, in the push that brings it; a later push does not see
  that time, so work behind it there is held `identity_unverified` (never refused; a manager
  clears the hold, #1023). A manager's approval (a void, discount, tip,
  reversal, price or cash movement proof) of a far-off document is checked against the
  instants as the device wrote them (#1023), a void that replaces one the server holds
  included (#1026); the document is flagged `clock_skew`. A new fact that names another device
  than the pushing one is stored as the pushing device's, and its far-off approval is held
  `identity_unverified`, never refused (#1026). A far-off copy of a PIN session the server
  already holds changes nothing: the first copy stays and its row gets no `clock_skew`
  (#1026). Two far-off facts held at the same edge
  tie; the merge settles a tie the same way on every device. An instant exactly at an edge is
  flagged too, so the flag is the same when the stored document comes back in a later push.
- `duplicate_folio`: the merge engine cannot raise it, because it only sees one order. The
  endpoint that stores the merged order looks for another order of the location with that
  `folio` and `business_date`, and adds the flag to both. The engine keeps it from then on.
- `sold_out_sent` (since v0.134.0, #1626, proposed): decided when the server first learns a line
  was sent, against the dishes the location holds agotado as that push arrives, like
  `price_changed` against the menu of the day received; it stays. A line the server already held
  as sent is never looked at again, so a dish marked agotado after the kitchen got it never flags
  the order. The tablet never raises it; it reads it from the pull.

Flags show up for managers (`GET /v1/orders?flagged=true`), never for the waiter.

**What counts as a void.** A void is something taken back after a station received it. The
numbers a manager reads say exactly that: `OrderSummary.voided_lines` and a shift report's
`voids_count` count the voided lines that have `sent_at`, and `voids_amount` is their gross. A line
voided before anyone sent it (a waiter's correction) and a superseded line are in the order's
trail and in no count. A take-off a join or a device carried to another copy of the dish (rule
2f, v0.82.0 and v0.101.0) is one dish taken off: since v0.107.0 (#1539 item 8, proposed,
recommended default) a shift report's `voids_count` and `voids_amount` leave out a carried void
X on order A that they tie, from the orders the corte reads (the shift's own and the other
orders of its location the caller holds that a shift sells, so a take-off sold in another shift
counts there; an order no shift sells backs nothing), to the take-off it carries: X is a sent
line voided with no `authorized_by`, at the instant and by the person of a `merged_in` event of A
naming order S (an event at that instant and person naming more than 4 orders ties nothing),
while S is merged into A on A's table with
a `merged_out` event into A at that instant; a `merged_in` event of A names X in its `copy_of`
as the copy of a version V; and S holds a line L of the same dish (item, quantity, price, tax
rate, options), sent at X's `sent_at`, voided by a person (no fold's `merged` void, and no carry
itself: no `merged_in` event of S at its void's instant and by its person) before X's void (or
up to the clock tolerance after it), for the same units, that is V: a fold copy of V on S (S's
`copy_of` names it), or V itself rung on S when a `merged_in` event of A from S at an instant S
was folded into A names X and L's void is before that instant (or up to the tolerance after).
Since v0.122.0 (#1565, proposed, recommended default): X counts as a copy of V, and L as a fold
copy of V on S, only when its id is the one made from V and its own order (section 5.1, client
rule 17); and L may also be a carried void on S the corte tied to a take-off, of the same dish,
`sent_at`, units and version (a join of S into A carried S's carried void onto A's copy, rule 2f,
#1539 item 3), so a chained carry counts once; a carry tied to a carry backs none. Each take-off,
or tied carry, backs one carry at most: carries are taken by their void's instant, then id, each
with the earliest line left (then the smallest id), and a carry reads only the lines of its own
dish and version; a tied carry is left out by its order and line, so another order's line under
its id still counts. Any other void of a sent line counts,
carried or not (a void counted twice beats a cooked dish hidden), and no flag is read, so the
same orders give the same count whatever reached the server first; an id an event names
(`from_order_id`, a `copy_of` entry's `copy`, `dish`, `line`) ties only in its canonical UUID
form (8-4-4-4-12 hex digits, any case), and instants compare to the microsecond, on the device
too. Every fact of a carry is a device's, so a
modified device that writes an honest carry's facts exactly hides one cooked dish per take-off,
the take-off itself counted, by whoever made it: no role is read, so a person's own take-off with
no PIN backs a carry too (and is held `permission_missing`) (rule 2f); with a chained carry, two
cooked dishes per take-off, the residual of rule 2f's join of a carried void. From v0.82.0 to v0.104.0 the corte left out a carried void it could tie
to its bill, a carry of a carry included; from v0.105.0 to v0.106.0 it counted every one; from
v0.107.0 to v0.121.0 it counted a chained carry once more than the dish.
`OrderSummary.voided_lines`, an order's own trail, still counts every voided sent line. The
device's own corte counts the same. `tamal_pos_core.kitchen_voids` is the sum.

### 5.3 What the client must do

For the outbox (#143) and the local database (#142). Each line is a rule the merge relies on.

1. **Ids come from the device** (UUIDv7) for every order, line, check, payment, event, shift,
   cash movement and PIN session. An id is never reused.
2. **Never rewrite a fact.** Once created, a line, a payment and an event do not change, and
   neither do the order's folio and opening or a check's label. To change a quantity, the
   options, a note on a line or a seat:
   - **of a line nobody sent yet**: add a new line with `replaces_line_id` set to the old
     one, and leave the old one alone. Do not void it. Work `superseded_by` out locally with
     rule 10 of section 5.1, so the amounts are right before the push (the client's
     `addLine` with `replacesLineId` does both). Replace the line the person is
     looking at, which is the one of its family that counts. A superseded line is shown as
     gone, is never sent to a station and is never printed on a bill. A line with a discount
     (TM-2117) keeps it as it was when the dish, count and gross stay the same; at another
     price it gets the discount again, with a manager's proof for the new line (section 5.7).
     Since TM-2129 and #2135 (proposed, recommended default) the device does the same by
     itself when the menu it holds changes the price, the name or the short name of a dish: a
     line it made that nobody sent gets a new version from the menu as it is now, after a pull
     and again at Enviar, so the push carries the menu's price and raises no `price_changed`;
     two unsent lines that become the same dish become one. A sent line never changes. A
     version the device rang at the old price before it learnt the change is still a line the
     server did not have: it is stored as sent and held `price_changed` (section 5.2). A line
     with a discount is left as it is (its proof is for that line's id).
   - **of a line a station received**: void it, which needs the permission, and add another
     without `replaces_line_id`. Since #1831 (proposed) a change of only the options
     of such a line ("Cambiar extras") is the void and the new line of section 5.21: it needs
     the permission only when the price goes down.
   - To take back a line nobody sent, with nothing in its place: void it. That needs no
     permission and is not counted as a void.
3. **Move the clock of what you change.** When the app changes the table, the guests, the
   waiter, the note, the channel, the order's discount or the split, it sets that fact's
   entry in `changed_at`; when it moves a line to another check or changes its discount, the
   line's. The new clock is the device's time, or one millisecond after the clock the fact
   already had if the device's time is behind it. Removing a discount moves its clock too.
   Also set `updated_at` on every change.
4. **Set-once facts are set once.** `sent_at`, a void, a reversal, a close: write them and
   never clear them. A line's `round_id` (since v0.64.0) is part of the `sent_at` fact: make
   one id per "Enviar", write it on every line that tap sends (every station) together with
   `sent_at`, and keep the id of the earliest `sent_at` (the same instant: the smaller id).
   A line with no `round_id` was sent before it existed: group it by the time of `sent_at`. If a pull brings a different one (another device was earlier), keep the
   server's. A close carries the float its `expected_cash` was summed from (`opening_float`,
   since v0.43): the float that stands on the device then, a clearance it pulled included.
5. **Changing the split** is one action: set `split_mode`, decide `in_split` for every check
   in the document, give a new check the highest `seq` in the order plus one, set
   `changed_at.split`, and for every line you move set its `check_id` and its
   `changed_at.check`. Never drop a check that a line or a payment points at. When no other
   action changes the split, send `in_split` back as it came. Since v0.131.0 (#1618) sharing
   or unsharing a dish moves it too: set `share_check_ids` (in id order, `check_id` the first
   of them by `seq`) and `changed_at.check`; a split that is not by dish leaves no dish shared
   (empty it, with the clock). Once any payment stands the tablet changes no share (the split
   is fixed); a share changed on another device after a check was paid is stored, and the
   check paid more than it now owes raises `sync_conflict` (section 5.3). One exception since
   v0.163.0 (#1695, proposed, recommended default) **"Juntar cuentas"**: checks of a split by
   dish or by seat with no payment standing may be grouped after another check was paid. Each
   counting dish whose `check_id` and `share_check_ids` are all among the chosen checks (in a
   split by seat, not a dish with no seat and no share) gets `share_check_ids` = the chosen
   checks in id order and a new `changed_at.check`; nothing else changes (not `split_mode`, the
   checks, `changed_at.split` nor any payment). The device adds a `split_changed` event with
   `data.grouped` (the chosen checks' `seq`). Refused on the device for a check with a payment
   standing (`tamal_pos_core.seat_groups.group_checks`, the tablet's `seatGroups.ts`, shared
   vectors `packages/pos-core/tests/vectors/seat_groups.json`); the server merges it as any
   share, so a group that lands on a check another device paid is stored and flagged as above.
   A second exception since v0.186.0 (#1737, proposed, recommended default) **"Pasar a Cuenta
   2"**: in a split by dish a device may put one counting dish whole on another check of the
   split when no payment stands on its `check_id`, on any of its `share_check_ids` nor on the
   check it goes to: `check_id` = that check, `share_check_ids` emptied, a new
   `changed_at.check`; nothing else changes (not `split_mode`, the checks, `changed_at.split` nor
   any payment). The device adds a `split_changed` event with `data.moved` (the line's id) and
   `data.to` (the check's `seq`). A new dish of a split by dish goes on the check the waiter
   picked, never one with a payment standing (then the first check with none). Refused on the
   device otherwise (`tamal_pos_core.active_check`, the tablet's `activeCheck.ts`, shared
   vectors `packages/pos-core/tests/vectors/active_check.json`); the server merges a move as
   any change of that fact and never refuses one. Two tablets that cross are stored and
   flagged `sync_conflict`: a move off a check another device charged leaves it paid more than
   it owes (as above), and a dish put on one after its cobro, while that check still owes, is
   flagged (`active_check.moved_onto_paid`; the check owes a dish its guests may never pay): a
   line whose `changed_at.check` is later than a payment that stands on its check, when that
   clock is past the split's (a move), or when it is the split's and the split is later than the
   cobro by more than the clock-skew tolerance (a split made after a cobro another tablet took).
   Once the check owes nothing (the dish charged, or the cobro reversed) it clears. Both clocks
   are the tablets' own: a move stamped before the cobro (a clock running behind) is not seen
   (#1748).
   A third exception (#2018, waiter loop r103, proposed, recommended default) **"Cambiar
   división" after a cobro**: a split by dish or by seat may be split again by dish when every
   check any payment points at (a reversed one included) is in the split, every check a standing
   payment points at is paid in full (none owes), and, in a
   split by seat, every counting dish has a seat or a share. The checks a payment points at (a
   reversed one included) keep their `id` and `seq`; a counting dish on a check paid in full
   keeps its `check_id` and `share_check_ids`; no other dish goes on such a check. A check with
   no dish and no payment that is not before one that is kept may be dropped (`in_split:
   false`). It is written as any split (this rule's first paragraph, `split_mode: by_item`), so
   the paid checks' totals do not change. Refused on the device otherwise
   (`tamal_pos_core.regroup`, the tablet's `regroup.ts`, shared vectors
   `packages/pos-core/tests/vectors/regroup.json`); the server merges it as any split. Equal
   parts, by seat and back to one check stay fixed once a payment stands. In the same split, a
   new counting dish with no seat (the waiter's "Mesa" or "Al centro") goes on the checks with no
   payment standing, shared: `share_check_ids` = those checks in id order, `check_id` the first
   of them by `seq`, `changed_at.check` its creation time, when there are two or more; with fewer
   it goes on the picked check as before.
6. **Compute before you push**, with the money rules of section 4: first drop any check with
   `in_split: false` that no line and no payment points at any more (the server does), then
   lines in order (`created_at`, then `id`), `equal_part` (equal splits only) as position by `seq` over the
   number of checks, every amount, every check's `status`. Otherwise the server answers
   `totals_mismatch`.
7. **A closed order has `closed_at`, a cancelled one `cancelled_at`.** A reopening raises
   `reopen_count` and adds a `reopened` event.
8. **No blank text.** Send `null`, not `""` or spaces, in a name, a label, a reference or a
   note. A document with a blank comes back `rejected` (`invalid`); the rest of the push is
   merged.
9. **Push whole documents, and repeat freely.** A push is safe to send twice. A `422` (the
   envelope, or a document with no readable `id`) or a `rejected` is a bug to report, not
   something to retry; a `rejected` result's `code` says
   which. Send an `Idempotency-Key` that is the same for every attempt at the same documents
   and new when the documents change. Keep each push under the size limit (section 5). Obey
   `Retry-After`. An app below the minimum version still pushes; a `426` only ever comes from
   the snapshot and the pull.
10. **After a push, pull from the cursor you hold**, and replace the local copy of each order
    with the server's. If the order changed locally in the meantime, push again first: the
    server merges. Move the cursor only with a pull or a snapshot, in the same local
    transaction as what came with it. A push answers no cursor (section 5.5).
11. **Push a shift as early as you can, and its cash whenever you can.** A shift, its
    payments and its cash movements may arrive in any order and over any number of pushes
    (section 5.2, `shift_closed`). Pushing the shift first is still the better order: until
    the server has the shift, the back office shows cash that belongs to nothing.
12. **Keep the device clock right.** Clocks decide who changed a fact last. The server flags
    a device that is more than 5 minutes off.
13. **Flags are for managers.** Show `sync_conflict`, `totals_mismatch` and the rest in the
    back office or to a manager, never to the waiter in the middle of a service.
14. **Copy the short name when you sell.** A new line takes `name` and `short_name` from the
    menu item as it is at that moment; like the rest of what a line is, they never change.
    Since v0.36.0 (#760, proposed) the line also takes `sold_by_weight` (true or false) from
    the item. A reader of a line whose `sold_by_weight` is null or absent (older lines) asks
    the menu whether the item is sold by weight; a quantity with decimals is kilos anyway.
15. **Write what happens to a ticket.** A ticket that did not print, went to another printer
    or was printed again is an event of its order (section 5.6), pushed like any other.
16. **Write a PIN session when a PIN is typed, and push it before or with the work done under
    it.** Give every authorization its proof (`authorization_proof`). Keep the verifier key in
    the device's protected store, never in the local database, and forget a person's proof
    key as soon as the proof is made. Section 5.7 has each step.
17. **Merge a table in one action** (v0.28.3, #612). Set the emptied order's
    `merged_into_order_id`, add its `merged_out` event, void each of its live lines with
    `was_prepared: false` dated exactly at that event's `at`, and add the copies to the
    other order (with its `merged_in` event), each with its source line's `sent_at` (the
    kitchen already has it: a copy is not sent again, and inventory takes only a sent line, so
    an unsent copy would leave the dish out of stock counts), in one local transaction, and
    push both orders in one push (the copies are checked against the lines they came from only
    then, section 5.2 `price_changed`). The server stores a merge's void as not prepared anyway
    (section 5.1, rule 2b). Since TM-2001 (#2001, proposed): when the other order has a
    percentage or a courtesy on the whole of it and the emptied order has a dish standing, the
    copies fall under it, so the join is a `pos.discount` act:
    a person without it asks a manager's PIN, whose proof signs the `merged_in` event (an
    `event` authorization, section 5.7: its id, `merged_in`, the other order's id, `data.cycle`
    its `reopen_count`, and the event's `at`), with `authorized_by` the manager; otherwise the
    order is held `permission_missing` (section 5.2). The discount itself is not rewritten. The ids of the copies (v0.81.0, #1440, proposed): every dish has
    an origin, the line it was first rung as; a copy of a version of it (the dish as rung, a
    changed version or the rest of a partial void) on order T has the id made from that
    version's first line and T (a named UUID, the same on every device), whichever orders it
    went through, so two devices that join the same dish onto T in any order write one copy,
    which the server adds once; a copy whose id T already holds is not added again (the dish
    is there, as it is: one taken off stays off). With a changed version go the copies of
    every earlier version of the dish on the source (the lines it replaced, oldest first),
    each naming in `replaces_line_id` the copy of the version before it, so the versions
    chain on T as on the source and the newest counts whatever the join's clock (rule 10); a
    version taken off on the source goes taken off (a void at the join's instant, by the
    person joining). A chain that does not start at the dish as first rung (the rest of a
    partial void) names the dish's first copy on T. The `merged_in` event's `data.copy_of` is a list of `{copy, dish, line}`, one
    per copy the join added: the copy's id, the dish's first line and the version's first
    line (canonical ids, values only: the server masks text in keys), so a later join knows
    them without the orders the dish came from; since v0.82.0 (#1445, proposed) also `at`,
    when that version was born (its own `created_at`, or its own `at` when it was itself a
    copy), by which rule 10 compares the copy. Since v0.82.0 (#1444, proposed) a line taken
    off on the source (whole, or the voided line of a partial void) goes over too: its copy,
    voided and unsent, or on a copy T already holds a void (rule 2f), so the dish is off on
    T whatever the joining device had pulled; a copy of an earlier version taken off goes
    unsent the same way. Since v0.101.0 (#1447, proposed) the device that rang a dish taken
    off on a bill another device folded away meanwhile (the take-off the earlier void, the
    copy still live on the open order the bill went straight into) carries the take-off on
    to that copy, with a `merged_out` and a `merged_in` event of its own (rule 2f, "A
    take-off that raced a fold"); a `merged_in` event with `line_count` 0 and
    `carried_take_offs` moved no dish and is no join to tell anyone about. Since v0.114.0
    (#1539 item 6b, proposed) a join that writes a copy taken off names those copies in the
    ids of its `merged_out` and `merged_in` events (`stableId("merged_out", source, target,
    "off", ...copies)`, the same for `merged_in` after its added copies; sorted), so a second
    fold of the same bill by a device that had not seen the first keeps events of its own;
    a join that carries nothing keeps the ids it had, and its `cancelled` event too. The server
    stores `copy_of` and reads it only for these rules. What goes with the copies (#850, proposed, text only): a line's
    discount or courtesy goes with its copy as a new discount of the join: the same kind, value
    and reason, `by` the person joining, `at` the merge's instant (also the copy's
    `changed_at.discount`), and, when that person may not discount, `authorized_by` a manager
    with a proof made for the copy's id, since a proof is bound to the line's id (section 5.7;
    an old proof on a copy is `identity_unverified`). The voided source line keeps its own
    discount. A discount on the whole order does not go: the tablet makes it come off first
    (`discount_removed`). The two orders' notes join in the target's `note` (target's first,
    then the source's, ` / ` between; its `changed_at.note` moves); a tablet refuses the join
    when the joined note would pass 500 characters (`merge_note_long`, the length of a note).
    A copy's id is its own: never one already on either order, never one used for another copy
    (`merge_copy_ids`). **Where a joined dish came from** (v0.130.0, #1621, proposed, recommended
    default): read, never stored. A copy named in a `merged_in` event's `copy_of` comes from the
    table of the bill its `dish` was first rung on: the event's `from_order_id`, followed on
    through that bill's own `copy_of` while it names the same `dish` (a chained join), at most 20
    bills; that bill's `table_id` and `table_label` (it is cancelled with the join). A join with no
    `copy_of` (before v0.81.0) copied the lines born at its instant. The first join that brings a
    known table other than the bill's own (by `table_changed` events, the table it was on at that
    instant) is the bill's join; a fold of the bill's own table, or a bill the reader does not
    hold, is none. A line rung on the bill before it comes from that table; after it, it is
    shared; a copy from the table the bill was on at that copy's join (a fold) is the bill's own
    dish and comes from the table the bill was on at its join (like a line rung before it), also
    when the fold came after it (an offline tablet's bill of the table); a changed line (`replaces_line_id`) keeps the origin of the line it changed. Instants
    compare in whole microseconds, ids in canonical form. "Por mesa de origen" puts each dish on
    its table's check (the bill's own table first, then by join), the shared ones on every check
    in equal parts (#1625: `share_check_ids` naming all of them, the dish on check 1; money rule
    9), and saves it as an ordinary `by_item` split (rule 5).
18. **Free a table opened by mistake** (#1922, proposed, recommended default (waiter
    loop r74) "liberar-mesa"). When the waiter takes off the last unsent dish of a table's bill
    nothing came of (rule 5.1.3) and set nothing else on it (no guests, no note, no table
    allergy, no discount), cancel the bill as a release in the same save: the `cancelled`
    event with `data: {cycle, released: true}`. The table's actions also offer "Liberar mesa"
    for an open table's bill with no dish left, nothing sent and no payment, guests or note
    set or not. Make a release only then: a release never takes a dish off. "Deshacer" never
    reopens it: it adds the dishes again as the waiter would, on a new bill of the table (or
    the one opened there meanwhile). A bill the server holds `sync_conflict` for a release
    over another device's dish (5.2) stays cancelled; that device tells its waiter.

### 5.4 After a push

**What follows a push.** The server writes the audit log from the difference, projects closed
orders into the sales fact tables, and emits the events that discount inventory: a sent line
consumes its recipe; a void of something not yet prepared gives it back; a void of something
prepared becomes waste. Each is idempotent per line. Because the earliest void stands, a later
push can replace a void the server already had with an earlier one: the inventory event for
that line follows the void that stands.

**Folios.** A device issues human numbers by itself: its `folio_prefix` plus a counter
(`B-0017`). A device that lost its counter can repeat one: both orders are stored and flagged
`duplicate_folio`. Fiscal folios are assigned by the server when invoicing exists.

**What the merge does not solve.**

- Clocks are the devices' own. A device whose clock is wrong can win or lose a change it
  should not; `clock_skew` tells a manager which documents it touched.
- A second version of something that never changes (a broken client) is settled by arrival,
  as said above.
- A check's label cannot be changed after the check is created.
- Cash movements are not merged at all: the first version of an id is the only one.

### 5.5 Cursors, and a device that starts in the middle of a shift

**One sequence per location.** Every change the server stores for a location gets the next
number of one sequence: a pushed order, shift or cash movement after it is merged; a catalog
row, the location or the settings when the back office changes them. Numbers are handed out
one at a time and a change is visible with its number or not at all, so no change can appear
later with a number lower than one already read. A **cursor** is a place in that sequence. It
is opaque: a device only ever sends back one the server gave it.

**Only a snapshot and a pull give a cursor.**

- A snapshot's cursor is where the location stood when the snapshot was read: the first pull
  from it misses nothing and repeats nothing of the snapshot.
- A pull answers what has a number after the cursor, oldest change first, at most `limit`
  things, and the cursor of the last thing it sent, never "now". A document that changed
  several times since the cursor arrives once, as it is now, where its last change stands.
- A device keeps the cursor of a page in the same local transaction as the changes of that
  page. If it dies in between, it asks again from the old cursor and gets the same changes:
  applying a document twice changes nothing.

**A push gives none, on purpose.** Say a push answered "pull from here", with the place after
its own changes: a device that took it would skip whatever other devices had changed since its
last pull, for good, and never receive its own documents merged. No cursor a push
could answer is safe: the place before its changes still skips the others'. So a push never
moves a device. After a push the device pulls from the cursor it already holds. That pull
brings what it pushed, merged, exactly once (this is how it learns the flags and what other
devices added to the same order), together with everything else, and its cursor moves past
all of it.

**A device that starts in the middle of a shift.** A shift does not hold its payments: they
are on the orders. So besides `open_orders` and `open_shifts` a snapshot carries:

| Field | What |
|---|---|
| `shift_orders` | Every order that is no longer open (closed or cancelled) and has a payment for one of `open_shifts`; since v0.10 (review R2-M1 of #377), also one with a payment into a closed shift of an open shift's register taken after that one's close while the open one was, or since v0.23 (#410) before it opened (its cash may be in the open shift's drawer, section 5.5 rule 3); since v0.97.0 (#1507, proposed), also every order no longer open whose `business_date` is the location's business today (`business_day_cutoff` applied), whatever shift it was paid in: a waiter's "Mi turno" counts her day, and a device keeps such an order until its business day is over. |
| `cash_movements` | Every cash movement of `open_shifts`. |
| `payment_shifts` | Since v0.10 (#380): the location's shifts that are not open and that a payment of `open_orders` or `shift_orders` names; since v0.14 (#408), also the closed shift that is the drawer of such a payment taken after its shift's close (section 5.5 rule 3: the latest opened on the register, or since v0.23, #410, with none open then, the first opened after), which no payment names; from v0.106.0 (#1489) until #1824 also the closed shift of another register that paid back a waiter's cash at the table of such an order; since #1824 (proposed) no drawer pays back cash at the table no receipt of it covers, so no such shift is carried. |

With these the device holds every payment and every cash movement of each open shift, so the
expected cash it works out (rule 14) is the server's, and it can reprint the receipt of an
order paid before it arrived. `tamal_pos_core.expected_cash_of` is that sum on the server's
side. With `payment_shifts` it also knows every shift its orders were paid into, so its own
report lists no payment into a closed shift as a stray, and decides each sale as the server
does (`tamal_pos_core.payment_shifts` is the same list). What a snapshot does not carry: an
order with no payment into a shift of the location (a courtesy, a cancelled order, an order
paid only into another location's shift), and anything else of a shift that is already closed;
the back office has those. Since v0.97.0 (#1507) such an order of the location's business today
is carried (`shift_orders`), and since TM-1844 (proposed) those of the 6 business days before it too (a device keeps
them 7 business days, so "Cuentas cerradas" finds a regular's last order; the read is the same location-scoped one by the device's
token, so no one reads more than before, only more days); only those of earlier days are not. From the snapshot's cursor on, pulls keep all of it up to date.
The known gap #1489 listed here (a register that paid back a waiter's cash at the table of an earlier day's order) is gone since
#1824 (proposed): a drawer gives back only cash at the table one of its own receipts received. One known gap stays (#1832): an open
shift whose receipt received another open shift's cash of an earlier business day's order does not get that order in the snapshot, so
if that payment is reversed the device's expected cash leaves the give-back out; the server's corte counts it.

**A device reads the server's shift report** with `GET /v1/pos/shifts/{id}/report` and its
device token: the same `ShiftReport` as `GET /v1/shifts/{id}`, for a shift of its own
location. It is what a cashier prints at the end of a shift when there is a network. **The blind count** (since v0.143.0, #1666, proposed,
recommended default "conteo-ciego"; design 08 section 6.2): while a shift is open, what its
drawer should hold (`expected_cash`, and the report it can be worked out from) is only for
someone who may reopen (`pos.reopen`), so the cashier counting the drawer never sees it before
the count. A device token names nobody, so this route answers an open shift `403` `forbidden`;
`GET /v1/shifts/{id}` answers an open shift only to a holder of `pos.reopen` (`403` to any other
reader); a counted shift is answered as before. Since v0.173.0 (#1743, proposed, "fondo-solo-reabre") the
lists follow it: `GET /v1/shifts` and the held list `GET /v1/sales/review` leave a shift still open out for
a caller without `pos.reopen` (its `opening_float`, `received` and `resolution` hold floats), so support
lists only counted shifts. The tablet shows Caja's "Efectivo en caja
ahora" and the drop sheet's figures by the same rule (`tamal_pos_core.blind_count`, the app's
`blindCount.ts`, vectors `packages/api-contracts/vectors/blind_count.json`). **A drop's amount**
(since v0.145.1, #1669, proposed, recommended default "retiro-contado"): "Todo menos fondo" is
offered only to who may see the drawer, and while the shift is open the amount of a drop to the
safe someone else made in a drawer (and of each correction of it) is only for a holder of
`pos.reopen`; her own drop she always sees (`tamal_pos_core.blind_count.may_see_drop_amount` and
`hidden_drop_amounts`, the app's `maySeeDropAmount` and `hiddenDropAmounts`, vectors
`blind_drop.json`). No route lists cash movements to a POS person today; one that does applies
it. The tablet still
holds every document the figure is summed from (the snapshot and pulls send them so it can
work offline), so the rule hides the figure from a cashier's screen, not from someone who
reads the tablet's own storage. Without a network the device prints its own sum (`tamal_pos_core.shift_report`, with `open_shifts` and
`payment_shifts` as its `shifts`), which the fields above make the same for every order with a
payment into a shift of the location. An order with none, closed or cancelled on another device
before this one's snapshot, is not in it (see below), so the device's own sum can lack it and
its stray payment; the server's report has them.

**A past corte, read again** (#2000, proposed, recommended default (waiter loop r101)
"cortes-anteriores"). Caja's "Ver cortes anteriores" lists the closed shifts of the last 7
business days with `GET /v1/closed-shifts` (`location_id`, `start` and `end` business dates, pages
of at most 20 by id) and opens one with `GET /v1/closed-shifts/{id}` (its `ShiftReport`), through
the PIN session's token. Each row is a `ClosedShift`: the shift, its `cashier_name` and the
corte's `expected_cash`, `counted_cash` and `difference` as the server works them out, so a row
says what the corte it opens says. Both routes need `pos.shift`. A caller who also holds
`reports.read` reads every closed shift of their locations (a PIN session: its device's); anyone
else only the shifts they opened (`opened_by`: a PIN session's person, or the staff row an
account is linked to, `staff.user_id`). An open shift is never listed or read here: its drawer
stays `pos.reopen`'s (the blind count above, `GET /v1/shifts/{id}`). A `location_id` of another
location, or a shift of another location, not closed, or (without `reports.read`) opened by
someone else, answers `404`. The rule is `tamal_pos_core.past_cortes`.

**Which shift a sale counts in** (since v0.9, #358; v0.10, #377 to #380). An order can be paid in two shifts: half
in the afternoon drawer, the rest in the night drawer. Its sale counts in one shift report
only, so the day's shift reports add up to the day's sales, and its money stays in each drawer
that took it:

0. **When it is decided** (since v0.10, #377). An order's sale is decided at its **first end**:
   its earliest `closed` or `cancelled` event (then the lowest id), at that event's `at` and
   on its device; with no such event, `closed_at` or `cancelled_at` and the order's
   `device_id`. An order that never ended (open, never closed) is in no shift's sale yet,
   whatever it was paid: its payments are money of their shifts (`paid_not_in_sales`). A
   reopen, a refund or a payment after the first end never moves the sale to another shift.
1. **The sale** of an order (it is a ticket of `orders_closed`, `orders_cancelled` or
   `orders_reopened`; its `net_sales`, `tax`, `discounts` and `courtesies`; its voids) counts
   in the shift of its **closing payment**: of its payments into a shift of its location taken
   by its first end, the latest (`created_at`, then the highest id) that was not reversed by
   then, else the latest of them. If none was taken by then, a payment stamped later is taken
   to be a device clock behind only when no `reopened` event came between: of those stamped
   before the first reopen after the first end (all of them with no reopen). With none, the
   order first ended unpaid and rule 2 applies: a cancelled order or a whole courtesy that is
   reopened and paid in another shift stays where it first ended, and the payment is listed
   there (rule 6). A payment that names no shift of the location (rule 5) is never the closing
   payment (#379). An order merged into another with no live line and no live payment is no
   ticket (#337); since v0.21.1 (#472) the server's report also counts as no ticket and no sale
   a merged-away order a manager cleared with no line of its own left (they count in the other
   order, section 5.9), as the day's sales do: its payments stay in the money (rule 3) and in
   `paid_not_in_sales`. A tablet's own sum knows no clearance and counts it. Since #1922
   (proposed, recommended default (waiter loop r74)) a table released with nothing on it
   is no ticket either, on the server and the tablet alike: an order cancelled by releases only
   (section 5.1 rule 3), with no line not voided and not replaced, no line ever sent, no `sent`
   event and no payment at all (`tamal_pos_core.release.released_to_nothing`; vectors
   `table_release.json` `expect.ticket`). A dish put on the wrong table and taken back is no
   cancel for "Cuentas canceladas"; anything another device added, sent or charged makes it a
   ticket again. The server's sales facts still write it as a cancelled ticket (the back
   office's daily cancellations count it) until #1940 lets the sales gaps skip it.
2. **An order with no payment into a shift of its location** (a whole courtesy; a cancelled
   order, with or without voids; an order paid only into another location's shift or an
   unknown one, #379) counts in the shift of its location that was open at its first end: the
   one opened on the device that ended it, else one of the order's own business date (#378),
   else the one opened first, then the lowest id; only a shift whose business date is at most
   one day from the order's, before or after it (#378: a shift left open for days takes no
   order of today). With no such shift it is in no shift report, and the order list has it.
3. **The money** stays per payment: `tips`, `by_method` and `expected_cash` are the payments
   that name the shift, whatever shift their order's sale is in: the live ones, and (since
   v0.10) the ones reversed after the shift's close, because they were in the drawer the
   cashier counted. **A drawer stays its shift's until the next shift opens on that
   register** (since v0.10, review R2-M1 of #377). A payment that names a shift and was taken
   after its `close.at` (the `shift_closed` case of section 5.2: a waiter tablet that has not
   pulled the close yet, or the register itself after another tablet's earlier close) went
   into the register's drawer, so it is money of the shift of the location opened on the
   named shift's register (`Shift.device_id`), of a business date from the named shift's to
   two open days after it (#385: the reads look no further, so no two reports count it;
   open days since v0.19, #410: the days strictly between count unless their ISO weekday is in
   the location's `closed_weekdays`, and the next shift's own day always counts, so with no
   closed days it is two calendar days, and at most 14 calendar days whatever the closed days;
   `tamal_pos_core.shifts.in_drawer_reach`. A tablet uses its snapshot's or last pulled
   `location.closed_weekdays`. Example: Saturday's shift closes, the location is closed Sunday
   to Tuesday, and on Wednesday a waiter tablet takes 200.00 cash into Saturday's shift while
   Wednesday's shift is open: the cash is Wednesday's), and
   open then (`opened_at <= created_at`, and no close or `close.at >= created_at`); of
   those, the latest opened, then the lowest id. With none open then, since v0.23 (ERMO's
   answer to #410, 2026-12-10, for a closed day; on an open day with no shift open, as after
   a count on the same night, proposed) it is money of the first such shift opened after it was taken
   (`opened_at > created_at`; the earliest opened, then the lowest id): the cash waits with
   the waiter and is handed in to that drawer. Example: Saturday's shift closes, the location
   is closed Sunday to Tuesday, and on Sunday a waiter takes 200.00 cash into Saturday's
   shift; until Wednesday's shift opens it is Saturday's (a drawer stays its shift's until the
   next shift opens), and from then on it is Wednesday's, so Saturday's cashier is not 200.00
   short. With neither, it stays money of the closed shift. Either way it is listed: the
   closed shift's
   `after_close` has it (`paid`, with `drawer_shift_id` saying whose money it is), and the
   next shift's `paid_into_closed` has it. When it stays in the closed shift, that shift's
   difference changes by exactly that listed row, and a recount after it has it too. One taken
   after the close and reversed is in no money, except one that went into the drawer of the
   register's next shift (open when the payment was taken, or since v0.23 opened after it)
   and was reversed after that shift's close: it stays in that drawer's money, because its
   cashier counted that cash, as
   rule 3 keeps any refund after a close. With no next shift, the drawer is the closed
   shift, which cannot have counted a payment taken after its close: in no money.
   `tamal_pos_core.drawer_of` is the rule, and both the server and a tablet sum with it. So
   every peso of live cash taken into a shift of the location is in exactly one drawer's
   expected cash: the day's expected cash over its shifts is their floats, that cash (amount
   and tip) and their cash movements.
4. **What reconciles them.** `paid_not_in_sales` is what the shift took for sales that are not
   in its `net_sales` (closed in another shift, still open, or cancelled); `sales_paid_elsewhere`
   is what other shifts, or payments into no shift of the location, or (since v0.10) its own
   payments taken after its close that the register's next shift holds (rule 3), took for the
   sales in its `net_sales`. When every order is paid exactly, `net_sales - sales_paid_elsewhere +
   paid_not_in_sales` is the sum of `by_method.amount`.
   Since v0.205.0 (#1822, proposed, recommended default "mesas-abiertas"): `paid_on_open_orders`
   is the part of `paid_not_in_sales` whose order was open at the corte's cut (the shift's close,
   or now while it is open): opened by then, not merged into another, and its latest `closed`,
   `cancelled` or `reopened` event by then (by instant to the millisecond, then id) is a reopen,
   or it has none and had not ended by then; while the shift is open, `status` open. The corte
   prints it "Cobros a cuenta de mesas abiertas" and the rest "Cobros de ventas de otros cortes".
   `open_orders` lists those orders of the location (`OpenOrder`: `channel`, `table_label`,
   `name`, `total` now, `paid` live at the cut, `due` = `total - paid`, never below 0), by
   `opened_at` then id, at most 50 with the biggest `due` kept; `open_orders_count` and
   `open_orders_due` count every one. In no money. Which tables a closed shift lists and what
   they had paid do not move when a later shift closes a table; a row's `total` (so its `due`)
   is the order's now, and an order merged into another after the cut leaves the list (#1828:
   both as at the cut). The cut and the orders' times are the devices' own stamps: a
   clock that is off can put a table on the other side of the cut, which moves money between
   the two "Cobros" lines and the list, never a sum of the drawer. `tamal_pos_core.open_orders` is the rule; the tablet's
   `corteOpenOrders.ts` sums the same on the shared vectors. The printed corte (screen and paper,
   one function) shows "Mesas abiertas: n · $X pendientes" first, "Venta neta (con IVA)" as
   `net_sales - dish_refunds` (with both parts under it when there is a refund) and, when a sale
   and the money differ, "CUADRE DE COBROS": venta neta + `paid_on_open_orders` + the rest of
   `paid_not_in_sales` - `sales_paid_elsewhere` + `tips` - `dish_refund_tips` = "Total cobrado
   neto" (the sum of `by_method.amount` + `tips` - `dish_refunds` - `dish_refund_tips`); what does
   not meet prints as "Diferencia por revisar".
5. **A payment that names no shift of the location** (another location's shift, or an id no
   shift has, #292) is in no number of any report. Its live payments are listed, by
   `created_at`, in `stray_payments` of every report of the order's location's shifts of the
   order's business date.
6. **After the close** (since v0.10, #377). A closed shift's report lists, by `at`, in
   `after_close`, what changed after its `close.at`: of an order whose sale is its own, a
   first end by `closed` after the close (`closed`: a sale paid by the count and closed after
   it), a reopen, cancel or kitchen void (`reopened`, `cancelled`, `voided`), and a payment
   into any shift taken after the close (`paid`); a payment of its own taken after the close
   (`paid`, the `shift_closed` case of section 5.2; `drawer_shift_id` is the shift whose money
   holds it by rule 3); a payment in its drawer reversed after the close (`refunded`: kept in
   its money by rule 3 when it was taken by the close), and since v0.23 (#410) a payment of
   its own taken after the close and reversed before its drawer, a shift opened after it,
   opened (`refunded`: the cash never reached that drawer, in no money). A shift's
   `paid_into_closed` lists,
   by `at`, the payments in its money that name an earlier shift of its register (rule 3),
   open or closed.
7. **Long lists** (since v0.12, #384). `stray_payments`, `after_close` and `paid_into_closed`
   each list at most 50 rows (`SHIFT_REPORT_LIST_MAX`), still in the list's own order, so a
   tablet that keeps pushing payments into a closed shift or into no shift of the location
   grows neither the answer nor the printed receipt. A device sets every row's time, so the
   rows kept are not the earliest. In `after_close` the rows that touch the cash the drawer
   counted come first: a refund of a cash payment in its money, and a cancel, reopen or kitchen
   void of an order with such cash. A device can fake those only by adding that cash to the
   expected cash, which the difference then shows; free floods (late payments, each refunded
   or not, card payments, or orders with no payment) never push them out. Within those and
   within the rest, the kinds take turns: the biggest `cancelled`, `reopened`, `voided`,
   `refunded`, `paid` and `closed` row (by the counted cash it touches, else its `amount`),
   then the second biggest of each, and so on; so hiding a row about counted cash costs at
   least as much cash as that row touches. One order gives its counted cash to its latest
   `cancelled`, latest `reopened` and latest `voided` row only (since v0.13, #418); its older
   rows rank with the rest, so cancelling and reopening one order many times costs that cash
   once. A cash movement pushed into a closed shift after its count raises `shift_closed`
   (section 5.2) and stays a line of its own in `cash_movements`. In the
   other two lists, the biggest amounts (`amount`, plus `tip` for a stray). Ties go to the
   earliest. `stray_payments_omitted`,
   `after_close_omitted` and `paid_into_closed_omitted` count the rows left out (0 when none
   are). Every number of the report still counts every payment, listed or not. A tablet that
   prints its own report applies the same cap and says how many rows it left out.
   A stray costs a device nothing, so 50 fake big ones can push a real one out of the list.
   Since v0.26 (#416, proposed) `GET /v1/shifts/{id}/stray-payments` lists every one, a page
   at a time (`limit` up to 200, default 50; pass `next_cursor` back as `cursor`), in the order
   the report keeps them: the biggest `amount` + `tip` first, then the earliest `created_at`,
   then the payment id. Its first page of 50 is the report's list; the next pages hold the
   ones it left out. The cursor is the last row's place in that order, so a stray that arrives
   between two reads never repeats a row (one that ranks before the cursor is on a fresh first
   page). It needs `sales.review` (an owner, admin or manager, with their own account: never a
   PIN session) and the shift's location among the caller's (`404` else); a malformed cursor
   is `422` (the cursor is not signed: a well-formed one only moves where the page starts). The
   receipt and the report stay capped. The real server reads the stored payments directly; a
   stored document the report skips because it no longer fits the contract (logged) still has
   its strays here, so only then can page 1 differ from the report's list.
8. **A sale that moved after the count** (since v0.17, #383 cases 2 and 3; ERMO's decision of
   2026-12-10, "Show a moved line"). Documents reach the server in any order, so a fact it
   stores after a shift's close can move a sale the shift counted: a payment from a tablet that
   was offline (the order had none, so rule 2 sent it to the shift open where it ended; now
   rule 1 decides), a shift the server did not have (a payment into it read as a stray, rule 5,
   and decides once the shift arrives), or an end from a tablet whose clock is behind (it
   becomes the first end, rule 0, so another shift may be open then). The sale moves to the
   shift the rules give, and the counted shift's report lists it in `moved_sales`: what the
   server had when it first stored the shift's close, against what it has now. A row is a sale
   that counted in this shift then and in another shift, or none, now (`to_shift_id`), or one
   that counted in another shift, or none, then and here now (`from_shift_id`; none: it ended
   where no shift was open and a payment into this shift came later, or the server had no end
   of it at the count); `other_cashier_id` is who opened the other shift, named in
   `staff_names`. A sale the server had no end of at the count was in no report then: it is
   listed only when it counts here now and first ended by the close (an offline tablet's sale
   pushed after the count); one that first ended after the close is `after_close`'s `closed`
   or `cancelled` instead, and one that counts elsewhere never left this shift. `amount` is
   the order's `totals.total` when
   it is closed, else 0. The numbers above count the sale where it is now; no money moves (its
   payments stay in the drawers that took them, rule 3), so the counted cash and the
   difference never change. A printed or shown report says each row in Spanish, with its
   folio (wording proposed, not yet approved): "Venta de $50 movida al turno de Beto" (it
   left), "Venta de $50 movida desde el turno de Beto" (it came in), "Venta de $50 movida:
   ya no cuenta en ningún turno" (no shift now), "Venta de $50 movida a este turno" (came in
   from no shift). An end that is only `closed_at` or `cancelled_at` (no `closed` or
   `cancelled` event) counts as known at the count when the server had first stored either of
   them by then (since v0.22.2, #466: `pos_order.end_received_at`), taken as the server had
   them then: the order's status, `closed_at` and `cancelled_at` as last stored by the count
   (since v0.24.1, #476: `pos_order.end_history`; before it, as they are now). The list is
   empty while the shift is open, and in a tablet's own sum, which has nothing the server
   received after the count. At most 50 rows (rule 7), the biggest `amount` first, then the
   earliest, listed by when each order first ended; `moved_sales_omitted` counts the rest.
   The server takes "when it first stored" from its database clock: `pos_shift.close_received_at`
   for the close, and `created_at` of each payment, order event and shift.

**A closed shift's report is what its cashier counted.** It does not change when another
shift closes, reopens or refunds an order it took a partial payment for: that sale was never
its own (rule 0), and its money stays as counted (rule 3). An order whose sale is its own may
still be reopened and changed later: the sale stays in it and follows the order, as the sales
facts do (`docs/decisions/pos-sync.md`, open question "A late void or reversal changes a past
day's sales"), and `after_close` says so. A sale that moves to another shift after the count
(a payment, a shift or an end the server got later) is listed in `moved_sales` (rule 8, since
v0.17), so it never changes silently, but for the limits of section 8 ("A sale that moves
after the count"). An order that first
ended unpaid (cancelled, or a whole courtesy) and is reopened and paid in another shift keeps
its sale here and its cash in the drawer that took it (rules 1 and 3). Where a refund's cash
left is not known: a reversal names no shift (section 8). A payment that names it and was
taken after its close is in the register's next drawer, or, with none, in its own money and
listed (rule 3). The proven models: Soft Restaurant counts
a check in the turn of the station where it is charged, counts reopens in the cut ("la cantidad
de reaperturas son archivadas y reflejadas en el corte") and can refuse to cancel a check of a
closed turn; Toast counts a check's sales once on its own day, shows a payment taken another
day as "paid in" money, not sales (rule 4), and a refund only "on the day of the refund"
(`docs/decisions/pos-sync.md`, "A closed shift's report is what its cashier counted").

**The day reconciles.** Every closed order of the location counts in exactly one report, or
in none when no shift of the location was open within a day of it (rule 2). So the location's
shift reports plus the sales rule 2 leaves out are its sales facts, but for the two documented
differences of section 5.9: a held order (its facts stay at their last clean version, the
report reads it as it is now) and an order before the Tamal start date (no facts). A shift of
one business date may hold a sale of the day before or after it (rule 2), so the sum is over
the orders' business dates, not the shifts'.

**What the endpoints do with the database.** The tables and their functions are in
`02-data-model.md` section 3; this is the part a contract reader needs, and the two documents
say the same thing.

- **Push: lock first.** One transaction per push. Its first statement is `select
  app.lock_sync(tenant, location)`, so two pushes of one location run one after the other,
  with their read, merge and write of the same order. Then PIN sessions, shifts, orders and
  cash movements are read, merged with `tamal_pos_core` and written.
- **The database assigns the sequence.** The endpoint sends nothing for `change_seq`: a
  trigger takes the next number of the location in the statement that writes the row, and
  ignores a number a writer brings. The endpoint does not write a document the merge left
  `unchanged`: every write takes a number, and every device would pull the document again.
- **Pull and snapshot: read the head first.** `app.sync_head(tenant, location)` is the last
  committed number. A pull answers only what has a number above the cursor and up to that
  head, oldest first, and its cursor is the number of the last thing it sent. A snapshot
  reads the head, then the data, and answers the head as its cursor; or it does both in one
  read-only `repeatable read` transaction. Either way a change that commits in the middle
  waits for the next pull instead of being skipped. Before reading, both record the day
  (`app.record_sync_day`): a menu item whose price or recipe starts or ends with no write is
  pulled again from the day it changes, so a device keeps no old price past midnight.
- **Catalog changes** (menu, modifiers, floor, stations, staff), the location and the settings
  are recorded by triggers, whoever writes them. Something archived, deleted or moved away
  from the location arrives in `deleted_ids`.
- **Blank text.** The POS documents and the pairing models (since v0.7) refuse it in the
  models. The other models (staff, floor, menu, modifiers) still accept a name of spaces,
  which the database refuses: an endpoint answers that as `422`, never `500`.
- **A PIN session** is stored once, with the flags it got when it arrived, and takes no
  sequence number: no device ever pulls one.
- **A guest who left without paying** (since TM-1994, #1994, proposed, recommended default
  "fuga-gerente", waiter loop r98): "Se fue sin pagar" closes an open bill that owes money with
  a manager's PIN. The device writes status `closed`, `closed_at`, a `closed` event (so the sale
  ends and counts in a shift as any close) and a `walked_out` event at the same instant, `data`
  `{cycle, amount}` (the `reopen_count`, and the bill's `totals.due` on the device), optional
  `note`. Nothing is rewritten: the payments taken stay as collected. A walkout counts
  (`tamal_pos_core.walkout.standing_walkout`) on a bill stored closed that still owes, when it is
  of the current cycle, has an `authorized_by`, and the server did not mark it `unproven` (or a
  manager vouched for it) and a `data.amount` that is a whole number above 0; the earliest by
  (`at`, id) stands. Its amount is the bill's `totals.due`, up to that `data.amount` (what the
  manager's proof signed: a dish, a reversal or a payment held back after it never leaves the
  sales); the sale is `totals.total` less it (`sale_total`), and its IVA less the share of
  IVA in it (`sale_tax`, `tax * amount / total`, rounded once half up). The corte's `net_sales`
  and `tax`, `moved_sales`, `GET /v1/reports/sales` (every row and the total) and each waiter's
  sales (`waiter_sales`) read the sale; the corte lists each walkout (`walkouts_count`,
  `walkouts_amount`, `walkout_items`: folio, table, the waiter who held the table at the close,
  the manager, the amount, what was paid, the note) and the day's total counts them apart
  (`SalesRow.walkouts_count`, `walkouts_amount`). The dishes stay cooked: no void, no waste, no
  stock back. Nothing is charged or deducted from the waiter: the waiter is named for the
  manager's information only. Its `authorized_by` needs `pos.void`, every time, and its proof is
  its own message, `pin.walkout_authorization_message` (v4: the event, its `at`, the order,
  `data.cycle` and `data.amount`), so a proof made for one amount never passes for a bigger one
  and a cancel's or the v3 event proof never checks; its `by` needs `pos.sell`. One with no `authorized_by`
  holding `pos.void`, or whose proof does not check, is stored and marked `unproven`
  (`permission_missing` or `identity_unverified`) and counts for nothing, so the bill reads closed
  with money due (`sync_conflict`) and its whole total stays a sale. A bill whose `due` differs
  from its standing walkout's `data.amount` (a dish or a payment another tablet added after it)
  is `sync_conflict`; the walkout amount stays at most what it signed. The client must: offer it
  only on an open bill that owes money with something sent or paid, no dish left unsent or "En
  espera" (those are sent or taken off first: an unsent dish was never cooked), and no guest
  paying by QR; write `data.amount` = the bill's `totals.due`; and ask a manager's PIN every time.
- **A dish refunded on a closed bill** (since v0.151.0, #1679, proposed, recommended default
  "devolver-platillo"): a `dish_refunded` event (`DishRefundData`), added by id; the bill, its
  lines and its payments are never rewritten. Its amount is each dish's line `amounts.net` shared
  by unit (`money.split_evenly`, the leftover centavos to the first units), in the order of the
  line's refunds by (`at`, id); a dish sold by weight is refunded whole. Read from the merged
  document (`tamal_pos_core.dish_refund.standing_refunds`), a refund that names a dish voided or
  not on the bill, more of a dish than its earlier refunds left, a reversed or unknown payment,
  more than is left on its payment (amount and tip less its earlier refunds), part of the tip, or
  an `amount` the rule does not give, is over: stored, counted as given, and the order is
  `sync_conflict`. Its `authorized_by` needs `pos.void` and its proof is an event proof (5.7) of
  `data.cycle`. The client must: offer it only on a closed bill, name its own open shift, write
  the rule's amount, and give the tip back whole or not at all.
  Since v0.165.0 (#1689, proposed) the proof is its own message,
  `pin.dish_refund_authorization_message` (v4: the event, its `at`, the order, `data.cycle`, the
  payment, the drawer, the amount, the tip, the dishes as `line_id:qty` with each quantity in its
  shortest form, and the `reason_code` or `-`), so a proof made for one refund never passes for
  another; one that does not check marks the event `unproven` (`identity_unverified`), and so does
  a missing `authorized_by` or one without `pos.void` when it arrived; the corte row of a marked
  refund says `unverified` (printed "revisar"), and it still counts as given. A refund whose
  `data.shift_id` is no shift of the order's location the server holds or the push brings is
  `sync_conflict`, worked out again on every push of the order.
  Since v0.211.0 (#1851, proposed, recommended default "devolver-toda"): **"Devolver toda la
  cuenta"** writes one `dish_refunded` per payment with money left, all with the same
  `data.whole_bill_id`, the same `items` (every unit not yet given back, less the units a courtesy
  freed; a weighed line whole if untouched; a line worth $0.00 left out) and the same `at`; each
  part gives back its own payment's share of the dishes' worth (the payments in the order they
  were taken, each up to what is left on it after its whole tip) and its whole tip unless it
  already went back (`tamal_pos_core.whole_bill.plan`). The rule reads the parts as one refund
  where the first falls by (`at`, id): the dishes are taken once, each part's money is checked
  on its own payment, the parts' `amount`s add up to the dishes' worth, the parts name the same
  dishes; if one part is over, all are, and none of the dishes is taken. So a whole-bill refund
  racing a dish refund from another device ends the same in any order: the later one by (`at`,
  id) is over (stored, counted as given, `sync_conflict`), and nothing more is offered. Each
  part's proof is the v4 message with the `whole_bill_id` on one more line. A tablet before app
  0.36.0 cannot read a part (unknown key), so the minimum app is 0.36.0. Shared vectors:
  `dish_refund.json` (the parts in `cases`, the plan in `whole_bills`), `dish_refund_pin.json`.

### 5.6 What a printed ticket needs

Everything a ticket prints is on the document, or in the snapshot: no template looks
something up or works something out.

| Ticket | Where it comes from |
|---|---|
| The first line of a bill or a receipt | `Location.receipt.trade_name`; the location's name when there is none |
| Legal name, RFC, tax regime, address, phone, footer | `Location.receipt` (`tax_regime` is the SAT code, see below) |
| The amount before discounts | `Totals.gross`, of the order or of the check |
| The dish on a kitchen ticket | `OrderLine.short_name`, copied from `MenuItem.short_name` (up to 24 characters) when the line was sold; `name` when there is none |
| A dish's allergy on a kitchen ticket (since v0.109.0, #1547) | `OrderLine.allergy`: the allergens by their Spanish names, "otra" when `other` (the note says which), printed inverted under the dish, and a banner "ALERGIA" at the top of a ticket with one |
| Suggested tips on a bill | Money rule 16, with `PosSettings.tip_presets_pct` |
| The place and the people on a shift report | `ShiftReport.location_name` and `ShiftReport.staff_names` (staff id to name, for who opened and closed the shift and who recorded and authorized each cash movement; since v0.50.0 also who gave and who allowed each listed courtesy) |

**QR payments in review on the corte** (since v0.53.0, #950, proposed). A `qr` payment a device made
sits on an order marked `device_qr_fact` (section 5.10) and is not money the provider holds. The corte
leaves every `qr` payment of such an order out of `by_method`, `tips`, `expected_cash`,
`paid_not_in_sales` and `sales_paid_elsewhere`, and lists it apart in `ShiftReport.qr_in_review`
(`order_id`, `folio`, `payment_id`, `amount`, `tip`, `created_by`, `created_at`; `created_by` is named in
`staff_names`): by `created_at` to the millisecond, then the payment's id; at most 50 (the biggest `amount` + `tip`
kept, the earlier of equal ones), with `qr_in_review_omitted` for the rest and `qr_in_review_amount` for the
`amount` of every one. The order's sale still counts (a sale that happened is never refused), and its other
payments (cash, card) are what they say. A payment in review is looked for among all of the location's
orders, so one that names a shift the location does not have is in no money either (it also shows in
`stray_payments`); it is never a `paid` or `refunded` row of `after_close` nor a row of
`paid_into_closed`. The mark is on the order and the server never clears it, so a server-made `qr`
payment of a marked order stays in review too (follow-up #954). `created_by` is what the device wrote; since v0.54.0 (#954) `device_id` says which device wrote it, and
`qr_in_review_tips` totals the tips of every payment in review, listed or not (the paper prints
"Propinas en revisión" when it is above zero).
A tablet works it out by the same rules
(`vectors/shift_report.json`, case `qr_in_review`) and the paper prints the list under the methods.

**Courtesies on the corte** (since v0.50.0, #847, proposed). `ShiftReport.courtesy_items` lists each
courtesy that `courtesies` counts (a live line of a closed ticket of the shift's sales whose discount is a
courtesy), with the dish, its `amount`, the `reason_code`, who gave it (`by`) and who allowed it
(`authorized_by`), both named in `staff_names`: by `at` to the millisecond, then the line's id; at most 50
(the biggest `amount` kept, the earlier of equal ones), and `courtesy_items_omitted` counts the rest.
`courtesies` still sums every one. A tablet works it out by the same rules
(`vectors/shift_report.json`, case `courtesy_flood`); the paper prints a person the report cannot name as `?`.
Since v0.181.0 (#1744, proposed) a courtesy on some of a line's units (`Discount.qty`) is a courtesy too:
its row's `qty` is the units freed and its `amount` the courtesy's own money (without the line's share of
an order discount), and `courtesies` sums those (case `courtesy_units`). A dish refund (`dish_refunded`)
on such a line takes the units paid for first and shares the line's net among them; the freed units give
back nothing (`vectors/dish_refund.json`). #1750 (proposed): a refund that names a freed unit (one past the
units paid for, or any unit of a line freed whole) is over: stored, never refused, the order flagged
`sync_conflict`, its corte row marked `over`, and the rule gives the freed unit nothing; a tablet never
offers it. Unless it is over for another reason too, it still uses up the units paid for it covers, so they are
never given back twice.

**Discounts on the corte** (since TM-1800, #1800, proposed, "descuentos-en-corte"). `discounts` counts
every discount of the shift's closed tickets, the courtesies included. `ShiftReport.discount_items` lists
each one that is not a dish's courtesy: a percent or amount off a live line (its own part, money rule 4)
and the whole bill's discount (what it shared out over the live lines: their `amounts.discount` less their
own parts), with the folio, the order's `table_label`, the dish or none, the kind and percent, the
`amount`, the `reason_code`, who gave it and who allowed it (named in `staff_names`) and `at`; by `at` to
the millisecond, then the order's id, then the line's (the whole bill's first); at most 50, the biggest
kept, `discount_items_omitted` counting the rest. `discount_reasons` and `courtesy_reasons` sum every
row, listed or not, by reason, the biggest first, then the code: `discount_reasons` plus `courtesies` add
up to `discounts`, and `courtesy_reasons` to `courtesies`, to the centavo. `CourtesyItem.table_label` names
the table too. A tablet works it out by the same rules (case `corte_discounts`). Who reads them is the
report's own rule (the blind count, #1666).

**A discount taken off** (since v0.50.0, #847, proposed) leaves a trail too: a device that removes a
line's or the order's discount or courtesy adds an `OrderEvent` of kind `discount_removed`, with `by`
(who took it off), `at` (the removal's own clock, the one `changed_at.discount` takes) and `data`:
`line_id` (the line's; left out for the order's), `kind`, `percent` or `amount` (the one the discount
had) and `reason_code` of what was taken off. It needs no permission (taking a discount off only
raises the price) and is added like any event.

**Dishes ready** (since v0.76.0, TM-1407, proposed): a kitchen or bar screen ("Cocina") that taps
"Listo" on a sent ticket adds an `OrderEvent` of kind `kitchen_ready` with `by`, `at` and `data`:
`station_id` and `line_ids` (the lines of that ticket). It is added like any event (union by id, on
an order in any status), so every Cocina screen of the location agrees once they
sync. A line is ready when some `kitchen_ready` event names it; nothing un-readies a line (since
v0.138.0, #1658: but a `kitchen_recalled` naming that event takes it back; see "A 'Listo' taken back").
Since v0.80.0 (TM-1441, proposed) its `by` needs `pos.kitchen` (the kitchen role, the waiter, the
cashier, the manager, the admin and the owner hold it; support does not): without it the order is
stored and flagged `permission_missing`, never refused. The kitchen role holds no `pos.sell`, so a
cook's own PIN opens Cocina and takes no order; a sale action under it is flagged as before.

**An allergy for the whole table** (since v0.222.0, #1775, proposed, recommended default, waiter loop
r39). "Alergia en la mesa" from the order's header adds an `OrderEvent` of kind `table_allergy`: `data`
`{allergens}` (codes of `Allergen`; a code a newer device wrote is kept as written) and `note`, what
"Otra" is, as typed (comma-separated words; masked like any note, #867). Its `by` needs `pos.sell`:
stored and flagged `permission_missing` without it, never refused. It is added like any event (union by
id) and nothing takes one off: the table's allergy is every such event of the order put together
(`tamal_pos_core.table_allergy`: allergens in `Allergen` order then unknown codes, words once each case
aside, events by instant to the millisecond then id; the tablets read the same vectors,
`packages/pos-core/tests/vectors/table_allergy.json`), each one counting, a flagged or `unproven` one
included. Every dish of the order, sent before the mark or after and a remake, shows it on Cocina and on
the kitchen paper. On such an order an `allergy_checked` also lists `data.table_allergy_ids`, the marks the
cook saw, and checks a line only when it names every `table_allergy` of the order (any case of a canonical
id), so a later mark reads unchecked again in any order of arrival. Joining a bill into another adds one
`table_allergy` on the bill that stays with the marks of the one that goes. Since the same version a
dish's `other` with a note is shown by its note in the kitchen bar ("ALERGIA: CACAHUATE").

**A dish's allergy, and the kitchen's "Revisado"** (since v0.109.0, #1547, proposed, recommended
default). A waiter who marks a dish "Alergia" sets `OrderLine.allergy` (`allergens`, from the dish's own
list in the fixed `Allergen` set, once each in that order; `other`: one the list does not have, which the
line's `note` names). It is part of what the line is, set once with it and fixed like the note: a later push
of the same line never changes it, and a dish nobody sent yet is changed by a line that replaces it. A
Cocina screen that taps "Revisado" on a ticket with such a dish adds an `OrderEvent` of kind
`allergy_checked` with `by`, `at` and `data`: `station_id` and `line_ids` (the ticket's dishes with an
allergy). It is added like any event (union by id), so every device ends with the same events in any order
of arrival; a line is checked from the earliest such event that names it (set once:
`tamal_pos_core.allergy_checked_at`) and nothing un-checks it. Its `by` needs `pos.kitchen`, like "Listo":
without it the order is stored and flagged `permission_missing`, never refused.
Since #1571 (proposed, recommended default; no field changes, no migration, the same contract version):
the device reads the staff list the server sends it (`PosStaff.permissions`; a person the server
deactivates or moves leaves the list). A "Revisado" counts only when its `by` is on the list with
`pos.kitchen`: one by anybody else, or by a person the list does not have (a forged id, or a cook who left:
the waiter sees the dish unchecked again), still syncs and is stored as is, but no screen reads the dish as
checked, and `tamal_pos_core.allergy_checked_at`, given the same list, does not count it either. A "Listo"
counts unless the list shows its `by` without `pos.kitchen`, so a cook who left in the shift does not bring
done tickets back (a ticket such a "Listo" cleared leaves Cocina even with its allergy unchecked).
Since v0.117.0 (#1575, #1573, proposed, recommended default): the server answers for each event's person.
When a push brings an event the server has not seen, it checks that its `by` had a PIN session on the
device that pushed it (and the proof of its `authorized_by`, section 5.7). One that fails is stored, never
refused, the order is flagged `identity_unverified` as before, and that event carries `unproven: true`.
`OrderEvent.unproven` is the server's, like `flags`: a device never sets it and what a push brings is
ignored; it is set once when the event first arrives and never changes, so every device ends with the same
marks in any order of arrival. A device counts no "Revisado" and no "Listo" marked so, whoever it names: a
modified tablet passing a real cook's id clears no ticket and checks no dish (Cocina, the waiter's order and
the floor tile's "Lista para servir" alike; `tamal_pos_core.allergy_checked_at` skips it too). An event the
device made and the server has not answered yet carries no mark and counts. The floor tile reads a "Listo"
with the same rule as Cocina (the staff list and the mark). An event stored before v0.117.0 carries false.
Since v0.121.0 (#1580, proposed, recommended default): the mark never changes, but a manager can vouch for
the event. A Cocina ticket says which of its "Listo" or "Revisado" the server could not prove ("Listo de
Chuy sin comprobar"); "Confirmar" asks a manager's PIN, every time, and adds an `OrderEvent` of kind
`event_vouched`: `by` the person at the screen, `authorized_by` the manager with the proof of the PIN
(section 5.7: the event message, which signs the kind, the order and `data.cycle`, the order's
`reopen_count`), and `data.event_id` the marked event of the same order. It is added like any event (union
by id). It counts when the server did not mark it: the server marks it, as any event, when it cannot prove
its people, and also when its `authorized_by` is missing or did not hold `pos.void` when it arrived (the
order is flagged `permission_missing` too). A `kitchen_ready`, `allergy_checked` or `served` that is marked
counts again once such a vouch names it, everywhere the mark is read (and in
`tamal_pos_core.allergy_checked_at` and `served_at`); the marked event itself keeps `unproven: true`. The
answer is the same in any order of arrival, the vouch before the event included. A `served` the server
marked counts nowhere until vouched, like a marked "Listo" (the app offers a vouch only on Cocina's "Listo"
and "Revisado"; the waiter taps "Lista para servir" again). The cook can also tap "Listo" or "Revisado"
again with her own PIN. `data.event_id` counts only in the id's canonical form (lowercase, with hyphens,
as a device writes it), so the server and every tablet read the same vouch.

**A "Listo" taken back, "Volver a cocina"** (since v0.138.0, #1658, proposed, recommended default,
waiter loop r20). Cocina's "Listas" lists the station's tickets marked "Listo" in the last 15 minutes;
"Volver a cocina" on one adds an `OrderEvent` of kind `kitchen_recalled` with `by`, `at` and `data`:
`station_id` and `event_ids` (the `kitchen_ready` events of the order that cleared the ticket, each id in
its canonical form). It is added like any event (union by id). The `kitchen_ready` events it names are
never rewritten: they stop counting, so a line is ready while some counted `kitchen_ready` that no counted
`kitchen_recalled` names, names it (`tamal_pos_core.kitchen_ready_lines`; the tablet's twin reads the same
shared vectors, `kitchen_recall.json`). The ticket is back on Cocina in its place by send time, the floor
tile and a take-out card no longer read it ready, and a dish already `served` stays served. A later
"Listo" is a new event and counts; a `kitchen_ready` that arrives after a recall and that the recall does
not name counts too. Nothing reads a clock, so every device ends the same in any order of arrival, the
recall before the "Listo" included. Its `by` needs `pos.kitchen`, like "Listo" (without it the order is
stored and flagged `permission_missing`, never refused), and a recall counts by "Listo"'s own rule: not
one the server marked `unproven` unless a counted `event_vouched` names it, nor one by a person the staff
list shows without `pos.kitchen`; a person the list no longer has still counts.

**One dish done, one dish taken back** (since v0.164.0, #1712, proposed, recommended default
"listo-por-platillo", waiter loop r28). A cook taps one dish of a Cocina ticket to mark it done: a
`kitchen_ready` naming only that line. The ticket leaves Cocina once a counted `kitchen_ready` names each
of its dishes; the last dish's tap names everything left of the ticket. Tapping a done dish again, or
"Volver a cocina" on one dish of a ticket on "Listas", adds a `kitchen_recalled` whose optional
`data.line_ids` names that dish (canonical form): it takes back only those dishes of each `kitchen_ready`
it names in `event_ids`, and the rest of each, its `remake_ids` included, still count. A `line_ids` left
out or null takes the whole `kitchen_ready` back, as above; one that is not a list, or names none of its
lines, takes nothing back. Each recall only subtracts from the events it names, so two screens taking
back different dishes of one ticket both stay back, in any order of arrival; a later `kitchen_ready` of
the dish counts again. A dish counts as "Listo" for the remake rule ("A remake replaces a ticket still
open") exactly when it is ready here. Same permission and counting rule as any recall.

**Dishes served** (since v0.103.0, #1543, proposed): a waiter's tap on a table tile's "Lista para
servir" adds an `OrderEvent` of kind `served` with `by`, `at` and `data`: `line_ids` (the dishes that
went to the table). It is added like any event (union by id), so every tablet ends with the same
events in any order of arrival; a line is served from the earliest `served` event that names it
(set once: `tamal_pos_core.served_at`) and nothing un-serves it. Its `by` needs `pos.sell`: without
it the order is stored and flagged `permission_missing`, never refused. The tile's wait counts only
dishes not served, and only tickets of stations of kind `kitchen`. Since v0.149.0 (#1685, proposed)
an optional `remake_ids` names the `line_remade` events whose REHACER it served: a tap on a dish a
remake replaced names that dish's REHACERs still standing (section "A remake replaces a ticket
still open").

**A dish made again, "Rehacer"** (since v0.129.0, #1597, proposed, recommended default "rehacer-libre").
A waiter's "Rehacer" on a sent dish adds an `OrderEvent` of kind `line_remade` with `by`, `at`, `note`
(what changes, "Sin cebolla"; null when nothing does), `reason_code` (optional: `cliente`, `mal_hecho`,
`accidente`, `REMAKE_REASONS`) and `data`: `line_id` (the dish) and `station_id` (where its REHACER ticket
went). It is added like any event (union by id): two remakes of one dish are two events, and every device
ends with the same events in any order of arrival. Its `by` needs `pos.sell` (else `permission_missing`)
and is proven like any event (v0.117.0: `unproven`, `identity_unverified`); no manager's PIN. Nothing else
changes: no line, amount or status, so the bill stays as it was and a paid check stays closed. The server
writes `OrderEvent.waste_cost` (centavos) when it first stores the event: the dish's recipe cost per
portion (per kilo for a dish sold by weight) on the order's business date times the line's quantity,
rounded half up once; null without a recipe cost, or when the line was never sent. Like `unproven` it is the server's: a device's value is
ignored and it never changes once set. A Cocina screen shows each remake as its own REHACER ticket; its
"Listo" is a `kitchen_ready` with `line_ids: []` and `data.remake_ids` naming the remakes, so it clears
neither the dish's first ticket nor the other way round. A REHACER paper that did not come out is a
`print_failed` with `remake_id`. The shift report counts the remakes of the orders it counts as sales
(`remakes_count`, `remakes_cost` the sum of their `waste_cost`, `remakes_without_cost` those with none); a
`line_remade` whose `line_id` names no line of its order, or a line voided or never sent, is not counted
(a voided dish counts as its void only).

**A remake replaces a ticket still open** (since v0.148.0, #1673, proposed, recommended default "reemplazar").
A `line_remade` of a sent dish replaces that dish's first ticket while no `kitchen_ready` that counts names
the dish in `line_ids` (counts: not marked `unproven` unless a counted `event_vouched` names it, not by a
person the staff list shows without `pos.kitchen`, not taken back by a counted `kitchen_recalled`). Its
optional `data.replaces` names, in the canonical spelling, an earlier `line_remade` of the same order and
dish (the newest REHACER of the dish the device holds); then it replaces that remake's REHACER instead, while
no counted `kitchen_ready` names that remake in `remake_ids`. Only a `line_remade` that counts by the same
mark rule replaces; a `replaces` that names anything else, the event itself, or that leads back to it
through other remakes' `replaces`, replaces nothing. A replaced dish or REHACER is not cooked: Cocina strikes
it and its later "Listo" names only the ticket's other dishes, so a `kitchen_ready` naming the dish means it
was cooked before that screen saw the remake, and the remake is then a dish of its own. Nothing is
rewritten and no clock is compared: the answer is a function of the order's events, so every device and the
server agree in any order of arrival (`tamal_pos_core.replacements`, the tablet's
`apps/app/src/local/remakeReplaces.ts`, vectors `packages/pos-core/tests/vectors/remake_replaces.json`).
Ids in `line_ids`, `remake_ids` and `replaces` count only in their canonical spelling. A replaced dish is
ready, for the floor's tile, once every REHACER of it still standing (not replaced itself) has a counted
`kitchen_ready` naming it in `remake_ids` (`Replacements.ready`). The screens add one guard of their own: a
dish or a REHACER is struck only by a remake that shows where it shows (the same station, sent inside the
Cocina's 12-hour window), so one sent to another station or dated past the window hides nothing.
The server stores `data.replaces` as sent and flags nothing for it. The shift report counts every remake
once, replacing or not.
Since v0.149.0 (#1685, proposed), a dish or REHACER that went to the table is finished like one marked
"Listo", with or without a "Listo": a `served` that counts (not marked `unproven` unless vouched)
finishes each remake it names in `remake_ids`, and the first ticket of each dish it names in
`line_ids` and names no remake of in `remake_ids` (then it served that REHACER, not the first
ticket). So a remake of a dish already served is a dish of its own. Ids count only in their
canonical spelling. The server stores `remake_ids` as sent and flags nothing for it.

**One ticket per dish, however many tablets tapped "Enviar"** (TM-2126, proposed, recommended
default, waiter loop r122). Two tablets that send one table's dishes before either pulls the other's
send leave two `sent` events naming the same line (events are a union by id), while the line keeps
its earliest `sent_at` and `round_id`. At each station a line is drawn by the earliest `sent` event
of that station naming it (by the event's `at` to the microsecond, then the smaller id): the send the
line keeps. A later event draws only the lines no earlier event of its station named, and an event
whose lines were all named draws nothing: no ticket, no "Adición", no print (a held ticket printed at
its time, "Reimprimir comanda"). Another station's event is its own (a combo's part, rule 4 below).
Every screen that makes a kitchen ticket from `sent` events reads it so: Cocina and Barra, "Listas"
and the table's tile. `tamal_pos_core.kitchen_tickets.ticket_lines` and the tablet's
`apps/app/src/local/firstSends.ts` read the same cases (`packages/pos-core/tests/vectors/kitchen_tickets.json`).
No field changes; the server stores both events as before. A slip the second tablet printed at its
own "Enviar", before it knew of the first send, is not recalled; that tablet says
"Mesa 6: Ana ya envió esto." when the pull brings the earlier send.

**What happened to a ticket** is part of the order's trail. Three kinds of `OrderEvent` join
`sent`, `precheck_printed` and `receipt_printed`. They are added like any event (union by id),
on an order in any status, and need no permission:

| `kind` | When |
|---|---|
| `print_failed` | A ticket did not come out, or may have come out half. |
| `print_rerouted` | It was printed on another printer than its own. |
| `reprinted` | A copy was printed on request. |

Their `data` says which ticket:

| Key | Value |
|---|---|
| `ticket` | `kitchen`, `precheck` or `receipt`. Always there. |
| `station_id` | The station of a kitchen ticket. |
| `line_ids` | The lines on a kitchen ticket. |
| `check_id` | The check of a bill or a receipt, when it was for one check of a split. |
| `on_screen` | For `precheck_printed`: `true` when the bill was shown on the tablet and no paper came out (since v0.57.3, #1131). Absent when it was printed. |
| `total` | For `precheck_printed`: what the bill came to, in integer centavos (the order's `totals.total` when it was shown or printed), so a tablet can tell that the total changed afterwards (TM-2303). Absent on a bill from an older tablet: nothing is then said about it. |
| `printer` | The name of the printer it was sent to: the one that failed, or the one it went to instead. |
| `from_printer` | For `print_rerouted`: the printer it should have gone to. |
| `sent_anyway` | For `print_failed` of a kitchen ticket: `true` when the lines were marked sent although no ticket came out (since v0.57.3, #1130); absent when they stayed unsent (a `timeout`, a failed copy). |
| `reason` | For `print_failed`: why, in a word (`paper_out`, `offline`, `cover_open`, `timeout`). |
| `void` | For `reprinted` of a kitchen ticket: `true` when the copy is of a cancellation ticket (the dishes voided or cancelled, under `NO PREPARAR`); absent for a copy of the order ticket. Since v0.54.16 (#1036). |

A printer's name is the device's own (printers are configured on each device), so it is text,
not an id. `data` is a free dictionary in the models; these keys are the convention.

**The tax regime is a code, and the place of issue is a postal code.**

| `ReceiptHeader` field | Form | Example |
|---|---|---|
| `tax_regime` | The three digits of the SAT catalogue `c_RegimenFiscal` | `"601"` |
| `place_of_issue` | The five digits of the postal code the business invoices from | `"44100"` |

The regime is not free text ("601 General de Ley Personas Morales"): an invoice needs
the code exactly, and a code cannot be recovered reliably from text someone typed; the name
can always be had from the code, because the catalogue is public and has about twenty
entries. So the contract carries the code and nothing else. A ticket prints the code
(`Régimen fiscal: 601`); printing the name beside it is a table in the template, not a field
of the contract. `place_of_issue` is what a CFDI calls `LugarExpedicion`; it is stored now so
that invoicing finds it there, and no ticket prints it. Both are optional.

### 5.7 Identity on a shared device

**The problem.** One tablet, several people. The tablet has a token of its own; each person
has a PIN of 4 to 6 digits. The POS must keep selling with no network, so the server is not
there when a PIN is typed. Done plainly, that leaves two holes:

- The server would believe whatever a device wrote in `by` and `authorized_by`. Nothing would
  show that a PIN had been typed.
- A verifier a device keeps to check PINs offline, made from the PIN alone, lets anyone with
  a copy of the device's database try all 10,000 four-digit PINs in seconds.

**The idea.** A PIN is too short to be a secret: whoever can test guesses finds it. So every
sum mixes the PIN with a second secret that is long and random, the **verifier key**: 32
bytes the server makes for a device when it is paired (`PairResponse.verifier_key_b64`). The
device keeps it in the protected store of its system (the Keychain, the Android Keystore, the
desktop credential store), never in its database. With the key and a typed PIN, the device
can do two things with no network: check the PIN, and make a short **proof** that the PIN was
typed. The server knows the same two ingredients, so it can check the proof whenever the work
arrives, also days later.

```
pin key        = PBKDF2-HMAC-SHA-256(the PIN's digits, salt, iterations)      32 bytes, slow
verifier hash  = HMAC-SHA-256(verifier key, "tamal/pin-verifier/v1" + pin key)
proof key      = HMAC-SHA-256(verifier key, "tamal/pin-proof/v1"    + pin key)
proof          = HMAC-SHA-256(proof key, message)                               32 bytes, base64
```

`tamal_contracts.pin` is these sums as code, and `vectors/pin.json` has worked cases for the
client's implementation (the PIN, the keys, the messages as text, the proofs).

| Who | Keeps | Never has |
|---|---|---|
| The server | Per person: the salt, the iterations and the **pin key**, sealed. Per device: what its **verifier key** is derived from. Both need a server secret that is not in the database (`02-data-model.md` section 3.6). | The PIN itself, after it was set. |
| The device, in its protected store | Its verifier key, its token. | |
| The device, in its database | Per person, a `PinVerifier`: `digits`, `iterations`, `salt_b64`, `hash_b64` (the verifier hash). It comes in the snapshot, made for the device that asks. | The PIN, the pin key, the proof key: each lives for the moment a PIN is checked and is then forgotten. |

**Checking a PIN with no network.** The device computes the pin key from what was typed,
then the verifier hash, and compares it with `hash_b64`. `digits` lets the pad enter at the
last digit. `iterations` is from 100,000 to 5,000,000 (`DEFAULT_ITERATIONS` is 200,000; the
mock uses the least, to stay fast); a device refuses a verifier outside those bounds instead
of freezing on it.

**What a PIN session is.** To the server, a PIN session is a small document a device wrote
that says "this person typed their PIN on me at this instant", with a proof only that
person's PIN on that device could have made:

| Field | What |
|---|---|
| `id` | A UUIDv7 from the device. |
| `staff_id`, `device_id` | Who, and where. |
| `started_at` | When the PIN was typed, by the device's clock. |
| `proof` | The proof of the message `tamal/pin-session/v1`, `id`, `staff_id`, `device_id` and `started_at` as whole milliseconds since 1970, joined by new lines. |

The device writes one **every time a PIN is accepted**, also with no network, makes the proof
at that moment, and forgets the proof key. The session lasts until the app locks or another
person enters, and never longer than `pin_session_max` (12 hours): after that the app asks
for the PIN again. A PIN session is pushed like any document (`PushRequest.pin_sessions`),
before or together with the work done under it. It never changes.

**How the server checks `by`.** When a push arrives the server looks at what is **new to
it** in each document, and for each such thing asks whether the person named was in at the
pushing device then:

| New to the server | Person checked | Instant |
|---|---|---|
| An order | `opened_by` | `opened_at` |
| A line | `created_by` | `created_at` |
| A void of a line, a discount (of a line or of the order), a reversal of a payment | its `by` | its `at` |
| A void that would replace the one the server holds (section 5.1 rule 2c, v0.28.4; since v0.30.1 one that changes `was_prepared` also needs its `authorized_by` and proof) | its `by` | its `at` |
| A payment | `created_by` | `created_at` |
| An event | `by` | `at` |
| A shift; its close | `opened_by`; `close.by` | `opened_at`; `close.at` |
| A cash movement | `created_by` | `created_at` |

The answer is yes when the server holds a PIN session of that person, on the device whose
token pushed, whose proof checks, with `started_at <= instant <= started_at + pin_session_max`.
Since v0.57.1 (#1092, proposed) an act new to the server on an order the server already holds
also needs `instant >= opened_at - 2 * clock_skew_tolerance` (the order's `opened_at`, which
the first push fixed): no session of the person from before the order existed stands behind
it. An order whose own `opened_at` was held at the calendar's edge (a reset clock) has no
floor, and a new order (first push) has none either. An order opened on a tablet whose clock
runs more than 10 minutes fast flags an honest act of another tablet in that gap (a rare false
flag, #1098).
Since v0.57.2 (#1098, proposed) the session also needs the server's clock at the push
(`received_at`, which no tablet can choose) to be `<= started_at + pin_session_max + clock
skew tolerance`: a session no longer stands behind work that reaches the server after its
window ended, whatever instant the act is stamped at. So no act is dated more than 12 hours
and 5 minutes before it reaches the server: a modified tablet cannot stamp a person's own
act, or a new order's `opened_at`, back into an old PIN session of theirs. An honest tablet
offline for over 12 hours after the person's PIN, pushing its work only then, is flagged
(a rare false flag; a person clears it), and so is one whose clock runs more than 12 hours
slow, or more than 5 minutes slow for an act in the last minutes of a full session. Not
covered: a session whose own `started_at` the tablet wrote when the PIN was typed (a tablet
running replaced software that keeps a proof key can make sessions it dates itself, so it can
still backdate by up to those 12 hours).
Sessions of other devices do not count: what a device learned from a pull was answered for
by the device that pushed it first, and is not new to the server.

**How the server checks `authorized_by`.** A waiter voids a sent line and a manager types
their PIN to allow it. The manager does not start a session: the device makes one proof for
that one thing and stores it beside the name, in `authorization_proof`. The message is
`tamal/pin-authorization/v1`, the manager's staff id, the device id, a word for the kind of
thing, the id of the thing, and the instant in milliseconds, joined by new lines:

| What was authorized | Word | Id | Instant |
|---|---|---|---|
| A line's void | `void` | The line's | `void.at` |
| A line's discount | `line_discount` | The line's | `discount.at` |
| The order's discount | `order_discount` | The order's | `discount.at` |
| A payment's reversal | `reversal` | The payment's | `reversal.at` |
| An event (a cancellation, a reopening) | `event` (message v3 since v0.57.0: see the paragraph below) | The event's | `at` |

An order event is the exception since v0.56.0 (#1082, proposed; first shipped as v1, which signed
neither the kind nor the order, so a modified tablet could reuse a reopen's proof for a cancel):
its message is `tamal/pin-authorization/v2`, the manager's staff id, the device id, `event`, the
event's id, `at`, the event's `kind` (`reopened` or `cancelled`) and the order's id
(`event_authorization_message`; shared vectors `event_authorizations` in `vectors/pin.json`).
Since v0.57.0 (#1090, proposed) the message is `tamal/pin-authorization/v3`: the same parts,
then the event's cycle as a decimal number (`data.cycle`, 0 to 9999: the `reopen_count` a
`cancelled` event ends, or the one a `reopened` event starts, one more than before it). A tablet
writes `data: {"cycle": n}` on both events and signs that `n`. A `walked_out` event ("Se fue sin
pagar", #1994, proposed) is not proven this way: its own v4 message also signs `data.amount`
(section 5.5, "A guest who left without paying"). The server accepts only a v3
proof of the kind, the order and the cycle it stores. A v1 or v2 proof (from a tablet not yet
updated), an event with no cycle, or a proof of another kind, order or cycle does not check:
the event is stored, the order is flagged `identity_unverified`, and nothing is refused.

A cash movement (`CashMovement.authorized_by`, a manager's PIN for a person without
`pos.cash_movement`) is the exception since v0.54.13 (#1030, proposed): its message is
`tamal/pin-authorization/v2`, the manager's staff id, the device id, `cash_movement`, the
movement's id, `created_at`, its `kind` and its `amount` in centavos as stored (a correction's
is signed), and since v0.54.14 (#1032, proposed; the v0.54.13 message had not shipped, so v2 is
changed in place) its `shift_id`, its `created_by` (the person who asked), its `corrects_id` (`-` for none), its `reason_code`, its
`expense_category_id` (`-` for none) and its `note` (the base64 of its UTF-8, `-` for none),
joined by new lines (`cash_movement_authorization_message`; shared vectors
`cash_movement_authorizations` in `vectors/pin.json`). The proof is for that movement and no
other: an approved correction cannot be pointed at another movement or shift. A movement whose
`device_id` is not the pushing device's is stored and flagged `identity_unverified` too, never
refused. The server accepts only a v2 proof that matches the movement it stores. A v1
proof (the message without kind and amount, from a tablet not yet updated) does not check: the
movement is stored and flagged `identity_unverified`, never refused. Deploy order: the tablet
and the API may update in either order, but either mismatch holds every manager-approved
movement `identity_unverified` for a person to clear: a tablet still signing v1 against the new
API, or an updated tablet against an API not yet updated (it still builds v1). Update the API
first.

A line's price under the floor (`price_approval`, #750) is the exception, since v0.39.0 (#791,
proposed): its message is `tamal/pin-authorization/v2`, the manager's staff id, the device id,
`line_price`, the line's id, `at` and the line's `price` in centavos. The proof is for that price
and no other. The server checks it when it first receives the line; when a later push of another
device checks the line again (the push that clears `unknown_menu_item`), an approval the server
proved when it received the line stands, since the proof would not check with the other device's
key. Since v0.42.0 (#796, proposed) that is told per line, not per order: `price_approval.server_verified`
is the server's (a device never sets it; what a push brings is ignored and a stored line keeps its
own), true when the proof checked and its person may discount when the line first arrived. Another
line's `identity_unverified` no longer makes a good approval held.

A big tip (`Payment.tip_approval`, #858, v0.46.0, proposed) is the same kind of exception: the
tips of a check together (its live payments) over `BIG_TIP_PCT` (30) percent of the check's
`total` (`is_big_tip` in `tamal_contracts.money`, `isBigTip` in `@tamal/money`; whole centavos, no
rounding) need a person who holds `pos.discount` or a manager's PIN. Since v0.50.1 (#888,
proposed) the server reads this as sets, never as an order of payments, so no tablet clock, list
order or arrival order changes it: a payment's tip is allowed when its taker or its approver holds
`pos.discount`, and the check is held (`permission_missing`) when the tips nobody allowed are over
30 % of the check's total. (That is the most favourable order of the payments: the allowed ones
last.) The total is the higher of the check's total now and the amount its live payments applied
to it, so for a check paid in full a void or a new split after the payment does not turn a tip
that was fine when taken into a flag. Not covered (#888 stays open): a check paid only in part
whose total then shrinks is judged on the smaller total, and a manager's or `pos.discount`
holder's tip is never counted against the 30 % (a manager's 29 % tip beside a cashier's 29 %
raises nothing). The tablet still asks for the PIN when the
check's tips pass 30 % as it takes each payment. The message is `tamal/pin-authorization/v2`, the manager's staff id, the device
id, `tip`, the payment's id, the payment's `created_at` and its `tip` in centavos
(`tip_authorization_message`). The server never refuses the payment: a big tip whose taker and
approver both lack `pos.discount` is `permission_missing`, and an approval whose proof does not
check is `identity_unverified`. A small tip with an approval is checked the same way.

A discount a manager allowed (`Discount.authorized_by`, `line_discount` on a line, `order_discount`
on the order; since v0.49.0, #847, proposed) signs what was allowed, so a proof for 5 % does not
allow 50 %, an amount or a courtesy. Since v0.51.0 (#920, proposed) it also signs the reason and the
note, so a courtesy's reason cannot be edited after the proof. The message is
`tamal/pin-authorization/v3`, the staff id, the device id, the subject, the line's (or order's) id, the
discount's `at`, its `kind`, its value, its `reason_code` and its note (`discount_authorization_message`):
a percent in its shortest form (`5.0000` is `5`, `012.50` is `12.5`), an amount in whole centavos, `-` for
a courtesy (since v0.181.0, #1744, a courtesy with `qty` signs its `qty` as a whole number, `1`, so a proof
for one unit allows neither two nor the whole line; `vectors/pin.json`, `some_units`; since TM-2111,
proposed, a percent with a `cap` signs `<percent>/<cap>`, the cap in whole centavos, `50/4500`, so a
proof for $45.00 allows neither $150.00 nor no cap; since TM-2277, "descuento-grupo", a percent for
one group of lines signs `@<scope>` last, `20/3200@food` or `15@drinks`, so a proof for "Solo comida"
allows neither the whole bill nor the drinks); the note is the base64 of its UTF-8, or `-` when there is none, so no character of it can pass
for the line feed that ends a part. The server checks the note as the device sent it, before it masks a
card number in it (#862). The v1 message (since v0.49.0) and the v2 message (kind and value only) for these
two subjects no longer check. A discount whose proof does not check is stored and flagged
`identity_unverified`; the sale is never refused.

**A changed dish with a discount** (TM-2117, proposed, recommended default; client rule 2 of 5.3).
The new version (`replaces_line_id`) of an unsent dish whose line discount is exactly the one of the
version it replaces, for the same `menu_item_id`, the same `qty` and the same gross (`line_gross`: a
note, a seat, an extra of the same price), carries that same fact: it is no new act, because its proof
was checked with the version it was made for. That holds only when the chain of such versions ends at
a line the server holds that still counts or is replaced by that very line (its stored copy wins
over a pushed copy of it; of an id pushed twice, the first copy, the one the merge keeps), with no
line of the chain sent or voided, or at a new line of the push
whose own discount is checked as a new act; a line that names itself, a loop or a chain that ends at
nothing is checked as a new act. Any other dish, count or gross makes the discount a new
act of the new line: its `by` needs a PIN session and its `authorized_by` a proof for the new line's id
and the discount's `at` (the tablet gives the same kind, value, reason and note again, `at` the new
line's `created_at`, with the manager's PIN). One that kept the old proof is `identity_unverified`, one
with no authorizer from a person without `pos.discount` is `permission_missing`; stored, never refused.
No `discount_removed` event is written: the old version keeps its discount, the new one the re-approval.
Since TM-2184 (proposed, recommended default): a carried discount keeps the clock it had
(`changed_at.discount`), so a device that had not heard of the change and takes the discount off
the old version, or gives it another one with a manager's proof, with a later clock, wins: the
server gives the version that counts the old version's discount and clock (section 5's table),
whichever arrives first. This holds for a version whose discount was ever written (it has one,
or a clock); one made with none and never given one stays so. A line discount the merge did not
keep (it lost to its source's later one, or a copy pushed again lost to the server's later clock)
is no act and raises nothing, and a carry is read from the versions as merged, so a version whose
discount lost proves nothing for one built on it; the old version's `discount_removed` is the
trail of the new one's removal too (#920).

A discount or courtesy that is gone from the merged order, while the server held it, with no
`discount_removed` event of that line (of the order, for the order's) whose `at` equals the removal's own
clock (`changed_at.discount`, since v0.51.1, #931; the tablet already writes it so), is stored
and flagged `identity_unverified` (v0.51.0, #920, proposed), where PIN proofs are checked. A lone surrogate in
a note signs as U+FFFD (v0.51.1, #931), as a tablet's UTF-8 encoder writes it. A device that
never saw the discount does not remove it: the later clock wins in the merge, so no discount is gone.

A proof made for one line does not allow another, and one made at one instant does not
allow a later change. Ids in a message are lower case with hyphens; a proof is standard
base64 with padding (44 characters), spelled as an encoder writes it: since v0.30.1 (#626) the
43rd character's 2 spare bits must be zero (one of `AEIMQUYcgkosw048`), so no two strings are
the same proof. Another spelling fails the models, like a proof of the wrong length.

**What happens when a check fails.** The document is stored, like every sale that already
happened, and gets the flag `identity_unverified`. A manager sees it in the back office with
the other flags. The server never refuses the work: a refused sale would be lost on a device
that may be honest and only out of date. The flag says "this is what the device claims, and
nothing proves it"; `permission_missing` still says separately whether the person named was
allowed to do it. A PIN session whose own proof fails is stored and flagged too, and covers
nothing.

**A PIN session that calls the back office.** A manager who entered with a PIN sees
"Reportes" by their permissions, and those calls take a person's token, not the device's.
With the network, the device sends the PIN session to `POST /v1/pos/sessions` (with its
device token) and gets a `StaffSession`: a token that lasts minutes and the permissions it
carries. The token goes where `userAuth` is asked. When it runs out (`401 session_expired`)
the device asks again with the same PIN session, without the person noticing, until the
session itself is over. A first token is only given close to the instant the PIN was typed
(5 minutes); for an older session the app asks for the PIN again. Without the network there
is no token and nothing to call: everything the POS does works without one.

What a PIN session may call is its role's permissions **minus**
`PIN_SESSION_EXCLUDED_PERMISSIONS`: `staff.manage`, `devices.manage`, `settings.manage`,
`finance.read`, `finance.write`, since v0.15 `sales.review`, since v0.30 (#643, proposed)
`costing.read` and, since v0.32 (#648, proposed), `purchasing.read`. A PIN is typed where others
can watch, so it does not open what changes who can do what (people, PINs, devices, settings)
nor the money of the business, what each dish costs and earns and what each ingredient was
bought for included: a PIN session's token lasts minutes on a shared tablet.
Every `GET` whose `x-permission` is one of these answers a PIN session `403 forbidden` (the
mock too); a read that only blanks its cost fields without `costing.read` (an ingredient's
`current_cost`, stock `unit_cost` and `value`, a modifier option's `ingredient_effects`) answers
it with them null or empty.
Those need the person's own account. `GET /v1/me` answers for a PIN session with `session:
"pin"`, the device, the device's location alone, and that shorter list. Since v0.32 (#648,
proposed) a snapshot's `PosStaff.permissions` is that same list for the person's role
(`pin_session_permissions`): on the tablet everyone is in by PIN, so an offline tablet holds no
`costing.read`, `purchasing.read` or finance permission for a manager either. Every POS
permission is on it; the server's `permission_missing` reads only those.

Since v0.28.2 (#590, proposed): **a PIN session token reads.** Outside `/v1/pos/*` it is taken
on `GET` only; any other method answers `403 forbidden` (editing the menu from a tablet needs
the manager's own account). Every write the server has today records an account. Since v0.29.0
(#593, proposed) the list says so: it also leaves out `PIN_SESSION_HELD_WRITES`
(`catalog.write`, `inventory.write`, `inventory.waste`, `purchasing.write`), whose only use
outside `/v1/pos/*` is a write, so an app that shows buttons by permission shows no edit button
that answers `403`. No `GET` needs one of them. The POS permissions stay: the person sells, takes
payments and runs the shift through the device's own calls. Three writes need a permission the
list keeps for its reads: acknowledging an alert (`alerts.read`), entering a count
(`inventory.count`, which also reads the counts) and uploading a file (no permission); the app
hides those for a PIN session. The kitchen's counts and waste from a PIN on a tablet (#207)
would each need a writer that records a staff member instead of an account; until then they
need an account. A write is refused from the token's shape alone, before it is looked up, so an
expired or unknown PIN token on a write is also `403`, not `401`: the app treats `403` on a
write as "needs the person's account" either way. The token is good for 10
minutes and never past the session's 12 hours; each call checks again that the person is still
active at the device's location (else `401 session_expired`, and asking again with the same
session gets `401 unauthenticated`). Un-pairing deletes the device's tokens, so after it they
answer `401 unauthenticated` (the mock answers `device_revoked`), and pairing the device again
never brings one back. Setting a person's PIN again or clearing it deletes their tokens too
(`401 unauthenticated` after it, #593). The mock refuses these writes as the real API does
(since v0.29.0).

**What this defends, and what it does not.**

| Someone has | Without the proofs and the verifier key | With them |
|---|---|---|
| A copy of the device's database (a backup, a file taken off a lost tablet) but not its protected store | Every PIN in seconds. | Nothing. A verifier cannot be tested without the verifier key, and the key is not in the database. On the web build a browser profile is not this row: it holds the vault key beside the database (see "A weak protected store"), so a copy of the profile is a copy of the key and every PIN falls offline. |
| The device in their hands, locked, with the app as we ship it | Could write any name in `by` by editing the database. | The same edit arrives with no proof and is flagged. Guessing PINs on the pad is slowed down by the app's waits. |
| A waiter's own PIN | Could put a manager's name in `authorized_by`. | Cannot make the manager's proof; the void arrives flagged. |
| An un-paired device | Its token would still work. | `401 device_revoked`; its PIN session tokens stop too. |

**Not defended, and said plainly:**

- **A device whose software was replaced or taken over.** Whatever runs as the app sees every
  PIN that is typed on it, can use the verifier key, and can then try every PIN against a
  verifier: a four-digit PIN falls in minutes, a six-digit one in hours. It can also keep a
  proof key instead of forgetting it and sign whatever it likes in that person's name until
  the PIN is changed or the device is un-paired. No sum fixes this; a device with a hardware
  key that never leaves it (and a server that checks the app is ours) would, and neither is
  in this contract.
- **A weak protected store.** The Keychain and the Keystore are strong. A desktop credential
  store opens for any program of the same user, and a browser has no such store at all (at
  best the web build holds the key as one the page can use and cannot read back). On those,
  a copy of the whole user profile is a copy of the key (this is why the table's first row
  does not cover a browser profile on the web build). The POS in a browser on a shared
  computer is the weakest place to type a PIN.
- **A leak of the server's database together with the server secret.** The database alone
  gives nothing to guess against: pin keys are sealed and verifier keys are derived, both with
  a secret kept outside it (`02-data-model.md` section 3.6). With the secret too, PINs can be
  guessed at the speed of PBKDF2. They are PINs for one restaurant's tablets, not passwords,
  and are changed in a minute; an account password is never derived from one.
- **A PIN someone watched, and a session someone left open.** The proof shows the PIN was
  typed, not who typed it. The app's lock after a time without use is the defence.
- **Clocks.** `started_at` and every `at` are the device's. A device with a wrong clock can
  date work inside a session it was not done in; `clock_skew` marks the documents of a device
  that is far off.
- **A PIN changed while work is on its way.** The server checks a proof with the PIN the
  person has now. Work done under the old PIN and pushed after the change arrives flagged.
  The same holds for work a device did before it was un-paired and pushes after it is paired
  again: on the real server a new pairing has a new verifier key (the mock makes the key
  from the device id, so there it stays). Both err towards showing a manager too much.
- **How many digits a PIN has.** `digits` tells whoever reads the device's database.

**The settings that are a founder's choice.** Each is one named value, with the safer
default:

| Setting | Default | Trade |
|---|---|---|
| `PIN_SESSION_EXCLUDED_PERMISSIONS` (`tamal_contracts.permissions`) | The eight above | Shorter: a manager does more from the tablet with a PIN. Longer: more needs an account. |
| `DEFAULT_PIN_SESSION_MAX` (`tamal_pos_core.context`) | 12 hours | Shorter: work done long after a PIN is flagged sooner, and people type it more often. |
| How long a PIN session token lasts (the mock: `STAFF_TOKEN_MINUTES`) | 10 minutes | Shorter: an un-paired device or an archived person loses the back office sooner. |
| How fresh a PIN must be for a first token (the mock: `PIN_FRESH`) | 5 minutes | Longer: a PIN typed offline still opens reports when the network returns. |
| PIN length (`Pin`, `PinVerifier.digits`) | 4 to 6 digits, the restaurant chooses | Six digits make every attack above 100 times slower and every entry two taps longer. |
| Verifier `iterations` | 200,000 (bounds 100,000 to 5,000,000) | More: slower guessing and a slower pad on a cheap tablet. |
| A device token's life | Never expires; un-pairing ends it | A token that expired would strand the sales of a tablet that was offline. |

### 5.8 Pairing a device

A manager creates a pairing QR on their phone (`POST /v1/devices/pairing-codes`, with the
location and the new device's name): a one-time token, good for 5 minutes and for one device,
named on the phone. The new device scans it; nobody types it.

**The token and the QR.** The code is `tamal_pair_` + 43 base64url characters (32 random
bytes), the same shape as a device token. The answer's `qr_text` is the exact text to draw:
`https://tamal.app/p#<code>`. It carries no server address (the app keeps its own, so a printed
fake QR cannot send a tablet to another server) and no location (the server knows it from the
token). The token sits after `#`, which a phone's camera never sends to a server. The app's
scanner accepts only this prefix and this shape, and anything else gets "Ese código no es de
Tamal. Escanea el QR del teléfono del gerente." with no request.

**A new QR ends the one before it** (v0.30.3, #624). When the manager taps "Nuevo QR", a QR
made by the same account for the same location and device name that no device has used yet
stops working at once: the tablet gets `410 pairing_code_expired` ("Ese código ya venció. Pide
otro."), never counted as a wrong code. A QR a device already used, and QRs of another device
name, location or account, are not touched. There is no endpoint to cancel a code: making the
next one is the cancel.

**Settings first** (v0.28, #305). A sold line's `tax_rate` never changes, and a cashier cannot void or
discount without reasons, so a device must not pair before the restaurant's settings are saved
(section 3 "Settings"). While they are not, `POST /v1/devices/pairing-codes` is `422
settings_not_saved` with `message_es` "Antes de vincular una tablet, guarda los ajustes del
restaurante (IVA, motivos y propinas)." (v0.28.1, #600: a manager may create the QR but cannot
save settings, so a caller without `settings.manage` gets "Antes de vincular una tablet, el dueño
o un administrador debe guardar los ajustes del restaurante (IVA, motivos y propinas)."; the
`message` and `code` are the same). Permissions and the location are checked first, so a
caller who may not create a QR still gets `403` or `404`. Pairing with a code already made is not
refused: the manager acts on the QR, the tablet has no login.

**A register with no camera** (v0.44.0, #319, proposed). `POST /v1/devices/pairing-codes` with
`"way": "typed"` makes a typed code instead of a token: 8 symbols of
`ABCDEFGHJKLMNPQRSTUVWXYZ23456789` in two groups of four (`K7QM-4XD2`; 40 bits, no 0, O, 1 or I),
`qr_text` null. The phone shows it; the register's person types it. Everything else is as for the
token: 5 minutes, one device, named on the phone, the retry secret, `lookup` and `pair` take it in
`code`, a new code ends the unused one before it, and the errors are the same. The server takes
only the written shape (`422` otherwise, not counted); the app adds the capitals and the dash,
and refuses text that cannot be a code with no request. A typed code is far easier to guess than
a token, so the limit on wrong codes below is what protects it: 5 unknown codes in 10 minutes from
one address, then `429`, also for a right code. The real server stores a typed code only as a
keyed hash (HMAC with the server secret; a plain hash of 40 bits can be reversed in minutes), and
never logs or audits it.

1. **Look (optional).** `POST /v1/devices/pairing-codes/lookup` with the code answers the
   restaurant (`tenant`), the `location` and when the code expires, and spends nothing. The
   app may show "Taquería El Güero, Centro" and ask to confirm, or show the place and pair at
   once.
2. **Pair.** `POST /v1/devices/pair` with the code, the id the device made for itself, its
   platform, its app version (not blank, at most 64 characters) and a retry secret (below).
   The device's name now comes from the code; `name` in the request is optional and ignored.
   The answer (`PairResponse`) has the `device` (with its
   `folio_prefix`), the `tenant`, the `location`, the `device_token` and the
   `verifier_key_b64`. The token and the key go into the protected store.
3. **Snapshot.** `GET /v1/pos/snapshot`, which also names the `tenant`.

Neither call takes a login: the code is the credential.

**A lost answer.** If the device never receives the answer, it sends the same request again.
The same code from the same `device_id` with the same `retry_secret` pairs again until the
code expires, and the device keeps the last answer it received. The mock returns the very
same token; a server that only keeps a hash of the token gives a new one and forgets the
first, which nobody received. Another `device_id` with that code gets `409
pairing_code_used`. This is why pairing takes no `Idempotency-Key`.

**A repeat after un-pairing** (v0.30.2, proposed). If a manager un-pairs the device before its
repeat arrives, the repeat is `409 pairing_code_used` like any other spent code, never the
stored answer (its token is dead): the real server answers `used` for a revoked device, and the
mock now does too. The device shows "ya se usó" and the manager makes a new QR. The same holds
when the code expires after the device paired but before it got the answer: the lookup says
`410`, the device stays in `GET /v1/devices` (un-pair it there), and a new QR adds a second
device, as a QR always adds one.

**A repeat with an older code** (v0.32.1, #678, proposed). A code repeats only for the device it
is still the code of. Once the device is un-paired and paired again with a second code, a repeat
of the first pairing (its code and its retry secret, within its 5 minutes) is `409
pairing_code_used` and leaves the second pairing's token alone; a repeat of the second pairing
still pairs. The real server compares the code with the one the device was last paired with
(`Device.pairing_code_id`), and the mock does the same.

**The retry secret** (since v0.7, #321). Device ids are not secret: every order and shift
names one. So the code and the id alone would let someone who photographed the QR take the
new tablet's place during those 5 minutes. Before its first pairing request with a code, the
device makes 32 random bytes (`retry_secret`, 43 base64url characters) and keeps them until
an answer arrives; every repeat of that request carries the same secret. The server keeps
only the secret's SHA-256, stored when the code is spent. A repeat with the same `device_id`
and another secret is `409 pairing_code_used`, as for another device: it spends and counts
nothing, and the paired device keeps its token. The secret travels in the body, never in a
log. A new code means a new secret.

**The errors have names:**

| Status | `code` | The app says |
|---|---|---|
| 404 | `pairing_code_invalid` | That code is not valid: ask the manager for another. |
| 410 | `pairing_code_expired` | That code is too old: ask for another. |
| 409 | `pairing_code_used` | That code was already used: ask for another. |
| 409 | `device_id_taken` | Nothing: this `device_id` is already paired, to another location or restaurant or still here (a QR adds a device; it never takes over one that works), so the app makes a new `device_id` and tries again with the same code, which is not spent. No person is involved. Only `pair` answers it. |
| 429 | `rate_limited` | Too many tries: wait (the answer's `Retry-After` says how long). |
| 422 | `validation_error` | Not a Tamal pairing token, or the request is malformed: a bug in the app. |

**A limit on wrong codes.** A token cannot be guessed (2^256 values). The limit bounds junk
load and makes probing visible: after 5 unknown codes (`pairing_code_invalid`) in 10 minutes
from one network address, both calls answer `429` with `Retry-After` until the oldest of those
failures is 10 minutes old, also for a right code. Only unknown codes count: an expired or used
one was a real token (a person scanning an old QR), and a malformed one is a `422` that is not
counted. The real server adds a ceiling on wrong codes for all addresses together, which holds
back only addresses that already have a wrong code. Five and ten minutes are the mock's
`PAIRING_ATTEMPTS` and `PAIRING_WINDOW`.

**The folio prefix** is 1 to 6 capital letters or digits (`^[A-Z0-9]{1,6}$`), unique in the
location and never reused. The model enforces the form, so an app never has to refuse a
pairing after the code is spent.

**Un-pairing.** `DELETE /v1/devices/{id}` (with `devices.manage`) ends the device's token.
From then on every call with it answers `401 device_revoked`, which no other situation
answers, and so do the PIN session tokens that were given through it. The device stops
syncing and keeps what it has not sent. Paired again with a new code under the same device
id, it pushes it (the real server flags that work `identity_unverified`, section 5.7). The
device stays in `GET /v1/devices` with `revoked_at` until then.

**Which QR made which tablet** (v0.31.0, #653, proposed). `PairingCode.id` names the QR, and
`Device.pairing_code_id` is the id of the QR the device was last paired with (a new pairing of an
un-paired device replaces it; null for a device paired before v0.31.0). The manager's phone
matches its QR on screen to the tablet that appeared by this id, never by name and place. The id
is not the token: it pairs no one, and only people with `devices.manage` read it. **Active only:**
`GET /v1/devices?active=true` leaves out un-paired devices (`revoked_at` set); the default
(`false`) is as before. Paging is over the devices it returns.

**Renaming** (v0.25.0, #325, proposed). `PATCH /v1/devices/{id}` with `{"name": ...}` (with
`devices.manage`) changes the name `GET /v1/devices` shows, and answers the `Device`. A blank
name is `422`, a device out of scope `404`. An un-paired device can be renamed too. Last write
wins: `Device` has no version, and a name is cosmetic. The device keeps its id, folio prefix and
verifier key, so nothing it had not sent is flagged `identity_unverified`.

**Is the server there.** `GET /v1/health` needs no token. It answers `status`,
`api_version`, `min_app_version` and `server_time`: enough for "does the server answer", for
"must I update", and to notice a clock that is far off before selling with it.

### 5.9 Held sales and the Tamal start date

Since v0.6 (#312). A closed POS order becomes sales facts, the rows every report reads
(`docs/decisions/pos-sync.md`). Two things keep a sale out of them on purpose, and the back
office handles both. Models: `tamal_contracts.sales_review`.

**Held sales.** An order whose change was flagged `permission_missing`, `sync_conflict`,
`identity_unverified` or (since v0.16) `price_changed`, or merged into another while it still had
lines or payments, keeps its
last clean facts (none for a new order) until a person clears it. `GET /v1/sales/review` lists
those rows with the rest of the reconcile, by business date, filtered by `location_id`,
`start` and `end`. Each row (`SalesReviewItem`) says:

- why it is there: `reason` (`held`, `merged_away`, `payments_differ`, `unknown_item`,
  `refused`, `out_of_window`, `out_of_bounds`, `missing`, `stale`, `before_cutover`),
  `held_because` for a hold, and `why_es`, a plain Spanish line for the screen (since v0.21.2,
  #456, a held merge's line says that approving moves the products to the other order when both
  orders are paid, and the payment stays on this one; since v0.22.1, #485, the products go to the
  last order of the merge chain, only when this order is paid and that one is at this location
  and counts in the reports in full (no held row, no unknown item), and stay here otherwise; and a `merged_away` row's line says the
  order keeps its cancellations and, if it has one, its payment; the wording is proposed, ERMO
  decided the rule, not the text);
- the money: `total` and `paid` now, and `counted_total`, what the reports count for it today
  (null: nothing);
- `change_seq`, the version of the order the person is looking at;
- `action`: `clear` for `held`, `acknowledge` for `merged_away`, null for every other reason
  (a re-project, a push or support fixes those, never a click);
- `can_act` and, when false, `cannot_act_es`: whether this caller may take the action. The
  server works it out per row, so the app never copies the approval rule.

`before_cutover` rows are left out unless `include_before_cutover=true`: with no start date
every POS sale of the location is one.

`POST /v1/sales/review/{order_id}/clear` with `{"change_seq": n}` approves the order as the
person saw it and counts its sales as the order is now. If the order changed since the list
showed it, the answer is `409 version_conflict` and nothing is approved: show it again. The
order's next flagged change is held again; since #317 and #465 (server only, no field changed),
an order cleared only for `merged_into` and `price_changed` stays cleared while its money is as
cleared (a table move or a note keeps it).

A held merge (since v0.20, #457). A closed order held `merged_into` shows
`lines_go_to_order_id`: the order a clearance moves its lines into now, the end of its merge
chain (A merged into B and B into C gives C, while `merged_into_order_id` names B), when that
order's sale counts; null means the lines stay in this order. Send it back with the clear
(`{"change_seq": n, "lines_go_to_order_id": "<uuid or null>"}`): if the lines would now go
elsewhere, the answer is `409 version_conflict` and nothing is approved. An app that does not
send it showed only `merged_into_order_id`, so its clear is refused when the lines would go to
another order than that one (down a chain): since v0.21.1 (#472) with `426 upgrade_required`
("Para aprobar esta venta hay que actualizar la app.", proposed words), since reloading would
show the same row and get the same answer. Nothing is approved. Once cleared, the order counts no ticket and
no guests (its lines count in the other order), while its payments still count in the payment
breakdown's money (not its ticket count); if any order of
the chain changes so the lines would go elsewhere, it is held again.

`POST .../acknowledge` does the same for a
`merged_away` row: the list leaves it out until the order's money or the row changes again
(#460), and no sale changes.
Both answer `SalesReviewResult` (`outcome`, and `still_listed` when the order still has a row,
for example `payments_differ` after a clearance). Both take an `Idempotency-Key`, so a retry
after a lost answer gets the first answer instead of `409 not_held`. Both write an audit row,
refusals too.

**Held cash shifts** (since v0.8, #293). A shift held by `sync_conflict` (section 5.1 rule 6)
or, since v0.35 (#732, proposed), flagged `totals_mismatch` (a close with no `counted` rows or a `difference` that did not add up;
`held_because` `totals_mismatch`, a plain-Spanish "recount needed" `why_es`; a shift with both
flags shows `sync_conflict`) is listed with the orders, by business date, as a `ShiftReviewItem`: `kind` `shift` (an
order's row has `kind` `order`), `shift_id`, `status`, `reason` `held`, `held_because`
`sync_conflict`, the `opening_float` and `counted_cash` that stand today, `received` (each
tablet's first and latest opening and close, with the device and the time, and since v0.8.1
the standing recount, `Shift.recount`, when `received` no longer has it), `change_seq`, `action`
`clear`, `can_act` / `cannot_act_es` and `why_es`. It is cleared through the same
`POST /v1/sales/review/{order_id}/clear`, with the shift's id in the path and
`{"change_seq": n, "shift": {"opening_float": 150000, "counted_cash": 150500, "reason": null}}`:
the float and the count that stand from now on (`counted_cash` null for an open shift). Pick
one a device sent, the one that stands, or enter another one with a `reason`; otherwise
`422 validation_error`, as for a count on an open shift or none on a closed one. Since v0.12
(#368) the values that stand after an earlier clearance (the row's `opening_float` and
`counted_cash`, the resolution's) count as picked: keeping them needs no new `reason`, and
the earlier `resolution.reason` stays while a value it justified still stands, and since v0.13
(#417) `resolution.reason_by` is the person who wrote it (`resolution.by` is only the latest
person). A value that only the earlier resolution has, taken as picked, stands with no reason
on record when that resolution had none (a device's pick pushed out of `received` since): the
audit row says `stands_without_reason`. `shift` must be null for an order
(`422`). The rest is as for an order: `409 version_conflict`, `409 not_held`, the same `403`s,
the `Idempotency-Key`, and an audit row with both sides. The answer's `order_id` is the
shift's id. The decision is stored in the shift's `resolution` and the flag goes; the next
new value a device sends holds the shift again, and the resolution stands until the next
clearance. No sales fact changes.

**The Tamal start date** (cut-over date). Before it a location's Soft Restaurant data counts;
from it on, its Tamal sales do. `GET /v1/sales/cutovers` lists every location's
`LocationCutover`; `GET /v1/sales/cutovers/{location_id}` reads one. It says `status`,
`cutover_date` (the date a person set), `pos_counts_from` (the first day whose POS sales
count, or null), `first_paired_on`, `sr_sales_until` (the last day with Soft Restaurant sales
loaded: a new date must come after it), `can_set` with `cannot_set_es`, and `warning_es`.
`PUT /v1/sales/cutovers/{location_id}` with `{"cutover_date": "2026-12-01"}` sets or moves it,
`{"cutover_date": null}` removes it; the same date again changes nothing. The date commits
first; then the days it moves are counted again (seconds for a month of orders; a re-count cut
short is finished by the hourly job). No move is refused for its size. Since v0.11, while some
of those days are still being re-counted, every read says which, as the server finds them when
it answers: `recounting_from` and `recounting_to` (the first and last day that has POS orders, both or neither,
never after the location's business today; since v0.13.1 days with no order are not named) and `recounting_es`, the line the app shows
("Estamos recalculando las ventas del 1 al 3 de diciembre por el cambio de fecha de inicio. Las
cifras de esos días pueden cambiar mientras tanto."). The answer to a move names the days it
hands over, since its re-count runs after the answer; a later read names whatever is left: the
app shows whatever it gets. Until the re-count is done, sales totals leave those days out, detail that includes them (dishes, payments, cancellations) may still change, and the sales readers flag them
(`recounting`). It answers `409`:

| `code` | The app says |
|---|---|
| `sr_sales_on_or_after` | Ya hay ventas de Soft Restaurant cargadas hasta ese día: elige uno después. |
| `held_sales_in_range` | Hay ventas en revisión en los días que volverían a Soft Restaurant: revísalas primero. |

**Who may.** Reading needs `reports.read`. Clearing, acknowledging and setting the date need
`sales.review` (since v0.15: owner, admin and manager hold it; support and the POS roles do not,
so `x-permission` says so and an app hides the buttons from them; without it `403 forbidden`).
Then, clearing and acknowledging: owner, admin, manager;
setting, moving or removing the date: owner or admin only (ERMO's decision of 2026-12-08,
`ownerdate`, docs/decisions/pos-sync.md; see "Decided by ERMO" below). A PIN session may
read but never act (`403 forbidden`): `sales.review` is in `PIN_SESSION_EXCLUDED_PERMISSIONS`
(an approval needs the person's own account). A caller the
rule refuses gets `403 role_not_allowed` (the role may not do this at this location) or
`403 cannot_clear_own_hold` (they took part in the held order or cash shift, or that can't be
ruled out), and the read models already say so in `can_act` and `can_set`. The
`cannot_clear_own_hold` answer and the row's `cannot_act_es` carry one of three lines
(`tamal_contracts.sales_review`, since v0.10.2):

| When | The app says |
|---|---|
| They took part (opened, sold, discounted, voided, took a payment, authorized, opened or closed the drawer) | No puedes liberar una cuenta o una caja en la que participaste. Pídeselo al dueño o a un administrador. |
| No proven PIN says who made the change (`identity_unverified`), or the stored record can't be read | No podemos confirmar quién hizo este cambio, así que no puedes liberarlo. Pídeselo al dueño o a un administrador. |
| Their account has no staff row (PIN) linked at the location, so taking part can't be ruled out | Tu usuario todavía no está vinculado a tu PIN en esta sucursal, así que no podemos confirmar si participaste. Pídeselo al dueño o a un administrador. | Every operation covers only the caller's own locations (as
`GET /v1/me` lists them): the lists leave out the rest, and a `location_id` or an order of
another location answers `404 not_found`, as another tenant's row does. The database functions
behind these routes run as the backend and do not filter by location: the route does.

**Decided by ERMO on 2026-12-08** (since v0.12 this section says so; until then it read
"open"). The real API (`mermia_api.pos.sales_rules`) and the mock answer both rules the same
way.

1. *Who may clear a hold or set the date* (`pos-sync.md`, "Who may clear a held sale, and who
   may set or move a location's Tamal start date?"): `ownerdate`. A manager clears other
   people's holds but not one they took part in or can't be shown not to have
   (`cannot_clear_own_hold`), and only an owner or admin sets, moves or removes the date
   (`role_not_allowed`, `can_set` false for a manager). In the mock, `mock-manager` is the
   demo manager with her PIN linked at the location, `mock-manager-unlinked` a manager with
   no PIN linked yet (every manager on the real API until the staff API links them, #157).
2. *What a location with no date counts* (`data-model.md`, "What does a location with no
   Tamal start date count?"): `warn`. No POS sale counts until a date is set: `status`
   `not_set`, `pos_counts_from` null and `warning_es` set, the notice the app shows. The
   value `from_first_pairing` (the other option, `autostart`: POS sales counting from the
   first pairing) stays in `CutoverStatus`, since removing it would be a breaking change,
   but no server answers it.

### 5.10 Facts the server makes

Since v0.47.0 (#870, proposed). Until v0.47.0 every fact of an order came from a device. A QR payment
(section 9), its two events, and a refund's reversal come from the server, after it checked them with the
payment provider. They merge into the order by the rules of section 5.1, exactly like a push:

- **Who.** `created_by` / `by` is the location's system actor ("Pago con QR"): a staff row of kind `system`
  that cannot log in by PIN or account and holds only `pos.pay`. `device_id` is the location's system device
  ("QR"), a `pos_device` row with no token that cannot pair, push or pull. Both ids travel in
  `PosSettings.qr_system_actor_id` and `qr_system_device_id`; the app trusts a `qr_checkout_*` event only
  when its `device_id` is the system device.
- **How it merges.** The server runs `merge_push` with the stored order plus the new fact, with proof checks
  off (`proof_keys=UNCHECKED`: the stored order was checked when it arrived, and the new fact is the server's
  own). The system actor is one of the location's staff in every merge, a device's push included: a device
  pushes whole documents, so a pulled order carries the server's facts back, and they must not raise
  `unknown_staff` or `permission_missing` then either (proofs are checked only on facts new to the server).
  The money rules, the flags (`sync_conflict` for a check paid more than it owes, or a live payment on a
  cancelled order) and the sales facts work unchanged.
- **By id, once.** The payment's `id` is generated when the checkout is created and kept on the checkout, and
  each event's id is fixed per checkout, so every repeat of the provider's webhook, and a reconcile that
  finds the same capture, unions to the same facts (section 5.1). A set-once fact (the reversal) keeps the
  earliest.
- **Before the capture.** The payment is written at the capture decision, under the order's lock and
  before the provider is asked to capture, so no second decision on the check can miss it. If the capture
  then fails, the server reverses the payment with the system actor and reason `capture_failed`.
- **Never refused.** Money that was captured is stored whatever the order looks like now: closed,
  cancelled, merged away, or the check no longer in the split (the check stays while a payment points at
  it). A capture the server did not decide (made in the provider's dashboard) is still written, by the system
  actor, and the order is held for a look.
- **The fields.** `method: qr`; `amount` is the check's `due` at the start (without tip); `tip` the guest's;
  `reference` the provider's payment id; `created_at` the server's time of the capture decision; `shift_id`
  the location's latest open shift then, or with none open its latest opened shift (a payment after its
  close, section 5.5 rule 3). It is not cash: it never counts in expected cash, and the shift report lists it
  and its tips by method (except one of an order marked `device_qr_fact`, which it lists apart, in review:
  section 5.5).
- **A refund.** A manager's refund in Tamal (section 9) checks the manager's proof (subject `qr_refund`)
  when it is asked for, then writes the reversal with the manager's `by`, `authorized_by` and proof, `at` the
  instant the PIN was typed, and reason `qr_refund`, once the provider confirms. That stored proof checks
  out only as `authorization_message(authorized_by, asking device, "qr_refund", payment_id, at)`: whoever
  checks stored reversals later (#879, an audit) picks the subject `qr_refund` for reason `qr_refund` and
  `reversal` for every other reason. A full refund made in the provider's dashboard
  writes the reversal with the system actor and reason `provider_refund` and holds the order; a partial one
  writes no reversal (a reversal is whole), raises an alert and holds the order.
- **What a device must not send.** A device never writes a `qr` payment, a `qr_checkout_*` event or a
  reversal of a `qr` payment (a refund goes through the refund route, section 9). One whose id (or, for a
  reversal, whose payment's reversal) the server does not hold yet, arriving in a device's push, is kept (a
  push is never refused for it) and flagged `permission_missing`, since no person holds the right to make
  it; the same facts sent back as pulled raise nothing (proposed; built in #879: `merge_order` flags it, and
the server's own facts go through `tamal_pos_core.merge_server_facts`).
  Since v0.52.0 (#903, proposed) such an order also carries the flag `device_qr_fact`, which describes what
  happened (like `price_changed`): the server sets it, ignores it on push and keeps it with the order, and an order
  that carries it is `permission_missing` on every merge. A device therefore cannot wash the hold out by
  removing another cause or by sending no flags, and a hold of another cause on an order that holds only the
  server's own QR facts clears with that cause. A person's clearance acts on the hold as for any other flag
  (section 5.9: the order is held again on its next flagged change). The app only reads `flags` as a list of
  names; the order already carries `permission_missing`, so nothing in it depends on knowing the new one.

### 5.11 A dish sold out from a device (v0.58.0, #1244, proposed)

`MenuItem.is_available` is per location. A manager marks a dish "agotado" (or "hay de nuevo") on a
tablet with `PUT /v1/pos/menu-items/{menu_item_id}/availability`, device token, body
`ItemAvailabilityRequest` (`is_available`, `changed_at`, `authorized_by`, `authorization_proof`),
answer `200 ItemAvailability` (`menu_item_id`, `is_available`, `changed_at`, `applied`). Decision D4:
a manager's PIN every time, no new waiter permission.

- **The proof** (section 5.7) signs `authorization_message(authorized_by, device, subject,
  menu_item_id, changed_at)` with the subject `item_sold_out` for `is_available: false` and
  `item_available` for `true`: a proof that marked a dish never puts it back, and no other proof
  (a void's, a discount's) marks one. `authorized_by` needs `pos.sold_out` (since v0.145.0; `pos.void`
  before, and every role that holds `pos.void` holds it) at the device's location. A proof
  that does not check, or a person who may not: `403 forbidden`, nothing changes. A dish that is not sold
  at the device's location: `404`.
- **Or the cook's own PIN session** (v0.145.0, #1664, proposed, recommended default "cocina-agota"). The
  cook knows first when a dish runs out, so a person who holds `pos.sold_out` (the kitchen role, and
  owner, admin and manager) marks it from Cocina with no manager's PIN: the body carries `pin_session`,
  the PIN session they typed their PIN in (section 5.7), in place of `authorized_by` and
  `authorization_proof` (one way or the other, never both or neither: `422`). The server checks that
  the session names this device, that its proof checks with this device's keys, that it holds no
  different or `identity_unverified` session with that id, that `changed_at` is at or after
  `started_at` and within `pin_session_max` (12 hours) of it, and that its own clock as the mark
  arrives is still within those 12 hours plus the clock skew tolerance (a tablet cannot choose the
  server's clock, so an old or stolen session stops marking when its window ends; the push's rule for
  every act, #1098). Then the person needs `pos.sold_out` at the device's location. Any of these
  failing: `403 forbidden`, nothing changes. The audit row names the session's person. The rule is
  `tamal_pos_core.availability.kitchen_mark_in_window`, with the clock rule `mark_stands`, and the
  shared vectors `packages/api-contracts/vectors/item_availability.json` hold the database to it.
- **The clock decides.** `changed_at` is when the PIN was typed, by the device's clock, and it is this
  fact's own clock (like `changed_at` of an order's facts, section 5): the change with the latest one
  wins, whatever the order of arrival. A change with an older clock than the one that stands answers
  `applied: false` with what stands, and the tablet shows that. At an equal clock, sold out wins,
  so the answer does not depend on the order of arrival. The back office's `PATCH /v1/menu/items/{id}`
  counts as a change at the server's clock. A `changed_at` more than 5 minutes ahead of the server's
  clock is refused with `422 validation_error`, never moved to the server's clock (a moved clock would
  let one old proof beat every later mark each time it is resent), so a wrong tablet clock cannot pin a
  dish for good. There is no limit on how old a `changed_at` may be: a
  mark made offline goes whenever the tablet is back, and may lose.
- **Safe to send twice** (the same change gives the same answer); no `Idempotency-Key`. Every applied
  change of the value writes one audit row (`menu_item.availability_set`: who authorized it, on which
  device, the clocks); a repeat or a loser writes none. The dish reaches every device's next pull
  through the menu item's `is_available` (the `menu_item_location` sync trigger).
- **What the client does.** It marks the dish on its own screen at once and keeps the mark, with the
  manager's proof, until the server answers (any `200`, applied or not: the answer's `is_available`
  stands), sending it with the other pending work, one request at a time per dish in clock order. It
  keeps showing its own mark over a pull's older copy while the mark waits. A dish already on an unsent
  order stays on it (only new additions are refused). An answer of `403`, `404` or `422` drops the mark
  and puts the dish back as it was, telling the person; a network or `5xx` failure keeps it for the next cycle. Limit: 60 requests a minute
  per device (`429` with `Retry-After`).
- Not a push fact: the sale facts and their merge (`merge_push`) are unchanged.
- **"Por hoy" or "Hasta que lo quite"** (v0.178.0, #1728, proposed, recommended default
  "agotado-por-hoy"). A sold-out mark carries `until`: `day_end` ("Por hoy", the default and what a
  mark of an older app means) or `removed` ("Hasta que lo quite"; a manager's proof signs the subject
  `item_sold_out_kept`, so a proof of "Por hoy" is never sent again as one that never ends). "Por
  hoy" ends by itself at the start of the location's next business day after `changed_at`: its
  `business_day_cutoff` in its time zone, the boundary the corte uses, never midnight and never the
  tablet's clock (`tamal_pos_core.availability.sold_out_ends_at`, `app.sold_out_ends_at`). The
  server decides it and writes it on the mark (`sold_out.ends_at`); nothing runs at night and
  nothing is rewritten at the boundary: every read asks `shown_available` with the server's clock, so
  `MenuItem.is_available` and `ItemAvailability.is_available` read true from then on, and a mark of
  an earlier business day that arrives late is stored and reads true at once. A device shows a dish
  for sale once `sold_out.ends_at` has passed on its estimate of the server's clock (the pull's
  `server_time`), and a later pull or snapshot says the same. At an equal clock sold out still wins,
  "Hasta que lo quite" wins over "Por hoy", then the greater `by` (who marked), so every order of
  arrival ends the same. `MenuItem.sold_out` and `ItemAvailability.sold_out` (`since`, `ends_at`,
  `by`; null while for sale) say who marked it and when, for the "Agotados" list. The back office's
  `PATCH` keeps a mark until someone puts it back (`ends_at` null, `by` null). The audit row says
  which way the mark came (`via`: `manager_pin` or `pin_session`, with `pin_session_id`; #1671),
  `until` and `ends_at`, and a change of `until` alone writes one too. A dish sent at or after its
  mark ended raises no `sold_out_sent` (the push reads `sold_out_ends`). Shared vectors
  `packages/pos-core/tests/vectors/sold_out_day.json` (pos-core, the mock, the database, the tablet).

### 5.12 A take-out for later (v0.160.0, #1649, proposed, recommended default "para-cuando")

A cashier says when the guest comes ("¿Para cuándo?": Ahora, 15, 30 or 45 min, or another time).
The device writes `Order.pickup_at` on its own clock, moves `changed_at.pickup` and writes
`pickup_due_at: null`; "Ahora" writes `pickup_at: null` (with the clock).

1. **The server's clock decides.** When the server first holds a change of `pickup_at` (a new
   instant or a new clock), it writes `pickup_due_at` = `pickup_at` + (its receive time −
   `PushRequest.sent_at`): the same instant on its own clock, whatever the tablet's clock read
   and however long it was offline. A later push carrying the same change keeps it; what a device
   writes there is never read. Any order of arrival ends the same (`tamal_pos_core.pickup`).
   `PushRequest.sent_at`, and the answer, are first held inside the calendar (section 5.2), so a
   reset or hostile clock moves only that order's fire time and never breaks the push.
2. **Held from the kitchen** (`held_from_kitchen`): a take-out (`channel: takeout`; a pickup time
   on any other order holds nothing) with `pickup_at` and no
   `kitchen_fired` event is on no Cocina screen until the server's clock reaches `fire_at` =
   `pickup_due_at` − `KITCHEN_LEAD_MINUTES` (15), and stays held while `pickup_due_at` is null (the
   server has not answered for it: an offline tablet keeps it and shows its time; the kitchen gets
   it once it syncs, at once when the fire time already passed). Its lines are sent as usual
   (`sent_at`, `sent` events): only the screens wait. Cocina lists held orders under "Programados".
   The tablet reads the same rule (`apps/app/src/local/pickup.ts`, vectors
   `packages/pos-core/tests/vectors/pickup.json`) on the server's clock (`server_time`).
3. **"Mandar ya"**: an `OrderEvent` of kind `kitchen_fired` (`data` `{}`), added like any event;
   the earliest stands and nothing holds the order again. Its `by` needs `pos.sell` (stored and
   flagged `permission_missing` without it, never refused).
4. **Paper**: the tablet that sent the dishes prints their kitchen ticket when the hold ends, once,
   with "RECOGE 13:40" (the time from `pickup_due_at`, else `pickup_at`).

### 5.13 A dish kept back from Enviar, "En espera" (v0.166.0, #1714, proposed, recommended default "en-espera")

A waiter keeps a dish back from the send (the mains while the starters go): the device writes
`OrderLine.held: true` and moves `changed_at.hold`; letting it go writes `false` with a new clock.

1. **On hold** (`tamal_pos_core.line_hold.on_hold`): `held` and no `sent_at`, no `void` and no
   `superseded_by`. A send of the line ends its hold without touching `held`, so a tablet that
   held the dish and one that sent it end the same in any order of arrival.
2. **Merge**: a changeable fact (section 5.1): the later clock wins; no clock is older than any
   change; equal clocks keep `true` (the value that sorts last as text, as every clocked fact).
3. **What the device does**: Enviar sends the dishes not on hold; "Enviar en espera" sends the
   held ones, worked out from the order as saved when the tap's turn comes (a dish let go or added
   just before goes instead, and the note says the held ones are still waiting; Enviar just after
   the last dish to go was held sends nothing and says so); "Enviar y cobrar" sends all. Since #2170 (proposed, recommended
   default, waiter loop r134) closing a paid bill sends only the dishes not on hold, and a send never takes a held dish of
   a closed order: Cobrar and Cuenta on a table with held dishes, when the payment can close the bill (at most one check
   still owes), ask first ("Hay 2 platillos en espera · $110.00"), and either send them ("Enviar y cobrar") or take them
   off the bill as unsent lines ("Quitar y cobrar", offered only when every one can come off); "Cobrar sin enviar" is not
   offered for them. Leaving the order asks about
   unsent dishes not on hold only, and that sheet's Enviar sends those. A changed dish (`replaces_line_id`)
   keeps the hold of the line it replaces; a tap of the same dish is a line of its own, never
   joined to a held one. A join's copy keeps `held` and its clock (a hold the other tablet taps
   after the joining tablet took its copy is not carried over yet, #1719).
4. **The server** stores and merges it, and never refuses a line for it; the hold says nothing
   about money or the corte. One flag (#2170): a held line sent while its order was closed, or
   still on hold on a closed order (`held_on_closed_bill`, section 5.2,
   `tamal_pos_core.line_hold.on_closed_bill`), is stored as pushed and flagged for a manager.
5. The tablet reads the same rule (`apps/app/src/local/lineHold.ts`, vectors
   `packages/pos-core/tests/vectors/line_hold.json`).

### 5.14 A combo's parts at their own stations (v0.171.0, #1725, proposed, recommended default "combo-por-estacion")

A combo is a dish with modifier groups (a kids' menu: Platillo, Bebida, Postre). Its drink is made
at Barra, its dish at Cocina.

1. **Where an option goes.** `ModifierOption.station_id` names the station of that option's part;
   null means the dish's station. The menu API refuses a station that is not the tenant's
   (`422`, `details[0].field` `options`). The snapshot gives it only to a device at that station's
   location and only while the station is active (a chain's other locations, or an archived
   station, read null: the option goes with the dish there; a station per location for an option
   is a follow-up). Options are written as a whole list, so an edit that leaves `station_id` out
   clears it: a menu editor sends it back.
2. **The sale.** The device copies it onto `LineModifier.station_id` only when it differs from the
   station the dish goes to on that device (its own when the device knows it, else the first
   kitchen station); null otherwise. One line, one price: the money rules are unchanged.
3. **Parts.** A line's parts are its own (the dish's station) and one per other station its
   modifiers name. A line with no such modifier has one part and reads exactly as before.
   `tamal_pos_core.combo_parts` (`part_stations`, `part_of`, `parts_of`) and the tablet's
   `apps/app/src/local/comboParts.ts` read the same rule (vectors
   `packages/pos-core/tests/vectors/combo_parts.json`). A station id that is not in canonical
   form, or not one of the line's parts, is the line's own part.
4. **Enviar.** The device sends each station its part: one `sent` event per station naming the
   line, and the line's `sent_at` set once. A sent line that no `sent` event names took a new id
   after it was sent (a part void, a join, a move, a fold): every part of it counts as sent, so a
   part still owed then (its ticket timed out) is not asked about again. A part still owed goes
   with any Enviar, "Enviar en espera" too: its line was sent, so no hold (section 5.13) keeps
   it. Each ticket shows the combo's name, the table and only the options of its part.
5. **Listo.** A `kitchen_ready` at a station marks that station's part. The line is ready
   (`kitchen_ready_lines`) when every part is marked by a counted "Listo" not taken back;
   `kitchen_ready_parts` gives the parts. A table's tile counts the parts at its kitchen-kind
   stations (#1543), each as one plate; a part at Barra (kind `bar`) is not on the tile.
6. **Rehacer.** `line_remade.data.station_id` names the part made again (the drink: Barra). A
   remake of a line with more than one part replaces nothing: it is a REHACER of its own (replacing
   only the open ticket of that part is a follow-up).
7. **Cancelled.** Each station that got a part gets the cancellation with only its part.

A device that may sell can push a line whose option names another known station: that option then
shows only on that station's ticket. It changes no money and hides no dish (the dish still goes to
its own station); the server stores it as it does any pushed sale.

Not in this version: marking one option sold out ("Agotar" stays per dish, so a combo whose drink
ran out is changed in the menu), option allergens, and the menu editor's "Sale por" field.

### 5.22 A free table held or out of service (#1923, proposed, recommended default "apartar-mesa")

A table document (`Table`, catalog) carries two facts a tablet can change, each with its own clock:

1. **The hold** (`Table.hold`, null when never set): `held`, `held_for` (a time "HH:MM" in the
   location's day, or null), `name` (at most 24 printable characters, or null), `changed_at`, `by`
   (the staff id). Taking the hold off writes `held: false` with no time nor name.
2. **The service** (`Table.service`, null when never set): `out_of_service`, `changed_at`, `by`.
3. **Writing.** `PUT /v1/pos/tables/{table_id}/marks` with `TableMarkRequest` (`kind` `hold` or
   `out_of_service`, `on`, `held_for` and `name` only with a hold put on, `changed_at` and the
   person's `pin_session`, proven as in section 5.11). It answers `TableMarks`: both facts as they
   stand and `applied` (false when a later change already stands; the answer is still 200). The
   hold needs `pos.sell`, the service `pos.void`, held by the session's person at the table's
   location: `403` otherwise, or for a session that is not this device's, unproven, or out of its
   window. `404` for a table that is not an active one at the device's location; `422` for a
   `changed_at` more than 5 minutes ahead of the server's clock or a malformed body. The name is
   cleaned (printable characters, whitespace collapsed; empty is null) before the 24-character
   limit applies.
4. **Merging.** For each fact the later `changed_at` stands. At an equal clock the server and the
   tablet compare a fixed tuple, the larger standing, an equal one standing too: the hold
   `(changed_at, held, held_for or "", name or "", by or "")`, the service
   `(changed_at, out_of_service, by)`, strings by code point. Any number of tablets in any order
   of arrival end the same (`tamal_pos_core.table_marks`, the tablet's
   `apps/app/src/local/tableMarks.ts`, vectors `packages/api-contracts/vectors/table_marks.json`).
   A stored change reaches every tablet as a table upsert on the next pull.
5. **Seating.** A device that seats a held table sends the hold's clear itself (`held: false`) when
   the person confirms. The service is not changed by seating. A sale on a held or out-of-service
   table is stored as any sale: never refused nor flagged for it.
6. **Privacy.** The name is the hold's only personal data. It is never logged; the audit row says
   only whether one was given.

Not in this version: a reservations book (v1.1, #1938) and a hold that ends by itself (#1939). The tablet's
"Cambiar de mesa" pick does not offer a held or out-of-service table as a target.

### 5.16 A guest asks for a factura (#1904, proposed, recommended default "nota-factura")

Until Tamal makes CFDI invoices (#215), a device writes down a guest's invoice data so a manager
makes the factura later. It is personal data (an RFC and an email), so it is not part of the order:
it has its own route, its own table and its own readers.

1. **Capture.** `PUT /v1/pos/factura-requests/{id}` with the device's token. The id is made on the
   device; the body (`FacturaRequestIn`) names the order, the check when there is one, the RFC, the
   email, optionally the name or business name, the postal code and the SAT tax regime code, when
   and by whom (`requested_by`, the person at the tablet). The tenant and location are the
   device's. A device writes it offline and sends it after the orders of its push cycle.
2. **Added by id, never refused.** A new id is stored (`applied`); an id the server already holds
   answers `unchanged` and nothing is rewritten. Only a field over its length is `422`. An RFC that
   is not 12 or 13 characters of the SAT's shape (`tamal_contracts.factura.rfc_ok`), an email or a
   postal code that does not read, or an order the server does not know yet, is stored and flagged
   (`FacturaFlag`). The generic RFCs `XAXX010101000` and `XEXX010101000` are valid. The answer
   (`FacturaRequestAck`) never repeats the data, and no `422` message or detail does either.
3. **Readers.** `GET /v1/factura-requests` (`status`, default `pending`, oldest first) needs
   `pos.reopen` (owner, admin, manager; by account or PIN): `finance.read` holders are among them.
   A waiter, cashier, cook or support gets `403`, and the database's row-level security reads them
   nothing. Each row carries the order's folio, table and total (the check's total when it names
   one, and no total when it names a check the order does not have), who asked and, once done, who marked it.
4. **Done.** `POST /v1/pos/factura-requests/{id}/done`, with the device's token and, in the body,
   the PIN session the manager typed on that device (`FacturaDoneIn`). A PIN session may not write
   outside `/v1/pos/*` (section 5.7), so the session is checked as the cook's is for a sold-out mark
   (section 5.11): it names this device, its proof checks with the device's keys, the server holds
   no other or flagged session with its id, and the server's clock is inside its window; its person
   must hold `pos.reopen` at the device's location. Else `403`; a request of another location is
   `404`. Done is once: a second call answers the request as it stands.
5. **Never elsewhere.** The data is not in the order document, a pull or a snapshot, the audit log
   (marking done writes a row with no personal data), a log line or a trace, and the agent's tools
   never read it (`CLAUDE.md`: no RFCs to the LLM). The device keeps it only until the server
   answers: then it keeps only that the check has a factura asked for ("Factura pedida").

Not in this version: the CFDI itself (#215), a QR on the ticket for the guest to invoice on their
own (follow-up), and the request on a closed bill from "Cuentas cerradas".

### 5.15 A take-out paid before pickup, "Entregar" (#1817, approved by ERMO 2026-12-27, "para-llevar-en-mesas")

A guest pays a take-out before it is ready (a transfer, say). The bill closes as always; the bag
has not gone yet.

1. **Waiting** (`tamal_pos_core.handed_out.awaiting_pickup`): an order with `channel: takeout`,
   `status: closed` and no `picked_up` event. Mesas lists it in "Para llevar" (the tablet: closed in
   the last 12 hours, as "Cuentas cerradas"). An open take-out, a table's order and a quick sale
   (`counter`) never wait. Nor does a take-out its dish refunds gave back in full (proposed with
   the #1857 merge: the bill less every standing refund's `amount` is $0.00 or less,
   `given_back_in_full`, as "Devolver toda la cuenta" leaves it): nothing is left to hand over, so
   it shows in "Cuentas cerradas"; one dish given back leaves the rest waiting.
2. **"Entregar"**: an `OrderEvent` of kind `picked_up` (`data` `{}`), added like any event to the
   closed order, which is never reopened for it. Set once: the order was handed over at the
   earliest one (`handed_out_at`); nothing takes it back, a later one changes nothing, and a cook's
   `kitchen_ready` before or after it changes nothing either, so any devices end the same in any
   order of arrival. Its `by` needs `pos.sell` (stored and flagged `permission_missing` without it,
   never refused); no manager's PIN. A marked (`unproven`) or flagged one still counts, like
   "Mandar ya": it moves a card on the floor and no money.
3. **"+ Agregar"**: a new take-out (its own id, folio, checks and payments, paid on its own) whose
   `opened` event carries `data.add_on_of`, the id of the waiting bill it goes out with (`add_on_of`:
   the earliest `opened` event's, only an id in canonical form that is not the order's own). Stored
   as sent; the server reads nothing from it. The paid bill is never touched, so no PIN is asked.
4. **What the device does**: a take-out paid at the counter when the kitchen has nothing left for it
   (every dish sent to a kitchen station counted "Listo", or none sent there) writes its `picked_up`
   with the payment, in the same save: the guest is there (so does #1854's close at $0.00, proposed
   with the #1858 merge; such a bag that waits reads "Cerrada sin cobro"). A "+ Agregar" bill never does; it waits
   with its bill, and "Entregar" on the card writes one `picked_up` on each bill of it.
5. **Shared vectors**: `packages/pos-core/tests/vectors/handed_out.json` (pos-core, the tablet's
   `apps/app/src/local/handedOut.ts`).

### 5.19 Cambiar forma de pago on a closed bill (#1829, proposed, recommended default "cambiar-forma-de-pago")

A guest paid in cash and then wants to pay by card (or the other way round). Before, a manager
reopened the bill, reversed the payment and charged again: 17 taps and two PINs. Now one manager's
PIN changes the payment on the closed bill, which is never reopened.

1. **Two facts.** The device adds, never rewriting anything: the payment's `reversal` with
   `reason_code` `change_method`, `by` the person signed in and `authorized_by` a manager with the
   usual reversal proof (section 5.7, subject `reversal`); its `at` and `by` say when the payment
   was changed and by whom. And a new payment (`Payment.replaces_payment_id` naming the reversed
   one) of the same check, `amount`, `tip` and drawer (`shift_id`), another method (`card`,
   `transfer` or `cash`; never `qr`, on either side), `created_by` the reversal's `by` and
   `created_at` the reversed payment's own `created_at` (to the millisecond): the guest paid then,
   so the business day, the waiter who held the table (her tip and sale, section 5.5) and every
   rule that reads when a payment was taken read the same as before. Cash is carried as handed
   over (`tendered` = amount + tip, `change` 0). A big carried tip (#858) is allowed by the same
   PIN (`tip_approval` for the new payment, signed at its `created_at`). The server looks up the
   PIN session behind such a new payment at the reversal's `at` (the reversal's own act checks it
   there too; the earliest of the one it holds and the pushed one, the one the merge keeps), and
   only for the one new payment paired with each replaced payment (`change_method.change_pairs`:
   the lowest id, as the tablet); a half pushed alone is looked up at its own `created_at`. New
   cash is the waiter's at the table (`at_table`) only when the person changing it held the
   table when the guest paid (`waiter_at`, read on the merged order with the server's marks: its
   header, the hand-overs it holds even if a push leaves one out, and, only when the replaced
   payment is new in the same push, new ones once proven, #1602; a hand-over a push brings
   backdated before a payment the server holds moves nothing); otherwise the server stores it
   as drawer cash
   (`table_cash_cleared`, section 5.5), as the tablet writes it.
2. **Only in the drawer that took it.** The drawer that received the payment gives it back, so the
   device offers the change only while that drawer's shift is open and it is the one the device
   pays into; a payment of another register's drawer or of a closed shift is changed by reopening
   the bill (held as before). Nor when a tip payout already paid the payment's tip to the waiter
   (#1592): the new payment's tip would be owed again. The server reads the new payment of a
   whole change as taken at its reversal's `at`, on the device it stamped on the reversal
   (#1485): a push that completes a change (either half may come first; read on the merged
   order) made after its drawer closed, or on another device than the drawer's, is flagged
   `shift_closed`, and the closed shift's report lists it in `after_close` as paid then (its
   money is still counted in that drawer: #1850). A `change_method` reversal the server holds
   that a push brings back different (an earlier `at` replaces it, set once) is flagged
   `totals_mismatch` from any device, its own included.
3. **A whole change is no reversal on a closed bill.** `tamal_pos_core.change_method.changed_payments`
   (the tablet's `changedPayments`, shared vectors `packages/api-contracts/vectors/change_method.json`)
   gives the payments replaced by a whole change, as in rule 1. Their reversals are not "a payment
   reversed while the order stood closed" (section 5.2, `sync_conflict`); anything short of rule 1
   (another tip, amount or drawer, the same method, another millisecond or person, another
   reason, the new payment missing) still is. Read from the merged document alone: any order of
   arrival ends the same.
4. **The manager's permission is the server's.** A `change_method` reversal needs an
   `authorized_by` who holds `pos.void`, whoever is signed in (a manager signed in types her own
   PIN), and a `by` who holds `pos.pay`; without one, or with someone without it, the order is
   stored and flagged `permission_missing`. The new payment's `created_by` needs `pos.pay`, as any
   payment.
5. **Two devices.** Each fact merges as it always has: the earliest reversal stands, payments are
   added by id. Two devices that change the same payment offline both keep their new payments
   (each charged the guest): the check is paid twice and the bill is held (`sync_conflict`, and
   `totals_mismatch` for the two reversals) for a person, as for any double charge. A device that still holds the closed copy changes nothing.
6. **The money follows with no rule of its own.** The reversed payment leaves its drawer, the
   corte and the method totals as any reversal; a waiter's cash at the table that is reversed is
   no longer hers to hand over, and cash a drawer already received is given back from that drawer
   (#1824's rules). The new payment counts as any payment in the same drawer, its tip still the
   waiter's.

The server never refuses any of it. Minimum app version unchanged: an older tablet reads the change
as a reversal and a payment. Not in this version (follow-ups): the server flagging a change whose
tip a payout already paid (only the device checks it, #1842), a PIN proof that also signs the new
payment's id, method and drawer (#1843), and a late change's money leaving the closed drawer
(#1850).

### 5.17 A dish moved to another station, "Pasar a…" (#1811, contract note TM-1811, approved by ERMO 2026-12-27, "pasar-a-estacion")

A drink whose menu slip says Cocina reaches the kitchen screen. The cook moves it to Barra with
`kitchen_moved`, an order event added by id like any other: never a rewrite of the line.

1. **The fact.** `kitchen_moved.data` is `{line_id, from_station_id, to_station_id}`, ids in
   canonical form; `by` needs `pos.kitchen` (`permission_missing` otherwise, stored as always).
   `from_station_id` is where the device saw the dish (information only).
2. **Which moves count.** A move counts by "Listo"'s rule (counted unless `unproven` and not
   vouched; never by a person the staff list shows without `pos.kitchen`; a person off the list
   still counts) and only when its line exists, was sent (`sent_at`), has no part at another
   station (section 5.14: a combo is not moved), and `to_station_id` differs from the station the
   dish is at when the move happens. Moves are read in order of `at` in whole milliseconds, ties to
   the higher event id; the dish is at the `to_station_id` of the last counted move, else at its
   own station. "Deshacer" is a move back (a new event).
3. **A dish already done stays.** A move does not count once a counted `kitchen_ready` not taken
   back (section 5.6, a recall's line cut applied) names the dish at the station it is at, dated
   at or before the move (any station's while it was never moved). Tablets refuse it first and
   say why; the server reads it the same way whatever arrives first.
4. **Listo after a move.** Once moved, only a `kitchen_ready` whose `station_id` is the station the
   dish is at now marks it ready; a stale "Listo" at the old station does not.
5. **Shared reading.** `tamal_pos_core.line_stations` and `kitchen_ready_lines` (server) and the
   tablet's `movesOf` / `readyLineIds` (`apps/app/src/local/kitchenMoves.ts`) read the same rule;
   vectors `packages/api-contracts/vectors/kitchen_moves.json`, every case in every order of
   arrival.
6. **Where it goes.** The dish leaves its first station's screen and shows on the new one as a
   ticket of its own ("Pasó de Cocina", "De otra estación" when the first station is unknown),
   aged from when it was sent, with its note and allergy; it prints there ("PASÓ DE COCINA") once
   the cook's "Deshacer" time is over; a "Rehacer" of it goes there; the waiter's order reads
   "Enviado 17:14 · En Barra". A failed print is `print_failed` with `ticket.move_id` and
   `line_ids: []` (Enviar owes nothing).
7. **The server checks the station.** A `kitchen_moved` whose `to_station_id` is not a station
   of the device's location (another location's or tenant's, unknown, not canonical) flags the
   order `sync_conflict`; it is stored, as every sale is. Archived stations of the location count
   as its own (as tables do, TM-850): flags are worked out again on every push, so a move made
   before its station was archived holds nothing later. A tablet shows a dish moved to a station
   it does not have (unknown or archived) at the location's first kitchen station, as a ticket of
   its own that prints there; its `kitchen_ready` names the station the move names (rule 4).

It raises the minimum app (min_app note TM-1811): an older tablet does not read `kitchen_moved`, so its Barra never shows the
dish and its Cocina keeps it. Follow-ups: "¿Siempre a Barra?" to fix the menu slip (#1818); reprint,
cancellation and the table's tile at the new station (#1819).

### 5.21 Cambiar extras on a sent dish (#1831, proposed, recommended default "cambiar-extras")

A guest drops the avocado (+$20) from a dish the kitchen already has. "Rehacer" never changes the
price, so the change of extras is its own action, made only of facts rule 2 of section 5.3 already
has. No field is new and nothing needs a migration.

1. **The facts.** The device voids the old line L (`void.reason_code` `"cambio_extras"`,
   `void.note` the change's words, `was_prepared` false, `authorized_by` and its proof only when a
   manager allowed it) and adds a new line N: the same dish, whole quantity, `sent_at`,
   `round_id`, check, seat, allergy and note as L, the new `modifiers`, `created_at` the void's
   `at`, `created_by` the void's `by`, no `replaces_line_id`. Both are added by id and never
   rewritten. N is L's change when it is the remainder of L's void (section 5.5: the line the
   same person made at the void's instant) and keeps every unit of it (the same whole quantity):
   `tamal_pos_core.voided_qty.change_of`, the tablet's `changeOf`. A line sold by weight, with a
   discount or a price approval, is never changed this way. A remainder is one to one and never
   back (since #1831, for partial voids too): the only line so shaped, made after the voided
   line, and claimed by no other voided line; otherwise the void took its whole line (an
   ordinary void, with `pos.void` and the corte's whole amount). The server checks only what
   moves money; the check, seat and note are the device's to copy.
2. **The bill.** N's amounts are the new price; the check owes it at once. A paid check is never
   left owing less than nothing (the device refuses that change).
3. **Who may.** A change that keeps or raises the price needs only `pos.sell`: its void is exempt
   from `pos.void` (`free_changes`). A change that lowers it is a void like any other: `pos.void`
   held by `by` or `authorized_by`, with the same manager's proof (`void`, the line). Without it
   the push is stored and flagged `permission_missing`, never refused.
4. **The corte.** A change counts as a void only when the price went down, and then for what it
   went down by (`change_drop`: L's gross less N's), with L's whole quantity on the detail row.
   `voided_qty` is 0, so no unit counts as voided.
5. **The kitchen.** N keeps L's `sent_at`, so it stays on the same ticket in Cocina with its
   first time, marked "CAMBIO: sin aguacate" (removed options first, `sin <name>`; then `con
   <name>`, or `con N x <name>`, and `N x <name>` for a count that changed). Not yet made: the
   paper is a ticket that replaces the earlier one (`REHACER`, `REEMPLAZA al anterior`, "CAMBIO:
   SIN AGUACATE"); no cancellation prints. Already made (a counted Listo or a `served` names L or a
   line it replaced): the device also adds a `line_remade` on N (`note` the change's words, reason
   `cliente`), so the dish is made again and #1771 counts its waste once, on the remake.
6. **Two devices.** Two devices changing the same sent dish offline both void L; the earliest void
   stands (rule 4), so every order of arrival ends the same. The losing change's new line stays
   on the bill. TODO: #1839 flags it. `OrderSummary.voided_lines` still counts every change
   (TODO: #1840).

Vectors: `packages/api-contracts/vectors/change_extras.json` (totals before and after, who must
allow it, the corte's amount and the kitchen's words), read by `packages/pos-core/tests/
test_change_extras_1831.py` and the tablet's `changeExtras.vectors.test.ts`.

A newer minimum app (note `changes/min_app/TM-1831.md`): an older tablet reads a change as a void of nothing ($0 in its corte, the
price drop missing) and shows no "CAMBIO" in Cocina.

### 5.23 A station that reads on the Cocina screen (TM-2116, proposed, recommended default "recibe-en-pantalla")

A restaurant that reads its tickets on the Cocina screen and owns no printer heard #1130's "No se
imprimió ... avísale a cocina a mano" at every send.

1. **The setting.** `Station.receives_on_screen` ("Recibe en pantalla"), off by default. Only
   `PATCH /v1/stations/{id}` changes it, and that needs `catalog.write` (owner, admin, manager on
   their own account; never a PIN session). The server refuses anyone else (`403`). Not in
   `StationCreate`: a station starts off. The real API refuses the field (`422`) until #2124
   adds its column; nothing is silently dropped.
2. **The screen says so.** A device showing the Cocina screen sends the station it shows on every
   pull: `GET /v1/pos/sync/pull?screen_station_id=`. The server notes, per device, that station
   and its own clock (a clock that went back never moves it back); a pull of that device with
   another station or none ends its sighting of the old one at once. It is not a change: no
   cursor moves.
3. **Every tablet hears it.** Every pull answers `station_screens`: for each station a device
   still shows, `seen_at`, the server's clock of the latest such pull. The real API keeps only the
   device's location's active stations (#2124); the mock, whose stations are fixed, keeps any.
4. **Reached.** `tamal_pos_core.station_screen.screen_reaches` and the tablet's
   `apps/app/src/local/stationScreens.ts` (vectors `packages/pos-core/tests/vectors/station_screen.json`):
   a send to a station with no printer on the tablet counts as reached when the setting is on,
   the tablet is online with its pushes going through (the send goes up, the screen gets it on
   its next pull; a push the server keeps failing counts as offline here) and `seen_at` is
   less than 2 minutes before the server's clock (the tablet: its estimate of it, from
   `server_time`). Then the order returns to Mesas with "enviado a Cocina" and no banner, and the
   Enviar button's second line says where it goes instead of "Sin impresora".
5. **Otherwise, #1130 as before.** No screen for 2 minutes, the setting off, the tablet offline,
   or the server's clock not known yet since the app started: the lines are marked sent and the
   waiter gets "avísale a cocina a mano". A printer that fails (`paper_out`, `offline`,
   `cover_open`, `timeout`) keeps its banner and Reimprimir whatever the setting: it is something
   to fix.

Nothing is stored on the order: a send with no printer records no `print_failed` either way, so
the order's documents are the same as before. An older app ignores both fields and keeps #1130's
warning.

## 6. Alert data

`Alert.data` carries the figures behind the Spanish text, by kind. Since v0.30 (#643,
proposed), a caller without `costing.read` (a PIN session) gets no `price_increase`,
`inventory_variance` or `margin_breach` alert from `GET /v1/alerts`: their data and text are
costing data. `low_stock` carries none. Since v0.33 (#659, proposed) the database holds the same:
a row of any kind but `low_stock` asks for `costing.read` besides `alerts.read`.

Quantities, unit prices (pesos per base unit) and percentages are decimal strings; money is integer
centavos. The app writes its text from these keys, never from `title_es` or `body_es`, which are for
whoever only shows text.

| `kind` | When (#212) | Keys |
|---|---|---|
| `low_stock` | The stock is under the ingredient's minimum at that location (never at it) | `name`, `base_unit`, `on_hand`, `min_qty`, `suggested_qty` (up to the maximum, else to the minimum), `dishes` (TM-2289, optional: `menu_item_id`, `name`; the active dishes that use it, also through a preparation, by name; names only, no cost; an app treats a missing list as none) |
| `price_increase` | The cost rose 20 % or more against the one before it. No location. It lasts until the cost is less than 20 % over `old_unit_price` | `name`, `base_unit`, `since` (the day the rise began), `old_unit_price`, `new_unit_price`, `change_pct`, `affected_menu_item_ids`, `dishes` (`menu_item_id`, `name`; the active dishes that use it, also through a preparation, by name) |
| `inventory_variance` | A closed count has shortages over the tolerance worth money, of ingredients not counted again there since (counting the salt does not end the alert of the beef) | `count_id`, `closed_at`, `difference_value`, `over_tolerance_value` (as the variance route), `missing_value` (the "Faltó" of Conteos, less what was counted again or archived), `missing` (`ingredient_id`, `name`, `value`; the biggest first) |
| `margin_breach` | A dish is over its effective food cost target at that location, as `GET /v1/costing/dishes` says it today | `name`, `food_cost_pct`, `target_food_cost_pct`, `suggested_price` (null when no price reaches it) |

One alert per problem, not per day: while it lasts the same alert is updated, and `last_seen_at` is
now. Its rows are made to match what is wrong when they are read, by one read at a time: another that
arrives meanwhile does not wait and shows the rows as they are, except before the restaurant's first
read ever. Past 10 s `GET /v1/alerts` is a `503` with `Retry-After`; the dashboard then counts the
rows as they are and keeps its figures. A
seen alert (`acknowledged`) is `open` again only if the problem got worse than when it was seen: a
higher price, a lower margin, or a low stock that ran out (0 or less), each as it is shown (centavos
per kg, L or piece; tenths of a point). A late invoice or a cancelled one that only moves the day a
price rose changes nothing. `level` says how bad an alert is; `POST .../ack` may send back the one on
the person's screen (`AlertAck.level`), and an alert that is worse by then stays `open` and is
answered as it is. Seen is for everybody: a manager of one branch also marks a price, which is every
branch's. `support` reads the alerts and marks none (`403`). A problem that ended is `resolved` for good: if it happens
again it is a new alert. A new count replaces the alert of the one before, and an undone count or
import takes its alert with it. Without `status`, `GET /v1/alerts` leaves out the `resolved` ones;
with `location_id` it keeps the prices, which are every location's.

## 7. Changing the contract

1. Change the models in `tamal_contracts` and the route or the demo data in `apps/mock-api`.
2. Run `uv run python -m tamal_mock_api.export_openapi`, then `pnpm generate:api`, and commit
   the OpenAPI file and `packages/api-client/src/generated/`.
3. If the money rules or the PIN sums changed: add a case to `tests/build_vectors.py`, run
   it, commit the JSON.
4. Open a pull request. **Both devs approve** (CODEOWNERS).
5. Adding an optional field or a new endpoint is safe. Renaming, removing or changing the
   meaning of a field is a breaking change: add the new one, migrate the app, then remove the
   old one. After the pilot starts, a breaking change needs `/v2`.

## 8. Known gaps in v0

- The mock stores what POS devices push and a changed menu item, location or settings; other
  ERP creates and updates echo and are forgotten.
- The POS tables follow this contract (`02-data-model.md` section 3; the whole schema on one
  page in 3.7, how secrets are kept in 3.6). They include the stores of pairing tries, PIN
  session tokens and push keys. Pairing is built (`POST /v1/devices/pairing-codes`,
  `.../lookup` and `POST /v1/devices/pair`, #324) and the push checks pushed PIN sessions
  (#307); since #590 the real API also gives PIN-session tokens (`POST /v1/pos/sessions`)
  and takes them where `userAuth` is asked (section 5.7).
  Section 5.5 says what the sync endpoints do with the sync numbers.
- **Held sales and the start date** (since v0.6) are in the contract, the mock and, since
  #349, the real API (#312). The mock's held rows are examples, unknown to
  `GET /v1/orders/{id}`; its answer to a move names the days it re-counts, and a later read
  has none left (its re-count is instant, so a client never sees a later read with days left
  there; the real API's reads name them while its re-count runs). Since v0.15 the writes need
  `sales.review` plus the role rule of section 5.9 (migration
  `20261210160000_sales_review_permission.sql`).
- **A device that starts in the middle of a shift** (since v0.9): its snapshot carries the
  orders with a payment for an open shift (`shift_orders`) and, since v0.10, the closed shifts
  their payments name (`payment_shifts`), not the orders with no payment into a shift of the
  location that other devices closed or cancelled before it arrived (a courtesy, a cancelled
  order, an order paid only into another location's shift; since v0.97.0, #1507, only those of
  an earlier business day: the day's closed orders are in `shift_orders`, and since TM-1844
  (proposed), those of the 6 days before it too: only those older than 7 business days). Its own printed sum can lack their
  sales, courtesies, voids and cancellations, and their stray payments; the server's report
  (section 5.5) has them. Nor does it carry the shift open where an order first ended unpaid
  and was later reopened and paid (rule 1 sends it there by rule 2) when no payment names that
  shift: the device's own sum may count that sale in an open shift the server does not.
  An order pulled later with a payment into a shift closed before the
  snapshot names a shift the device does not hold, and reads as a stray in its own sum.
- **A refund names no shift** (since v0.10): `PaymentReversal` has no `shift_id`, so the
  report of the shift whose payment was reversed after its close keeps it in its money and
  lists it in `after_close`, and no drawer's expected cash takes the refund out.
- **A payment into a closed shift is placed by its register** (since v0.10, review R2-M1 of
  #377): a payment that names a shift and was taken after its close is money of the shift
  opened next on that shift's register and open then, or with none open then (since v0.23,
  #410) the first opened after it, of a business date not before the closed shift's and at
  most two open days after it (#385; open days since v0.19, #410), else of the closed shift
  (section 5.5 rule 3). So a payment whose register's next shift is more than two open days
  after the closed shift's business date stays in the closed shift's money, listed in its
  `after_close`. Until the register's next shift opens, late cash taken while none is open is
  the closed shift's, so that shift's difference shows it for those days and stops showing it
  once the next shift opens. Where the waiter actually hands the cash in is not known: the
  rule takes the register's next drawer, and that drawer's count shows any cash that went
  elsewhere. Open days come from the location's normal `closed_weekdays` only: a one-off
  closure (a holiday) still counts as an open day, and a change of `closed_weekdays` applies
  to every week, past reports included (no history is kept, as for MR-98). A tablet that has
  not pulled a change of `closed_weekdays` sums with the old days until it does. With
  two shifts open at once on a register, the drawer is the latest opened, even if it has since
  closed: a snapshot carries it in `payment_shifts`, so a tablet's own sum agrees (v0.14, #408),
  and a shift report names that drawer on its `paid` row even when the payment is into another
  register's closed shift. It is right when the cash went into that register's drawer, which is where the
  payment's shift points. Cash a tablet carried to another register's drawer is not known,
  and that drawer's count shows it. A cash movement into a shift after its close still counts
  in its expected cash, and is not listed.
- **A sale that moves after the count** (since v0.17, #383): the report lists it
  (`moved_sales`, section 5.5 rule 8) by comparing what the server had when it first stored
  the shift's close with what it has now. Not listed: (a) a move caused only by another
  shift's close stored after the count (when that close changes which shift was open where an
  order ended, rule 2), since the report takes every close as it is now; (b) an order whose
  end is only `closed_at` or `cancelled_at` and that the server stored before #466's
  migration with no end event: it has no receipt time and is never listed by those columns
  alone, as before (since v0.22.2, #466, an order ended by those columns is listed by the time
  the server first stored either, and since v0.24.1, #476, with its status, `closed_at` and
  `cancelled_at` as the server last stored them by the count, so a later push of an earlier
  instant moves the sale and is listed; before #476 they were read as they are now; one
  ended before #466's migration that has an end event takes its earliest end event's receipt
  time, and an order ended before #476's migration starts its history with its columns as
  they were at that migration; an order whose end columns changed more than 32 times keeps
  no history from then on and is read as it is now, as before #476); (c) a
  fact whose push started its transaction before the close's push but wrote after it (the
  database's `now()` is the transaction's start, so a fraction of a second around the count
  can read as before it); (d) a shift closed before v0.17, whose close time is an estimate
  (the API's clock when it arrived, else its last update); (e) a payment's reversal received
  after the count but stamped before the order's first end, which can change the closing
  payment (rule 1): the server keeps no time for when a reversal arrived, so the report reads
  every reversal as known at the count. A tablet's own sum lists no move.
  No cash or tips move, and the day still counts each sale once.
- **A register with no camera** (v0.44.0, #319, proposed) pairs with a typed code
  (section 5.8); until ERMO answers, that is the proposed default.
- **`Idempotency-Key` on three ERP operations: a question for their owner.**
  `import_purchase_cfdi`, `import_purchase_photo` and `upload_file` each create something and
  take no key, so a retry after a lost answer makes a second draft purchase, spends a second
  photo capture of the plan, or stores a file twice. They are left as they are.
- The mock checks who did what only for a device it paired. The demo device (a call with no
  token) is taken at its word, so an app without pairing can still be built against it.
- What section 5.7 lists as not defended.
- The server keeps one pin key per person: a proof made under a PIN that was changed since
  cannot be checked (section 5.7).
- No copy of a device's printers on the server: a replaced tablet is set up by hand again.
- A ticket prints the tax regime's code, not its name (section 5.6).
- `Alert.data` is a free dictionary; section 6 lists its keys per kind.
- `Recipe` shows a sub-recipe as its prepared ingredient; the database stores a `sub_recipe_id`.
- No endpoint yet to mark an item sold out from a POS device (it is a `PATCH` on the menu item
  with a user token today). Decide whether a device may do it.
- Real-time updates are a pull every few seconds. A push channel can replace the polling later
  without changing the documents.

## 9. Pay at the table

Added 2026-12-14 (TM-868, proposed); in the models and the mock since v0.47.0 (#870, proposed). Plan and
reasons: `09-pay-at-table.md`. The models are in `tamal_contracts.qr_pay`; the mock answers every route
with the demo restaurant, which has pay at the table on (`routes_qr_pay`, `routes_qr_office`). The real
API builds them in #872, #875 to #878 and #882.

**Changes to existing models (all additive):**

- `PaymentMethod` gains `qr`: paid by the guest on the provider's hosted page. It is not cash:
  it never counts in expected cash, and the shift report lists it, with its tips, by method.
- `OrderEventKind` gains `qr_checkout_started` (data: `checkout_id`, `check_id`, `amount`,
  `tip`, `hold_until`) and `qr_checkout_ended` (data: `checkout_id`, `outcome`: `captured`,
  `cancelled`, `expired`, `failed`). Only the server writes them. A check has an active QR
  checkout when it has a started event with no ended event of the same `checkout_id` and its
  `hold_until` has not passed. The `data` shapes are `QrCheckoutStartedData` and `QrCheckoutEndedData`.
- `PosSettings` gains `qr_pay_enabled` (default false), `qr_pay_hold_seconds` (600) and the
  freshness numbers (`qr_pay_device_window_seconds` 1800, `qr_pay_fresh_seconds` 90), and the ids of
  the location's system actor and system device (`qr_system_actor_id`, `qr_system_device_id`, null
  until the location has them; section 5.10).
- `ErrorCode` gains `table_token_invalid`, `qr_pay_disabled`, `bill_stale`, `nothing_due`,
  `checkout_active`, `too_many_checkouts`, `webhook_signature_invalid`, `not_a_qr_payment`,
  `payment_already_reversed` and `qr_pay_not_ready`.
- `GET /v1/pos/sync/pull` gains two optional parameters the device sends on every pull:
  `outbox_count` (documents waiting to be pushed) and `outbox_oldest_at`. The server keeps the
  latest per device; the guest checkout's freshness gate reads them (`09-pay-at-table.md`
  section 3).
- A deploy note: an app that does not know `qr` or the two event kinds refuses a pulled order
  that holds them, so a location can turn `qr_pay_enabled` on only when every paired device
  reports an app version that knows them. While it is on, pairing an older app is refused,
  and the location's own minimum app version makes its snapshot and pull answer `426` to an
  older app (never a push).

**Facts the server makes:** section 5.10. A provider event is matched to its checkout only by the
provider's own ids for our session, its account must equal the checkout's, and the server re-reads the
payment with the checkout's account and requires its amount and currency to match before writing anything.

**Endpoints** (section 3 lists them):

| Route | Takes | Answers |
|---|---|---|
| `GET /v1/guest/bill` | `Tamal-Table-Token` | `GuestBill`: restaurant, location and table names, the live lines (name, qty, modifier names, the check, discount, amount), the order's and each check's amounts, `fresh`, `poll_seconds`. Each `GuestCheck` has `tip_options`, `max_tip`, and `can_pay` or why not (`cannot_pay`: `disabled`, `stale`, `nothing_due`, `checkout_active` with `checkout_active_until`, `too_many_checkouts`). Nothing open: `state: none` and no lines, checks or amounts. Never staff names, notes, voided lines, device ids, or other payers' methods, references or tips. |
| `POST /v1/guest/checkouts` | `Tamal-Table-Token`, `Idempotency-Key`, `GuestCheckoutStart` (`check_id`, `tip`; never an amount) | `201 GuestCheckoutStarted`: the `GuestCheckout` (amount = what the check still owes on the server's copy: its `due` less the credit of any check of the table paid above its own due, split checks first then dropped ones, first check first (#1058), `hold_until`, `checkout_url` on the provider's domain) and the `receipt_key`. `404` a check not open on this table; `409` `checkout_active`, `bill_stale`, `nothing_due`, `qr_pay_disabled`, `too_many_checkouts` (3 starts per check in 30 minutes); `422` a tip over `max_tip`. A retry with the same key gets the same checkout. |
| `GET /v1/guest/checkouts/{id}` | `Tamal-Table-Token` and `Tamal-Receipt-Key` | `GuestCheckout`, with a `GuestReceipt` (short `code`, `paid_at`, amount, tip) once `captured`. Anything else: `404`. The real server asks the provider when the state is not final. |
| `POST /v1/locations/{id}/tables/{table_id}/pay-token` | `catalog.write` | `201 TablePayToken`: the token and the QR's text `https://tamal.app/m#<token>`, once. The table's earlier token dies at once. |
| `DELETE /v1/locations/{id}/tables/{table_id}/pay-token` | `catalog.write` | `204`; revoking a table with no token is fine. |
| `GET /v1/locations/{id}/pay-tokens` | `catalog.read` | A page of `TablePayTokenStatus` (`table_id`, `created_at`): never a token. |
| `GET /v1/locations/{id}/qr-pay` | `catalog.read` | `QrPayStatus` (`location_id`, `qr_pay_enabled`) (v0.48.0, #900): only the flag, so the floor screen works for a manager; never the account or its blockers. A location that is not one of the caller's restaurant answers `404`. |
| `GET /v1/locations/{id}/payment-account` | `settings.manage` | `PaymentAccount`: `provider`, `status` (`not_connected`, `pending`, `ready`, `restricted`), `qr_pay_enabled`, `blockers` (`account_not_ready`, `old_app_devices`, `tables_without_token`). |
| `POST /v1/locations/{id}/payment-account` | `settings.manage`, `PaymentAccountConnect` (`provider`, default `stripe`) | `PaymentAccountOnboarding`: the provider's onboarding page. It returns to the server's own address, never one the caller sends. With an account already connected the link is for that same account (finish or update its details): this route never replaces a connected account, so an administrator cannot send the guests' money elsewhere (replacing one is support's job, audited). |
| `PATCH /v1/locations/{id}/payment-account` | `settings.manage`, `PaymentAccountUpdate` (`qr_pay_enabled`) | `PaymentAccount`; turning it on is `409 qr_pay_not_ready` while `blockers` is not empty. |
| `POST /v1/pos/orders/{order_id}/checks/{check_id}/pay-link` | device token; no body (the tablet names no amount) | `201 CheckPayLink` (v0.55.0, #905; decided by ERMO 2026-12-17): a one-time link for one check, made when the tablet prints the pre-check; `url` is `https://tamal.app/p#<token>` (128 random bits in the fragment), shown once, and the QR holds it. No table secret is stored on a tablet. The server keeps only the token's hash, ties it to the device's restaurant, location, order and check, and gives it `expires_at` (3 hours). `amount` is the check's net due (#1058) on the server's copy, for the tablet to show. A new link for the same check ends the earlier one. The guest page sends the token in `Tamal-Pay-Link` instead of the table's token on `GET /v1/guest/bill` (the bill of that one check only), `POST /v1/guest/checkouts` (only that check; the first checkout started spends the link: a second ask under another key gets the one same `401`, a retry under the same `Idempotency-Key` the same answer; a spent link still reads its bill and checkout until it expires, even after a newer link replaced it; one payment, not one try (decided by ERMO 2026-12-17): a checkout that ends unpaid (declined, cancelled, expired) gives the link back while it is the check's newest, and a paid link never comes back (once any checkout on it is captured, even late after another checkout started on it, no unpaid checkout gives it back); a request with both a link and a table token gets the `401`; the link finds its order by id, never by the table; the real server spends it in the checkout's own transaction) and `GET /v1/guest/checkouts/{id}`; an unknown, expired, spent or malformed link gets the table token's one same `401 table_token_invalid`. `404`: an order the server does not hold open at the device's location (a tablet that has not pushed it) or a check not in its split; `409` `qr_pay_disabled`, `nothing_due`. On any answer but `201` the tablet prints the pre-check without the QR. Real route: `TODO: #905`. |
| `POST /v1/pos/qr-payments/{payment_id}/refund` | device token, `Idempotency-Key`, `QrRefundRequest` (`authorized_by`, `authorization_proof`, `at`, `note`) | `202 QrRefund`: `requested` until the provider confirms (`refunded`) or refuses (`failed`); the whole amount and tip go back, and the reversal (reason `qr_refund`) arrives in a later pull once the provider confirms (section 5.10). One live refund per payment: a later request, under any key, still needs the manager's permission, fresh proof and `at` (checked first), then answers the one that is `requested` or `refunded` and asks the provider nothing; after a `failed` one a new request starts a new refund. The provider's idempotency key is the refund's `id`. The manager needs `pos.void` (else `403`) and types their PIN on this device: the proof signs `authorization_message(authorized_by, device, "qr_refund", payment_id, at)` (its own subject: a reversal's proof never asks for money back), and `at` is within 5 minutes of the server's clock (else `422`). `404` an unknown payment or one of another location; `409` `not_a_qr_payment`, `payment_already_reversed` (reversed some other way). Online only. |
| `GET /v1/pos/qr-payments/{payment_id}/refund` | device token | The payment's latest `QrRefund`, so the tablet learns of a `failed` one; `404` when it has none. |
| `POST /v1/webhooks/payments/{provider}` | the provider's signature on the raw body | `204`; `400 webhook_signature_invalid`; `422` an unknown provider. No login. A provider whose signature does not cover the whole body (Mercado Pago's `x-signature` signs the event id and a timestamp) is trusted for nothing in the body: the server acts only on what it reads back from the provider with the checkout's account. |

The refund is under `/v1/pos/` (not `/v1/qr-payments/` as the plan sketched) because a PIN session may write
only there (section 5.7, #593): the tablet asks with its device token and the manager's PIN proof.

The table token sits in the QR URL's fragment and travels to the API in the `Tamal-Table-Token`
header (the `tableToken` scheme), never in a path or a query the logs keep. An unknown, rotated, revoked
or malformed token, or none, gets one same `401 table_token_invalid` ("Este código ya no es válido.").
Guest routes have their own rate limits (`09-pay-at-table.md` section 11; the mock has none) and never
answer `402`, `403` or `426`. Also for the real server: `Cache-Control: no-store` on the answers that hold a
secret (`TablePayToken`, `GuestCheckoutStarted`); the guest routes allow only the guest page's own origin
(CORS); the provider's return address never carries the table token or the `receipt_key`; the guest page
makes a new random `Idempotency-Key` per attempt. The receipt's `code` is random and names the checkout; the
waiter's proof of payment is "Pagado por QR" on the tablet, never the code. The guest's routes and the webhook are not in the app's TypeScript client
(`packages/api-client`): the guest page calls them with its own fetches; their models are in `schemas.ts`.

**The tip from the guest page** is at most `max_tip`: the check's live tips stay within
`BIG_TIP_PCT` (30 %) of its total. A bigger tip needs a manager's PIN (section 5.7, #858), which the
guest page cannot give, and the system actor holds only `pos.pay`, so a bigger one would be flagged. This
replaces the plan's cap at the check's whole total (proposed).

**The pull** takes `outbox_count` (0 or more) and `outbox_oldest_at` (an instant with its offset) on every
call; the server keeps the latest per device for the freshness gate (`pos_device.outbox_count`,
`outbox_oldest_at`, `outbox_reported_at`, since #879). A device with a push in flight is not fresh either, and no report the server stored before a push stands after it (a pull the device sent before the push can still be stored after it, as a report is only as new as the device's count; the device's own count of what it is sending is the guard): the push empties `outbox_reported_at` before it starts (committed on its own, so a push that fails does not bring the old report back) and again when it begins, and the gate's read (`app.pos_device_outbox_is_fresh(device, window)`) skips a row a push holds and answers not fresh (#904); the checkout calls it in its own short transaction and again when it decides the capture, never across the payment provider call (#911). Only a pull taken after the push makes the device fresh again. The device counts every document it is sending in `outbox_count` until the push's answer arrives (the server cannot see a push before it reaches it). A device whose latest pull did not send `outbox_count` is not fresh, so
an older app closes the gate. (The mock is kinder: only a device that said it has something waiting closes
it.)

**New tables (sketch):** `table_pay_token` (`table_id`, `token_hash`, `created_at`,
`revoked_at`), `qr_checkout` (`09-pay-at-table.md` section 5), `payment_provider_account`
(`location_id`, `provider`, `account_id`, `status`), `payment_provider_event` (`provider`,
`event_id` unique, `received_at`, the verified payload without card data).
