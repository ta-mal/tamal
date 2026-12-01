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
  movements in memory; the pull and the snapshot return them. It replaces a document by id and
  recomputes its amounts (flagging `totals_mismatch`). The real merge rules are the backend's
  job. Restart to reset.
- **Forgets everything else.** A create echoes what it would have saved; an update returns the
  demo row with your change applied.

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
