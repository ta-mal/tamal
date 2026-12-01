# tamal-mock-api

Every endpoint of the Tamal contract, answered with the demo restaurant ("Taquería El Güero",
one location, an ordinary Tuesday). Build the app against this until the real API exists.

```bash
uv run uvicorn tamal_mock_api.app:app --port 8600 --reload
open http://127.0.0.1:8600/docs
```

What it does:

- **Answers from `demo.py`.** Every example is built from the contract models, so an example
  that breaks the contract fails at import. Order amounts come from the money rules.
- **Pick a role with the token.** `Authorization: Bearer mock-waiter` (or `mock-owner`,
  `mock-manager`, `mock-cashier`, `mock-kitchen`) changes what `GET /v1/me` returns. No token
  means owner. Nothing is actually protected.
- **Remembers what POS devices push.** `POST /v1/pos/sync/push` stores orders, shifts and cash
  movements in memory; the pull and the snapshot return them. A push is merged with the real
  rules (`packages/pos-core`, section 5 of the contract), so two devices on one order get the
  same conflicts and flags as in production. It knows the demo's menu and staff, so an
  unknown item or a void without permission is flagged; it does not check the business date.
  Restart to reset.
- **Remembers a changed menu item, location and settings.** `PATCH /v1/menu/items/{id}` (a new
  price, `is_available` false), `PATCH /v1/locations/{id}` (the receipt header, the day
  cutoff) and `PATCH /v1/settings` are kept, and every POS device gets them in its next pull:
  change a price in `/docs` and watch it arrive on a tablet.
- **Keeps one sequence of changes.** A cursor is a place in it. A pull answers what changed
  after the cursor, oldest first, in pages of `limit`, and the cursor of the last thing it
  sent; a push answers no cursor. A cursor from before a restart of the mock answers
  `reset_required`, and the device takes a snapshot again.
- **Works a shift report out** from the documents it holds (`GET /v1/shifts/{id}`), and puts
  what an open shift is made of in the snapshot, so a device that starts in the middle of a
  shift expects the same cash.
- **Forgets everything else.** A create echoes what it would have saved; any other update
  returns the demo row with your change applied.

Demo PINs (mock only): Marisol 1111 (manager), Beto 2222 (cashier), Ana 3333 (waiter),
Chuy 4444 (kitchen). The snapshot carries their PBKDF2 verifiers, so offline PIN login can be
developed against it.

The awkward cases are in the data on purpose: a line voided after the kitchen made it, a
$1,000.00 order split in three (333.34 + 333.33 + 333.33) and paid with cash, card and
transfer plus tips, a cash-out typed with an extra zero and its correction, an ingredient with
negative stock, a count that is 2 kg short, a CFDI purchase with a line nobody recognizes, and
two dishes with no recipe.

This app is also where the OpenAPI file comes from:
`uv run python -m tamal_mock_api.export_openapi`.
