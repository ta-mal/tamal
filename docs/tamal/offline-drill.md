# Offline drill

"It works offline" is a promise to a restaurant on a Saturday night, so we test it before they do
(#177). The drill has two halves:

- **The server half** (this file, automated): two devices sell with no network, then their pushes
  reach the real server in different orders, with retries and old copies. A test checks that the
  server ends right, to the centavo. It runs in CI with the other database tests.
- **The tablet half**: the real app on several devices with no network. An automated browser
  drill runs on every CI run (below, "The tablet half, automated"). A manual run on real devices
  in airplane mode is still to do (#1976); its script is at the end.

## Run it

Against a local database stack of your own (see `CLAUDE.md`, "Commands": never the stack on port
54322 on ERMO's Mac):

```sh
supabase start -x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
supabase db reset
TAMAL_DB_URL=postgresql://postgres:postgres@127.0.0.1:<db port>/postgres \
  uv run pytest -m db -q apps/api/tests/pos/test_offline_drill_db.py
```

It takes a few seconds and runs three times, once per arrival order. The files:

- `apps/api/tests/pos/drill_service.py`: the service, written the way the two devices write it.
- `apps/api/tests/pos/drill_rig.py`: the arrival orders, the pushes over HTTP, and the reference.
- `apps/api/tests/pos/test_offline_drill_db.py`: the test.

## The script

One location, two paired registers, **a** and **b**. Ana (cashier) and Beto (waiter) work on a,
Caro (cashier) on b, and Dani (manager) on both. Every person types their PIN on the device they
use, so every act is proven. Prices include IVA: a taco is 58.00 and a plate 116.00. Times are
minutes after 14:00.

| When | Network | What happens |
|---|---|---|
| -60 | on | Beto opens four tables on a (S1 to S4). a pushes them, and both devices take a snapshot. |
| -50 | **off** | |
| -45 | off | Ana opens a's drawer with 1,000.00; Caro opens b's with 500.00. |
| 5 to 195 | off | Each device sells 13 orders of its own (below). |
| 30 to 220 | off | Both devices work on S1 to S4 without seeing each other (below). |
| 100 | off | Caro pays a supplier 50.00 from b's drawer. |
| 230 | off | Caro closes b's shift: she counts 1,615.00. |
| 240 | **on** | Each device has three pushes waiting: its work up to minute 100, 200 and 239. |
| 250 to 257 | on | a pulls, then Ana takes the payments of S1 to S4. |
| 270 | on | Ana closes a's shift: she counts 2,518.00. |

Each device's own 13 orders, one every 15 minutes, each paid 10 minutes later into its own drawer:

- 8 orders of one plate, paid cash;
- 2 orders of two tacos, paid by card with a 10.00 tip;
- a plate and a taco that the kitchen got; Dani voids the taco; the plate is paid cash;
- a plate and two tacos split by item: the plate's check paid cash with a 10.00 tip, the
  tacos' check by card;
- a taco taken back before it was sent, and the order cancelled.

The four shared tables, each changed on both devices while offline:

| Table | On a | On b | Merged |
|---|---|---|---|
| S1 (a taco) | adds a plate; moves the table to "Terraza 2"; at 150 sets 4 guests, at 210 sets 5 | writes the note "sin cebolla"; takes the taco back (not sent) | the plate, the table, the note and 5 guests; the taco stays taken back: 116.00 |
| S2 (a plate) | gives it to Ana; adds a taco | gives it to Caro (later); adds a taco; at 160 writes "cumpleaños", at 220 changes it to "cumpleaños, sin picante" | Caro has it, with the last note; a plate and two tacos: 232.00 |
| S3 (a plate, a taco) | splits the taco onto a second check and takes it in cash | adds a taco to the first check (never saw the split) | check 1: plate and taco, 174.00 due; check 2: taco, paid |
| S4 (a taco) | changes it to two tacos (a line that replaces it) | changes it to three tacos (later) | three tacos count; the other two lines count for nothing: 174.00 |

## The arrival orders

The six offline pushes (A1 to A3, B1 to B3) reach the server in three orders, one per run:

- `each_device_in_turn`: A1 A2 A3 B1 B2 B3.
- `newest_first_interleaved`: B3 A3 B2 A2 B1 A1. S1 is in all of a's pushes and S2 in all of
  b's, so every push after the first of its device brings an old copy of one of them.
- `shuffled_with_retries`: B2 A1 B3 A3 B1 A2, then A1 again (an old copy, new key), B2 replayed
  with its first key, A3 again, B1 again.

In memory, `merge_push` alone also replays these and 40 more random shuffles with retries.

## The hand count

| | a's shift | b's shift |
|---|---|---|
| Orders closed / cancelled | 16 / 1 | 12 / 1 |
| Sales (with IVA) | 2,262.00 | 1,508.00 |
| IVA inside | 312.00 | 208.00 |
| Tips | 30.00 | 30.00 |
| Kitchen voids | 1, 58.00 | 1, 58.00 |
| Cash: payments, amount, tips | 13, 1,508.00, 10.00 | 10, 1,160.00, 10.00 |
| Card: payments, amount, tips | 5, 754.00, 20.00 | 3, 348.00, 20.00 |
| Cash movements | none | 50.00 out |
| Expected cash | 1,000.00 + 1,508.00 + 10.00 = 2,518.00 | 500.00 + 1,160.00 + 10.00 - 50.00 = 1,620.00 |
| Counted, difference | 2,518.00, 0.00 | 1,615.00, -5.00 |

The sales facts of the day: 28 paid tickets worth 3,770.00 with 60.00 of tips, and 2 cancelled
tickets worth 116.00 (a cancelled ticket is worth what was cancelled,
`docs/decisions/data-model.md`). No order is held for a person.

## What it proves

For every arrival order:

1. **The server refuses nothing.** No push is refused and no document comes back `rejected`.
2. **Every order exactly once.** The server holds 30 orders, and as many line and payment rows as
   there are distinct ids, however many times a push arrived.
3. **The same end, whatever the order.** The server's documents equal what `merge_push` makes of
   the same pushes in memory, and that is the same for all 43 arrival orders.
4. **Both devices pull the same documents.** After a pull from their snapshot's cursor, a and b
   hold the same orders, shifts and cash movements, equal to the server's. (Both copies come
   from the same server, so this catches a pull bug; how the real app applies a pull is the
   tablet half's to test.)
5. **Nothing is rewritten.** Every line, payment and event either device pushed, in any copy, is
   in the final order exactly as written; a void or a send any copy carried is still there; the
   order's header (location, day, folio, opened, device) never changes.
6. **The rules of section 5.1 hold on real conflicts.** The later change of each fact wins (the
   waiter of S2), facts changed on different devices all stay (S1), a check the other device never
   saw keeps its line and payment (S3), and of two lines that replace one, the later counts (S4).
   These are checked against the table above, written by hand, not only against `merge_push`.
7. **The books add up to the centavo.** The two shift reports the server answers and the sales
   facts match the hand count above, and no flag asks a manager to look.

A check that the drill bites: making the merge let the last push win (`_last_written` returning
the pushed side) fails all three runs.

## What it does not cover

- The device side: the outbox, the pull, the local database and printing. The test writes the
  documents the way a correct device writes them; the tablet half tests the real app.
- Arrival-dependent flags on purpose: cash a device takes into another device's drawer after
  that drawer's close reached the server is flagged `shift_closed` only if it arrives after the
  close (contract section 5.2). Each device here pays into its own drawer, so no such flag is
  expected.

## The tablet half, automated

`apps/app/e2e/offline-drill.spec.ts` (its steps are in `offline-drill-rig.ts`) runs the real app
against the mock, which merges with the same `merge_push`. Three devices each have their own
browser: registers **a** and **b** (Beto on both) and the kitchen screen **c** (Chuy). They
share seven tables only this test has (S and M1 to M6).

1. **Online:** a opens S and M6, each with a taco, and sends them; b sees both taken, and c
   gets the tickets.
2. **Offline (all three):** c marks S's taco Listo. a opens its drawer with 448.00, sells M1
   (plate and taco, cash) and M2 (plate and taco split by dish: the plate cash, the taco by
   card), and charges M6 in cash. b opens its drawer with 384.00, sells M3 (taco and water; the
   water voided with Marisol's PIN, the taco by card with a 10.00 tip), sells a plate on M4,
   moves it to M5 and takes cash there, and charges M6 by card (it never saw a's payment). b
   adds a water to S and a adds a plate; neither sees the other. b closes its shift and counts
   500.00. Before anyone reconnects, the test checks that the server still holds only S and M6
   with their one taco each.
3. **Back online, one device at a time** in a random order (the test notes it; pass
   `TAMAL_DRILL_ORDER=BCA` to replay one). Each device hands over its whole outbox before the
   next one comes back.
4. c gets both offline rounds of S and marks them Listo. b sees S at 204.00, a takes it in
   cash and closes its shift counting 1,000.00.

The test then checks:

- **The server:** each table has exactly one order, and M4 has none. Each order has the
  dishes (name and menu item), the total and the payments of the hand count, to the centavo
  (method, amount, tip and the drawer that took each, none reversed). The void stays and names
  who authorized it. All three rounds of S stay, and so does the kitchen's Listo on S. Every
  line, payment and event id appears once, and no order with the test's dishes is off its
  tables. Only M6 is flagged: `sync_conflict`, since it was
  paid twice, which is more than it owes (section 5.1, `needs_a_person`). Both payments are
  kept for a person to sort out.
- **The money:** both shifts are closed with the expected cash (1,000.00 and 500.00) and no
  difference. A drawer's money is its own payments, whatever arrived first:
  - a: cash 4 / 552.00 and card 1 / 58.00, no tips, no voids;
  - b: cash 1 / 116.00 and card 2 / 116.00 with a 10.00 tip, and one void of 30.00.

  A sale counts in the shift of the payment that closed it first by the close's own time, never
  by arrival (section 5.5). M6 closed on a before b opened its drawer, so it is a's sale in
  every order: a has 4 tickets and 610.00 of sales, b has 2 tickets and 174.00.
- **The devices:** both registers show every table free, and the kitchen has no ticket of S
  left.

The mock flags dishes made in a test as `unknown_menu_item` because it knows only its demo
catalog (#1975). The test ignores that one flag.

## The tablet half on real devices (manual)

1. Pair a tablet and a phone to the same location. Sync both, then open four tables.
2. Put both in airplane mode. Open a drawer on each and sell the service above.
3. Halfway, stop using the tablet (as if it broke) and continue on the phone; keep the tablet's
   unsent work in its outbox.
4. Close the phone's drawer while still offline.
5. Turn the network on for both, the tablet first and the phone first in two separate runs.
6. Compare the back office's order list, both shift reports and the day's sales with the hand
   count, to the centavo.
7. File every surprise as an issue.
