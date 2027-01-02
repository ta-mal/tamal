"""TM-150: the real API answers what the contract file says, over a real database.

Every route both the real API and the contract name is called with what a client would send
(a person's session or a paired tablet's token), and each answer's status and body are checked
against the contract's own schema for that status (`tamal.v1.json`, not the Python models). The
walk ends by checking that no built route was left out. The document-level comparison (paths,
methods, statuses, parameters, request and success bodies) is in
tests/v1/test_contract_conformance.py.

The catalog routes run in a tenant of their own (`Account`, removed whole); the POS, orders,
shifts and sales review routes run in the seed's restaurant through the rigs the route tests share.
"""

import datetime as dt
import io
import os
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from _cfdi_builder import cfdi
from conformance_rig import Account, Walk
from contract_rig import Op
from files_rig import MemoryStorage
from openpyxl import load_workbook
from pairing_rig import CENTRO, RETRY_SECRET, Pairing
from push_rig import Rig
from review_rig import Review, pinned_url
from route_rig import SECRETS, Clock, auth, client, proof_key, push_body, session
from sales_rig import LUPITA, OWNER, SALES_TODAY
from shift_rig import push_day
from test_contract_conformance import NOT_BUILT, REAL, WANTED
from v1_rig import VERIFIER, linked_accounts

from mermia_api.main import app
from mermia_api.v1.files import storage
from mermia_api.v1.ingredient_import import XLSX
from mermia_api.v1.session import token_verifier
from tamal_contracts import pin
from tamal_contracts.pos import PinSession

pytestmark = pytest.mark.db

BUILT: set[Op] = set(REAL) & set(WANTED)


@pytest.fixture
def seed(
    rig: Rig, db_url: str, sales_day: None, monkeypatch: pytest.MonkeyPatch
) -> Iterator[tuple[Review, Pairing, Walk]]:
    """The seed's restaurant under the app, with the sales tests' business today."""
    url = pinned_url(db_url)
    monkeypatch.setenv("MERMIA_DB_URL", url)
    with (
        psycopg.connect(db_url, autocommit=True) as admin,
        client(url, Clock(today=SALES_TODAY)) as api,
    ):
        app.dependency_overrides[token_verifier] = lambda: VERIFIER
        bucket = MemoryStorage()  # TM-1116: CI has no Storage
        app.dependency_overrides[storage] = lambda: bucket
        review = Review(rig=rig, api=api, admin=admin)
        qr = Pairing(api=api, admin=admin, auth=review.auth)
        with linked_accounts(admin, OWNER, LUPITA) as linked:
            review.auth.update(linked)
            try:
                yield review, qr, Walk(api)
            finally:
                app.dependency_overrides.pop(token_verifier, None)
                app.dependency_overrides.pop(storage, None)
                qr.cleanup()
                review.cleanup()


@pytest.fixture
def account(db_url: str) -> Iterator[Account]:
    with psycopg.connect(db_url, autocommit=True) as admin:
        a = Account(admin)
        a.create()
        try:
            yield a
        finally:
            a.remove()


def catalog(w: Walk, who: dict[str, str]) -> UUID:
    """Locations, floor, stations, the menu and the devices of a new restaurant; every write
    route answers, then archives what it made. Answers the location's id."""
    w.call("GET", "/v1/me", 200, who)
    loc = w.call(
        "POST", "/v1/locations", 201, who,
        body={"name": "Centro TM-150", "timezone": "America/Mexico_City"},
    )  # fmt: skip
    w.call("GET", "/v1/locations", 200, who)
    w.call("GET", "/v1/locations/{id}", 200, who, id=loc["id"])
    w.call("GET", "/v1/locations/{id}/staff-today", 200, who, id=loc["id"])  # #1736
    w.call("GET", "/v1/locations/{id}/tablets", 200, who, id=loc["id"])  # #1927
    w.call(
        "PATCH", "/v1/locations/{id}", 200, who, id=loc["id"],
        body={"name": "Centro 2", "version": loc["version"]},
    )  # fmt: skip
    settings = w.call("GET", "/v1/settings", 200, who)
    w.call(
        "PATCH", "/v1/settings", 200, who,
        body={"tip_presets_pct": ["10", "15"], "version": settings["version"]},
    )  # fmt: skip

    person = w.call(
        "POST", "/v1/staff", 201, who,
        body={"display_name": "Mesero TM-150", "role": "waiter", "location_ids": [loc["id"]]},
    )  # fmt: skip
    w.call("GET", "/v1/staff", 200, who)
    w.call("GET", "/v1/staff/{id}", 200, who, id=person["id"])
    person = w.call(
        "PATCH", "/v1/staff/{id}", 200, who, id=person["id"],
        body={"display_name": "Mesera TM-150", "version": person["version"]},
    )  # fmt: skip
    w.call("PUT", "/v1/staff/{id}/pin", 204, who, id=person["id"], body={"pin": "4821"})
    w.call("DELETE", "/v1/staff/{id}", 204, who, id=person["id"])

    area = w.call(
        "POST", "/v1/floor/areas", 201, who, body={"location_id": loc["id"], "name": "Salón"}
    )
    table = w.call("POST", "/v1/floor/tables", 201, who, body={"area_id": area["id"], "label": "1"})
    station = w.call(
        "POST", "/v1/stations", 201, who, body={"location_id": loc["id"], "name": "Cocina"}
    )
    for template, row, change in (
        ("/v1/floor/areas/{id}", area, {"name": "Terraza"}),
        ("/v1/floor/tables/{id}", table, {"label": "2"}),
        ("/v1/stations/{id}", station, {"name": "Barra"}),
    ):
        w.call("GET", template, 200, who, id=row["id"])
        w.call(
            "PATCH", template, 200, who, id=row["id"], body={**change, "version": row["version"]}
        )
    for template in ("/v1/floor/areas", "/v1/floor/tables", "/v1/stations"):
        w.call("GET", template, 200, who)

    store = w.call(
        "POST", "/v1/storage-areas", 201, who,
        body={"location_id": loc["id"], "name": "Almacén"},
    )  # fmt: skip
    flour = w.call(
        "POST", "/v1/ingredients", 201, who,
        body={
            "name": "Harina TM-179",
            "base_unit": "g",
            "purchase_units": [{"name": "costal", "qty_base": "25000", "is_default": True}],
            "levels": [
                {"location_id": loc["id"], "storage_area_id": store["id"], "min_qty": "1000"}
            ],
        },
    )  # fmt: skip
    for template, row, change in (
        ("/v1/storage-areas/{id}", store, {"name": "Bodega"}),
        ("/v1/ingredients/{id}", flour, {"name": "Harina 2"}),
    ):
        w.call("GET", template, 200, who, id=row["id"])
        w.call(
            "PATCH", template, 200, who, id=row["id"], body={**change, "version": row["version"]}
        )
    for template in ("/v1/storage-areas", "/v1/ingredients"):
        w.call("GET", template, 200, who)
    w.call("GET", "/v1/ingredients/{id}/price-history", 200, who, id=flour["id"])
    order = w.call(  # none came in yet: the flour is under its minimum
        "GET", "/v1/purchasing/reorder-suggestions", 200, who, params={"location_id": loc["id"]}
    )
    assert [x["ingredient_id"] for g in order["groups"] for x in g["lines"]] == [flour["id"]]
    w.call(
        "POST", "/v1/inventory/adjustments", 201, who,
        body={
            "location_id": loc["id"],
            "kind": "opening_balance",
            "lines": [{"ingredient_id": flour["id"], "qty": "1", "unit": "costal"}],
        },
    )  # fmt: skip
    w.call("GET", "/v1/inventory/stock", 200, who, params={"location_id": loc["id"]})
    w.call("GET", "/v1/inventory/movements", 200, who, params={"location_id": loc["id"]})
    bought = w.call(
        "POST", "/v1/inventory/receipts", 201, who,
        body={
            "location_id": loc["id"], "ingredient_id": flour["id"], "qty": "1", "unit": "costal",
            "paid": 58000, "includes_iva": True,
        },
    )  # fmt: skip
    w.call("POST", "/v1/purchases/{id}/reverse", 200, who, id=bought["id"])
    w.call("POST", "/v1/purchases/{id}/reverse", 409, who, id=bought["id"])
    asked = w.call(  # TM-2069: ordered, received in part, and the rest cancelled
        "POST", "/v1/purchase-orders", 201, who,
        body={
            "location_id": loc["id"],
            "lines": [{"ingredient_id": flour["id"], "qty": "2", "unit": "costal"}],
        },
    )  # fmt: skip
    came = {"line_id": asked["lines"][0]["id"], "qty": "1", "unit": "costal", "paid": 50000}
    w.call(
        "POST", "/v1/purchase-orders/{id}/receipts", 201, who, id=asked["id"],
        body={"lines": [came]},
    )  # fmt: skip
    w.call("GET", "/v1/purchase-orders/{id}", 200, who, id=asked["id"])
    w.call("GET", "/v1/purchase-orders", 200, who)
    w.call("POST", "/v1/purchase-orders/{id}/cancel", 200, who, id=asked["id"])
    w.call(
        "POST", "/v1/purchase-orders/{id}/receipts", 409, who, id=asked["id"],
        body={"lines": [came]},
    )  # fmt: skip
    seller = w.call(  # TM-2223: who sells it
        "POST", "/v1/suppliers", 201, who, body={"name": "Molino TM-2223", "delivery_days": [1, 4]}
    )
    w.call("POST", "/v1/suppliers", 409, who, body={"name": "MOLINO  tm-2223"})
    w.call("GET", "/v1/suppliers", 200, who)
    w.call("GET", "/v1/suppliers/{id}", 200, who, id=seller["id"])
    w.call("PATCH", "/v1/suppliers/{id}", 200, who, id=seller["id"], body={"phone": "55 1"})
    w.call("DELETE", "/v1/suppliers/{id}", 204, who, id=seller["id"])
    read = w.call(  # TM-202: a supplier's invoice, a draft, then a purchase
        "POST", "/v1/purchases/import/cfdi", 201, who,
        files={"file": ("factura.xml", cfdi())}, form={"location_id": loc["id"]},
    )["purchase"]  # fmt: skip
    w.call(
        "POST", "/v1/purchases/import/cfdi", 422, who,
        files={"file": ("a.xml", b"no")}, form={"location_id": loc["id"]},
    )  # fmt: skip
    w.call("POST", "/v1/purchases/{id}/confirm", 409, who, id=read["id"])
    w.call(
        "POST", "/v1/purchases/{id}/confirm", 200, who, id=read["id"],
        body={"lines": [{"line_id": read["lines"][0]["id"], "ingredient_id": flour["id"]}]},
    )  # fmt: skip
    w.call("GET", "/v1/purchases/{id}", 200, who, id=read["id"])
    w.call("GET", "/v1/purchases", 200, who)
    wasted = w.call(
        "POST", "/v1/inventory/waste", 201, who,
        body={
            "location_id": loc["id"], "subject_kind": "ingredient", "subject_id": flour["id"],
            "qty": "10", "unit": "g", "reason_code": "other",
        },
    )  # fmt: skip
    w.call("GET", "/v1/inventory/waste", 200, who, params={"location_id": loc["id"]})
    w.call("DELETE", "/v1/inventory/waste/{id}", 204, who, id=wasted["id"])
    counted = w.call(
        "POST", "/v1/inventory/quick-counts", 201, who,
        body={
            "location_id": loc["id"],
            "lines": [{"ingredient_id": flour["id"], "entries": [{"qty": "2", "unit": "costal"}]}],
        },
    )  # fmt: skip
    w.call("GET", "/v1/inventory/counts", 200, who, params={"location_id": loc["id"]})
    w.call("GET", "/v1/inventory/counts/{id}/variance", 200, who, id=counted["id"])
    # TM-212: the flour has no cost, so what is wrong is its stock
    w.call(
        "PATCH", "/v1/ingredients/{id}", 200, who, id=flour["id"],
        body={"levels": [{"location_id": loc["id"], "min_qty": "9000000"}]},
    )  # fmt: skip
    listed = w.call("GET", "/v1/alerts", 200, who, params={"location_id": loc["id"]})["items"]
    low = next(a for a in listed if a["kind"] == "low_stock")
    w.call("POST", "/v1/alerts/{id}/ack", 200, who, body={}, id=low["id"])
    w.call("DELETE", "/v1/alerts/{id}/ack", 200, who, id=low["id"])
    w.call("DELETE", "/v1/alerts/{id}/ack", 404, who, id=uuid4())
    w.call("DELETE", "/v1/inventory/counts/{id}", 204, who, id=counted["id"])

    cat = w.call("POST", "/v1/menu/categories", 201, who, body={"name": "Tacos"})
    group = w.call(
        "POST", "/v1/menu/modifier-groups", 201, who,
        body={"name": "Extras", "options": [{"name": "Queso", "price_delta": 1000}]},
    )  # fmt: skip
    item = w.call(
        "POST", "/v1/menu/items", 201, who,
        body={"name": "Taco", "category_id": cat["id"], "price": 2500},
    )  # fmt: skip
    for template, row, change in (
        ("/v1/menu/categories/{id}", cat, {"name": "Tacos 2"}),
        ("/v1/menu/modifier-groups/{id}", group, {"name": "Extras 2"}),
        ("/v1/menu/items/{id}", item, {"name": "Taco 2"}),
    ):
        w.call("GET", template, 200, who, id=row["id"])
        w.call(
            "PATCH", template, 200, who, id=row["id"], body={**change, "version": row["version"]}
        )
    for template in ("/v1/menu/categories", "/v1/menu/modifier-groups", "/v1/menu/items"):
        w.call("GET", template, 200, who)
    salt = w.call(  # not archived: a recipe in effect uses it (the whole tenant is removed after)
        "POST", "/v1/ingredients", 201, who, body={"name": "Sal TM-180", "base_unit": "g"}
    )
    recipe = w.call(
        "POST", "/v1/recipes", 201, who,
        body={
            "target_kind": "menu_item",
            "target_id": item["id"],
            "yield_qty": "1",
            "lines": [{"ingredient_id": salt["id"], "qty": "5", "unit": "g"}],
        },
    )  # fmt: skip
    w.call("GET", "/v1/recipes/{id}", 200, who, id=recipe["id"])
    w.call("GET", "/v1/recipes", 200, who)
    # TM-186: the template (not JSON, so its answer is checked here), read, corrected, saved, undone
    template = "/v1/ingredients/import/template"
    book = w.api.get(template, headers=who)
    assert (book.status_code, book.headers["content-type"]) == (200, XLSX)
    w.hits.add(("GET", template, "200"))
    w.call(  # as it comes it has only examples
        "POST", "/v1/ingredients/import/read", 422, who, files={"file": ("a.xlsx", book.content)}
    )
    filled = load_workbook(io.BytesIO(book.content))
    cells: dict[str, tuple[Any, ...]] = {
        "Insumos": ("Harina TM-186", "kg", 20),
        "Recetas": ("Taco 2", "Harina TM-186", 40, "gramitos"),
    }
    for sheet, row_cells in cells.items():
        for column, value in enumerate(row_cells, start=1):
            filled[sheet].cell(6, column).value = value
    out = io.BytesIO()
    filled.save(out)
    rows = w.call(
        "POST", "/v1/ingredients/import/read", 200, who, files={"file": ("a.xlsx", out.getvalue())}
    )
    assert [p["code"] for p in rows["problems"]] == ["unknown_unit"]
    draft = {"location_id": loc["id"], "draft": rows["draft"]}
    w.call("POST", "/v1/ingredients/import", 422, who, body=draft)
    rows["draft"]["recipes"][0]["unit"] = "g"
    w.call("POST", "/v1/ingredients/import/check", 200, who, body=rows["draft"])
    done = w.call("POST", "/v1/ingredients/import", 201, who, body=draft)
    w.call("DELETE", "/v1/ingredients/import/{id}", 204, who, id=done["id"])
    w.call("DELETE", "/v1/ingredients/import/{id}", 404, who, id=done["id"])
    w.call("GET", "/v1/costing/dishes", 200, who, params={"location_id": loc["id"]})
    w.call(
        "GET", "/v1/costing/dishes/{menu_item_id}", 200, who,
        menu_item_id=item["id"], params={"location_id": loc["id"]},
    )  # fmt: skip
    salsa = w.call(
        "POST", "/v1/ingredients", 201, who, body={"name": "Salsa TM-183", "base_unit": "ml"}
    )
    sub = w.call(
        "POST", "/v1/recipes", 201, who,
        body={
            "target_kind": "ingredient",
            "target_id": salsa["id"],
            "yield_qty": "2000",
            "lines": [{"ingredient_id": salt["id"], "qty": "50", "unit": "g"}],
        },
    )  # fmt: skip
    w.call(
        "POST", "/v1/inventory/production", 409, who,
        body={
            "location_id": loc["id"],
            "recipe_id": sub["id"],
            "produced": {"qty": "1800", "unit": "ml"},
        },
    )  # fmt: skip
    w.call("GET", "/v1/inventory/production", 200, who, params={"location_id": loc["id"]})
    exp_cat = w.call(
        "POST", "/v1/finance/expense-categories", 201, who, body={"name": "Renta TM-193"}
    )
    w.call("GET", "/v1/finance/expense-categories/{id}", 200, who, id=exp_cat["id"])
    w.call("GET", "/v1/finance/expense-categories", 200, who)
    w.call(
        "PATCH", "/v1/finance/expense-categories/{id}", 200, who, id=exp_cat["id"],
        body={"kind": "fixed", "version": exp_cat["version"]},
    )  # fmt: skip
    ticket = w.call(  # TM-1116: a receipt photo, then its private link
        "POST", "/v1/files", 201, who,
        files={"file": ("ticket.jpg", b"\xff\xd8\xff\xe0" + b"\x00" * 2048, "image/jpeg")},
        form={"purpose": "expense_receipt"},
    )  # fmt: skip
    got = w.call("GET", "/v1/files/{id}", 200, who, id=ticket["id"])
    assert got["url"], "the file comes with a link to download it"
    spent = w.call(
        "POST", "/v1/finance/expenses", 201, who,
        body={
            "location_id": loc["id"], "category_id": exp_cat["id"], "amount": 150000,
            "payment_method": "transfer", "receipt_file_id": ticket["id"],
        },
    )  # fmt: skip
    assert spent["receipt_file_id"] == ticket["id"]
    w.call("GET", "/v1/finance/expenses/{id}", 200, who, id=spent["id"])
    w.call("GET", "/v1/finance/expenses", 200, who)
    w.call(
        "PATCH", "/v1/finance/expenses/{id}", 200, who, id=spent["id"],
        body={"amount": 160000, "version": spent["version"]},
    )  # fmt: skip
    w.call("DELETE", "/v1/finance/expenses/{id}", 204, who, id=spent["id"])
    rent = w.call(
        "POST", "/v1/finance/recurring-expenses", 201, who,
        body={
            "location_id": loc["id"], "category_id": exp_cat["id"], "name": "Renta mensual",
            "amount": 3000000, "starts_on": "2099-01-01",
        },
    )  # fmt: skip
    w.call("GET", "/v1/finance/recurring-expenses/{id}", 200, who, id=rent["id"])
    w.call("GET", "/v1/finance/recurring-expenses", 200, who)
    w.call(
        "PATCH", "/v1/finance/recurring-expenses/{id}", 200, who, id=rent["id"],
        body={"amount": 3100000, "version": rent["version"]},
    )  # fmt: skip
    w.call("DELETE", "/v1/finance/recurring-expenses/{id}", 204, who, id=rent["id"])
    pay = w.call(
        "POST", "/v1/finance/payroll", 201, who,
        body={
            "location_id": loc["id"], "period_start": "2026-12-01", "period_end": "2026-12-07",
            "amount": 5000000,
        },
    )  # fmt: skip
    w.call("GET", "/v1/finance/payroll/{id}", 200, who, id=pay["id"])
    w.call("GET", "/v1/finance/payroll", 200, who)
    w.call(
        "PATCH", "/v1/finance/payroll/{id}", 200, who, id=pay["id"],
        body={"amount": 5100000, "area": "kitchen", "version": pay["version"]},
    )  # fmt: skip
    terminal = w.call(
        "POST", "/v1/finance/card-terminals", 201, who,
        body={"location_id": loc["id"], "name": "Terminal uno", "fee_pct": "3.4",
              "starts_on": "2026-12-01"},
    )  # fmt: skip
    w.call("GET", "/v1/finance/card-terminals", 200, who)
    w.call(
        "PATCH", "/v1/finance/card-terminals/{id}", 200, who, id=terminal["id"],
        body={"ends_on": "2026-12-31", "version": terminal["version"]},
    )  # fmt: skip
    for granularity in ("total", "week"):  # TM-196: the real profit up to the walk's business today
        w.call(
            "GET", "/v1/finance/income-statement", 200, who,
            params={"start": "2026-12-01", "end": SALES_TODAY.isoformat(), "location_id": loc["id"],
                    "granularity": granularity},
        )  # fmt: skip
    for path in ("dashboard", "losses"):  # TM-1111, TM-210: the owner's, over the same range
        w.call(
            "GET", f"/v1/reports/{path}", 200, who,
            params={"start": "2026-12-01", "end": SALES_TODAY.isoformat(),
                    "location_id": loc["id"]},
        )  # fmt: skip
    for group_by in ("hour", "staff"):  # #1757: the branch's business day so far, the server's
        w.call(
            "GET", "/v1/reports/sales", 200, who,
            params={"group_by": group_by, "location_id": loc["id"]},
        )  # fmt: skip
    # #1970: the branch's voids of the business day so far, the server's
    w.call("GET", "/v1/reports/voids", 200, who, params={"location_id": loc["id"]})
    w.call("DELETE", "/v1/finance/payroll/{id}", 204, who, id=pay["id"])
    w.call(  # TM-1357: the branch's week of sales goals, then read back
        "PUT", "/v1/finance/sales-goals/{location_id}", 200, who, location_id=loc["id"],
        body={"goals": [{"weekday": 1, "amount": 2000000}]},
    )  # fmt: skip
    w.call("GET", "/v1/finance/sales-goals", 200, who, params={"location_id": loc["id"]})
    w.call("DELETE", "/v1/finance/expense-categories/{id}", 204, who, id=exp_cat["id"])
    # archive what the walk made, the item first (a category with an active item is refused)
    for template, row in (
        ("/v1/menu/items/{id}", item),
        ("/v1/menu/modifier-groups/{id}", group),
        ("/v1/menu/categories/{id}", cat),
        ("/v1/ingredients/{id}", flour),  # before its storage area, which it is assigned to
        ("/v1/storage-areas/{id}", store),
        ("/v1/floor/tables/{id}", table),
        ("/v1/floor/areas/{id}", area),
        ("/v1/stations/{id}", station),
    ):
        w.call("DELETE", template, 204, who, id=row["id"])
    return UUID(loc["id"])


def devices(w: Walk, who: dict[str, str], location: UUID) -> None:
    """A tablet is paired by a code the owner makes, renamed, listed and revoked."""
    code = w.call(
        "POST", "/v1/devices/pairing-codes", 201, who,
        body={"location_id": str(location), "device_name": "Caja TM-150"},
    )  # fmt: skip
    secret = code["code"]
    w.call("POST", "/v1/devices/pairing-codes/lookup", 200, {}, body={"code": secret})
    device = uuid4()
    paired = w.call(
        "POST", "/v1/devices/pair", 201, {},
        body={
            "code": secret, "device_id": str(device), "platform": "android",
            "app_version": "1.0.0", "retry_secret": RETRY_SECRET,
        },
    )  # fmt: skip
    assert paired["device"]["id"] == str(device)
    w.call("GET", "/v1/devices", 200, who)
    w.call("PATCH", "/v1/devices/{id}", 200, who, id=device, body={"name": "Caja 2"})
    w.call("DELETE", "/v1/devices/{id}", 204, who, id=device)


def pin_me(w: Walk, review: Review, device: UUID, tablet: dict[str, str]) -> None:
    """#590: a manager types their PIN on the Centro tablet, which trades the PIN session for a
    back-office token; `GET /v1/me` with it is the PIN session's."""
    rig = review.rig
    manager = rig.person("manager")
    review.admin.execute(
        "insert into public.staff_location (tenant_id, staff_id, location_id)"
        " values (%s, %s, %s) on conflict do nothing",
        (rig.tenant, manager, CENTRO),
    )
    review.admin.execute(
        "update public.staff set pin_key_sealed = %s where id = %s",
        (SECRETS.seal_pin_key(rig.tenant, manager, rig.pin_keys[manager]), manager),
    )
    # #1244: the manager marks a dish sold out from this tablet, with a proof for that dish
    row = review.admin.execute(
        "select id from public.menu_item where tenant_id = %s and is_active and kind <> 'modifier'"
        " and (location_id is null or location_id = %s) order by id limit 1",
        (rig.tenant, CENTRO),
    ).fetchone()
    assert row is not None, "the walk's tenant sells a dish at Centro"
    dish, marked_at = row[0], dt.datetime.now(dt.UTC)
    held = review.admin.execute(
        "select is_available, availability_changed_at from public.menu_item_location"
        " where menu_item_id = %s and location_id = %s",
        (dish, CENTRO),
    ).fetchone()
    before = held
    proof = pin.prove(
        proof_key(rig, device, manager),
        pin.authorization_message(manager, device, "item_sold_out", dish, marked_at),
    )
    w.call(
        "PUT", "/v1/pos/menu-items/{menu_item_id}/availability", 200, tablet, menu_item_id=dish,
        body={
            "is_available": False,
            "changed_at": marked_at.isoformat(),
            "authorized_by": str(manager),
            "authorization_proof": proof,
        },
    )  # fmt: skip
    # put the dish back as the seed has it: the seeded snapshot tests of this run read the same rows
    # (the row stays: it holds the dish's station; only the two availability columns go back)
    review.admin.execute("set session_replication_role = replica")
    try:
        if before is None:  # a dish with no row of its own: the call made one
            review.admin.execute(
                "delete from public.menu_item_location"
                " where menu_item_id = %s and location_id = %s",
                (dish, CENTRO),
            )
        else:
            review.admin.execute(
                "update public.menu_item_location set is_available = %s,"
                " availability_changed_at = %s, sold_out_until = null, sold_out_by = null"
                " where menu_item_id = %s and location_id = %s",
                (before[0], before[1], dish, CENTRO),
            )
        review.admin.execute(
            "delete from public.audit_log where entity_id = %s"
            " and action = 'menu_item.availability_set'",
            (dish,),
        )
    finally:
        review.admin.execute("set session_replication_role = origin")
    typed = session(rig, device, manager, dt.datetime.now(dt.UTC))
    body = typed.model_dump(mode="json", exclude={"flags"})
    hold_a_table(w, review, typed, tablet)
    staff = w.call("POST", "/v1/pos/sessions", 201, tablet, body=body)
    me = w.call("GET", "/v1/me", 200, auth(staff["token"]))
    assert (me["session"], me["device_id"]) == ("pin", str(device))
    # #1904: a guest's factura request goes up from the tablet; the manager reads it with the
    # PIN session's token and marks it done with the PIN session in the body (an order the server
    # does not hold is stored and flagged, not refused)
    asked = uuid4()
    saved = w.call(
        "PUT", "/v1/pos/factura-requests/{id}", 200, tablet, id=asked,
        body={
            "order_id": str(uuid4()), "rfc": "XAXX010101000", "email": "caja@example.com",
            "requested_at": dt.datetime.now(dt.UTC).isoformat(), "requested_by": str(manager),
        },
    )  # fmt: skip
    assert (saved["outcome"], saved["flags"]) == ("applied", ["order_unknown"])
    listed = w.call("GET", "/v1/factura-requests", 200, auth(staff["token"]))
    assert [i["id"] for i in listed["items"]] == [str(asked)]
    marked = w.call(
        "POST", "/v1/pos/factura-requests/{id}/done", 200, tablet, id=asked,
        body={"pin_session": body},
    )  # fmt: skip
    assert marked["status"] == "done"
    review.admin.execute("set session_replication_role = replica")
    try:
        review.admin.execute(
            "delete from public.audit_log"
            " where entity_id = %s and entity_type = 'pos_factura_request'",
            (asked,),
        )
        review.admin.execute("delete from public.pos_factura_request where id = %s", (asked,))
    finally:
        review.admin.execute("set session_replication_role = origin")


def pos(w: Walk, review: Review, qr: Pairing, who: dict[str, str]) -> None:
    """The tablet's routes, the back office's reads of what it pushed, and the sales review."""
    day = push_day(review.rig, qr)
    tablet = auth(day.tokens[day.centro])
    here = str(CENTRO)
    snap = w.call("GET", "/v1/pos/snapshot", 200, tablet, params={"location_id": here})
    w.call(
        "POST", "/v1/pos/sync/push", 200, tablet,
        body=push_body(day.centro, CENTRO, sent=day.cash_in.created_at),
    )  # fmt: skip
    w.call("GET", "/v1/pos/shifts/{id}/report", 200, tablet, id=day.shift.id)

    w.call("GET", "/v1/orders", 200, who)
    w.call("GET", "/v1/orders/{id}", 200, who, id=day.a.id)
    w.call("GET", "/v1/shifts", 200, who)
    w.call("GET", "/v1/shifts/{id}", 200, who, id=day.shift.id)
    w.call("GET", "/v1/shifts/{id}/stray-payments", 200, who, id=day.shift.id)
    w.call("GET", "/v1/closed-shifts", 200, who)  # #2000: "Cortes anteriores"
    w.call("GET", "/v1/closed-shifts/{id}", 200, who, id=day.shift.id)

    held, held_seq = review.held()
    merged, merged_seq = review.merged_away()
    # pulled from the snapshot's cursor, after the orders above were pushed: the page has changes
    page = w.call(
        "GET", "/v1/pos/sync/pull", 200, tablet,
        params={"location_id": here, "cursor": snap["cursor"]},
    )  # fmt: skip
    assert page["changes"]["orders"], "the pull carries the orders pushed since the snapshot"
    w.call("GET", "/v1/sales/review", 200, who)
    # a refusal by permission (a cashier reads no orders) and by state (a merged-away row is
    # not held, so it cannot be cleared) carry the contract's error body too
    cashier = review.bearer(review.user("cashier"))
    w.call("GET", "/v1/orders", 403, cashier)
    w.call(
        "POST", "/v1/sales/review/{order_id}/clear", 409, who, order_id=merged.id,
        body={"change_seq": merged_seq},
    )  # fmt: skip
    w.call(
        "POST", "/v1/sales/review/{order_id}/clear", 200, who, order_id=held.id,
        body={"change_seq": held_seq},
    )  # fmt: skip
    w.call(
        "POST", "/v1/sales/review/{order_id}/acknowledge", 200, who, order_id=merged.id,
        body={"change_seq": merged_seq},
    )  # fmt: skip
    w.call("GET", "/v1/sales/cutovers", 200, who)
    w.call("GET", "/v1/sales/cutovers/{location_id}", 200, who, location_id=here)
    w.call(
        "PUT", "/v1/sales/cutovers/{location_id}", 200, who, location_id=here,
        body={"cutover_date": "2026-10-12"},
    )  # fmt: skip
    w.call("GET", "/v1/health", 200, {})
    pin_me(w, review, day.centro, tablet)  # last: the rig's own pushes take its stand-in seals


def refusals(w: Walk, who: dict[str, str]) -> None:
    """The error body of a refusal is the contract's: no token, nothing there, a bad request."""
    w.call("GET", "/v1/me", 401, {})
    w.call("GET", "/v1/locations/{id}", 404, who, id=uuid4())
    w.call("GET", "/v1/locations/{id}", 422, who, id="not-a-uuid")
    w.call("PATCH", "/v1/settings", 422, who, body={"default_tax_rate": "0.5"})
    w.call("PATCH", "/v1/settings", 409, who, body={"tip_presets_pct": ["5"], "version": 1})


def hold_a_table(w: Walk, review: Review, typed: PinSession, tablet: dict[str, str]) -> None:
    """#1923: the manager holds a Centro table for 21:00 in her PIN session; the mark is taken
    off the table after (the seeded snapshot tests of this run read the same tables)."""
    row = review.admin.execute(
        "select t.id from public.dining_table t join public.dining_area a"
        " on a.tenant_id = t.tenant_id and a.id = t.area_id"
        " where t.tenant_id = %s and t.location_id = %s and t.is_active and a.is_active"
        " order by t.id limit 1",
        (review.rig.tenant, CENTRO),
    ).fetchone()
    assert row is not None, "the walk's tenant has a table at Centro"
    try:
        w.call(
            "PUT", "/v1/pos/tables/{table_id}/marks", 200, tablet, table_id=row[0],
            body={
                "kind": "hold", "on": True, "held_for": "21:00",
                "changed_at": dt.datetime.now(dt.UTC).isoformat(),
                "pin_session": typed.model_dump(mode="json", exclude={"flags"}),
            },
        )  # fmt: skip
    finally:
        review.admin.execute("set session_replication_role = replica")
        try:
            review.admin.execute("delete from public.pos_table_mark where table_id = %s", (row[0],))
            review.admin.execute(
                "delete from public.audit_log where entity_id = %s and action = 'table.hold_set'",
                (row[0],),
            )
        finally:
            review.admin.execute("set session_replication_role = origin")


def test_the_real_api_answers_what_the_contract_says(
    account: Account, seed: tuple[Review, Pairing, Walk]
) -> None:
    assert os.environ.get("MERMIA_DB_URL"), "the app reads the test's database"
    review, qr, w = seed
    who = account.bearer
    location = catalog(w, who)
    devices(w, who, location)
    refusals(w, who)
    pos(w, review, qr, review.bearer(OWNER))

    # TM-184: a preparation has no stock, so a batch has no success to walk (the 409 is above)
    succeeds = BUILT - {("POST", "/v1/inventory/production")}
    left: list[Any] = w.uncovered(succeeds)
    assert left == [], f"built routes the walk never called: {left}"
    unreplayed: list[Any] = w.unreplayed(succeeds)
    assert unreplayed == [], f"built routes with an Idempotency-Key never replayed: {unreplayed}"
    assert not (BUILT & NOT_BUILT), "a built route is still listed in NOT_BUILT"
