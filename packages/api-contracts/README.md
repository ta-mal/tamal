# tamal-contracts

The Tamal API contract: the request and response models shared by the app and the backend.
Read `docs/tamal/03-api-contract.md` first.

| Module        | What is in it                                                                   |
| ------------- | ------------------------------------------------------------------------------- |
| `common`      | Wire types: centavos, decimal strings, pages, the error body                    |
| `permissions` | Roles and what each may do (the app's navigation and the API's checks use this) |
| `identity`    | `Me`, locations, settings, staff, PIN verifier, devices                         |
| `catalog`     | Menu, modifier groups, areas, tables, stations                                  |
| `pos`         | Orders, checks, payments, the order trail, cash shifts                          |
| `sync`        | Snapshot, pull and push                                                         |
| `money`       | The money rules as code (the reference implementation)                          |
| `inventory`   | Ingredients, recipes, the stock ledger, production, waste, counts, variance     |
| `purchasing`  | Suppliers, purchases, capture, the suggested order list                         |
| `finance`     | Dish costing, expenses, payroll, the income statement, reports, alerts, files   |

- `openapi/tamal.v1.json`: the contract of record, exported from `apps/mock-api`. Generated:
  do not edit it by hand. `packages/api-client` is generated from it in turn.
- `vectors/totals.json`: orders with correct amounts. Any implementation of the money rules
  (the server's, the client's) must reproduce them. Built by `tests/build_vectors.py`.

```bash
uv run pytest packages/api-contracts apps/mock-api      # the contract's tests
uv run python packages/api-contracts/tests/build_vectors.py   # after adding a money case
uv run python -m tamal_mock_api.export_openapi          # after changing a model or a route
pnpm generate:api                                       # then the TypeScript types (packages/api-client)
```

Rules of the house: money is integer centavos; decimals travel as strings; unknown request
fields are an error; a change here needs both devs' approval.
