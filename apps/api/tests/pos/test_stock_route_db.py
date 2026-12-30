"""TM-181: the back office reads the stock and the ledger and adjusts it on the real API
(`/v1/inventory/stock`, `/movements`, `/adjustments`, contract v0.27), against the database.

An opening balance of 10 kg and an adjustment of -2 kg leave 8000 g and two movements; with a
minimum of 9000 g the stock is `below_min`, below zero it is `negative`. The same Idempotency-Key
replays without a second movement; an opening balance for an ingredient that has movements is
`409`; a kitchen login reads the stock without costs and the ledger not at all; a manager of one
location touches only that location (the other is `404`).
"""

from collections.abc import Iterator
from datetime import date
from typing import Any
from uuid import UUID

import pytest
from menu_rig import Menu, error, menu_rig
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO
from test_ingredients_route_db import AREAS, INGREDIENTS, Inv

pytestmark = pytest.mark.db
STOCK, MOVEMENTS, ADJUSTMENTS = (
    "/v1/inventory/stock",
    "/v1/inventory/movements",
    "/v1/inventory/adjustments",
)


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


@pytest.fixture
def i(m: Menu) -> Iterator[Inv]:
    made = Inv(m)
    try:
        yield made
    finally:
        a = m.qr.admin
        a.execute("set session_replication_role = replica")
        sources = a.execute(
            "select distinct source_id from public.stock_movement where ingredient_id = any(%s)",
            (made.ids,),
        ).fetchall()
        a.execute(
            "delete from public.audit_log where entity_id = any(%s)", ([r[0] for r in sources],)
        )
        a.execute("delete from public.stock_movement where ingredient_id = any(%s)", (made.ids,))
        a.execute("delete from public.stock_level where ingredient_id = any(%s)", (made.ids,))
        a.execute("set session_replication_role = origin")
        made.cleanup()


def adjust(
    i: Inv, kind: str, qty: str, unit: str, ing: str, loc: UUID = CENTRO, user: UUID | None = None,
    key: str | None = None,
) -> Any:  # fmt: skip
    body = {"location_id": str(loc), "kind": kind, "lines": [
        {"ingredient_id": ing, "qty": qty, "unit": unit}]}  # fmt: skip
    headers = {"Idempotency-Key": key} if key else {}
    return i.m.qr.api.post(
        ADJUSTMENTS, json=body, headers={**i.m.qr.bearer(user or OWNER), **headers}
    )


def item(i: Inv, ing: str, loc: UUID = CENTRO, user: UUID | None = None) -> dict[str, Any] | None:
    answer = i.call("GET", f"{STOCK}?location_id={loc}&limit=200", user or OWNER)
    assert answer.status_code == 200, answer.text
    found = [x for x in answer.json()["items"] if x["ingredient_id"] == ing]
    return found[0] if found else None


def ledger(i: Inv, ing: str) -> list[dict[str, Any]]:
    answer = i.call("GET", f"{MOVEMENTS}?location_id={CENTRO}&ingredient_id={ing}")
    assert answer.status_code == 200, answer.text
    rows: list[dict[str, Any]] = answer.json()["items"]
    return rows


def test_opening_balance_then_adjustment_and_the_status(i: Inv) -> None:
    flour = i.flour()
    i.price(flour["id"], "0.02", "manual", date(2026, 1, 1))
    ing = flour["id"]
    assert item(i, ing) == {  # a level without movements: nothing on hand yet
        "ingredient_id": ing, "name": flour["name"], "base_unit": "g", "storage_area_id": None,
        "on_hand": "0", "unit_cost": "0.02", "value": 0, "min_qty": "1000", "max_qty": None,
        "status": "below_min", "last_counted_at": None,
    }  # fmt: skip
    opening = adjust(i, "opening_balance", "10", "kg", ing)
    assert opening.status_code == 201, opening.text
    made = opening.json()["movements"]
    assert [(x["kind"], x["qty_delta"], x["unit_cost"], x["value"], x["source"]) for x in made] == [
        ("opening_balance", "10000", "0.02", 20000, "adjustment")]  # fmt: skip
    assert adjust(i, "manual_adjustment", "-2", "kg", ing).status_code == 201
    got = item(i, ing)
    assert got is not None
    assert (got["on_hand"], got["value"], got["status"]) == ("8000", 16000, "ok")
    assert [x["qty_delta"] for x in ledger(i, ing)] == ["10000", "-2000"]
    assert len(i.audits(made[0]["source_id"])) == 1
    # a minimum above what is there
    i.patch(INGREDIENTS, flour, {"levels": [{"location_id": str(CENTRO), "min_qty": "9000"}]})
    got = item(i, ing)
    assert got is not None and got["status"] == "below_min"
    # below zero is allowed and wins over below_min
    assert adjust(i, "manual_adjustment", "-9", "kg", ing).status_code == 201
    got = item(i, ing)
    assert got is not None and (got["on_hand"], got["status"], got["value"]) == (
        "-1000", "negative", -2000)  # fmt: skip
    assert item(i, ing, POLANCO) is None  # nothing at the other location
    filtered = i.call("GET", f"{STOCK}?location_id={CENTRO}&status=negative&limit=200").json()
    assert ing in {x["ingredient_id"] for x in filtered["items"]}
    only = i.call(
        "GET", f"{MOVEMENTS}?location_id={CENTRO}&ingredient_id={ing}&kind=manual_adjustment"
    )
    assert len(only.json()["items"]) == 2
    future = i.call("GET", f"{MOVEMENTS}?location_id={CENTRO}&ingredient_id={ing}&start=2999-01-01")
    assert future.json()["items"] == []


def test_the_ledger_newest_first_page_by_page(i: Inv) -> None:
    """By when it happened: a sale of yesterday that arrives today is not the last one."""
    ing = i.flour()["id"]
    assert adjust(i, "opening_balance", "10", "kg", ing).status_code == 201
    for qty in ("-1", "-2", "-3"):
        assert adjust(i, "manual_adjustment", qty, "kg", ing).status_code == 201
    a = i.m.qr.admin
    a.execute("set session_replication_role = replica")  # the ledger is never rewritten
    a.execute(
        "update public.stock_movement set occurred_at = occurred_at - interval '1 day' "
        "where ingredient_id = %s and qty_delta = -3000",
        (ing,),
    )
    a.execute("set session_replication_role = origin")
    url = f"{MOVEMENTS}?location_id={CENTRO}&ingredient_id={ing}&newest_first=true&limit=1"
    seen, cursor = [], ""
    while cursor is not None:
        got = i.call("GET", url + (f"&cursor={cursor}" if cursor else "")).json()
        seen += [x["qty_delta"] for x in got["items"]]
        cursor = got["next_cursor"]
    assert seen == ["-2000", "-1000", "10000", "-3000"]


def test_a_kitchen_login_reads_the_stock_without_costs_and_not_the_ledger(i: Inv) -> None:
    flour = i.flour()
    i.price(flour["id"], "0.02", "manual", date(2026, 1, 1))
    assert adjust(i, "opening_balance", "5", "kg", flour["id"]).status_code == 201
    seen = item(i, flour["id"], user=i.kitchen)
    assert seen is not None
    assert (seen["on_hand"], seen["unit_cost"], seen["value"]) == ("5000", None, None)
    assert i.call("GET", f"{MOVEMENTS}?location_id={CENTRO}", i.kitchen).status_code == 403
    assert adjust(i, "opening_balance", "1", "kg", flour["id"], user=i.kitchen).status_code == 403
    cleared = i.m.qr.one("select count(*) from public.stock_movement where ingredient_id = %s",
                         (UUID(flour["id"]),))  # fmt: skip
    assert cleared == 1


def test_a_key_replays_and_an_opening_balance_needs_no_movements(i: Inv) -> None:
    ing = i.flour()["id"]
    key = f"adj-{i.run}"
    first = adjust(i, "opening_balance", "3", "kg", ing, key=key)
    again = adjust(i, "opening_balance", "3", "kg", ing, key=key)
    assert (first.status_code, again.status_code, again.json()) == (201, 201, first.json())
    assert len(ledger(i, ing)) == 1
    other = adjust(i, "opening_balance", "4", "kg", ing, key=key)
    assert error(other)[:2] == (409, "idempotency_conflict")
    refused = adjust(i, "opening_balance", "4", "kg", ing)
    assert error(refused)[:2] == (409, "conflict")
    assert "usa un ajuste" in refused.json()["error"]["message_es"]
    assert len(ledger(i, ing)) == 1
    # 0 writes nothing; a manual 0 and another unit are 422
    fresh = i.flour()["id"]
    zero = adjust(i, "opening_balance", "0", "kg", fresh)
    assert (zero.status_code, zero.json()["movements"]) == (201, [])
    assert item(i, fresh) is not None and ledger(i, fresh) == []
    assert error(adjust(i, "manual_adjustment", "0", "g", fresh)) == (
        422,
        "validation_error",
        ["lines[0].qty"],
    )
    assert error(adjust(i, "manual_adjustment", "1", "caja", fresh))[0] == 422
    assert error(adjust(i, "opening_balance", "-1", "g", fresh))[0] == 422


def test_a_manager_of_one_location_stays_there(i: Inv) -> None:
    ing = i.ok(INGREDIENTS, {"name": i.name("Sal"), "base_unit": "g"})["id"]
    assert adjust(i, "opening_balance", "500", "g", ing, user=MANAGER).status_code == 201
    mine = item(i, ing, user=MANAGER)
    assert mine is not None and (mine["on_hand"], mine["status"]) == ("500", "no_level")
    assert (
        adjust(i, "opening_balance", "500", "g", ing, loc=POLANCO, user=MANAGER).status_code == 404
    )
    got = i.call("GET", f"{STOCK}?location_id={POLANCO}", MANAGER)
    assert got.status_code == 404
    assert i.call("GET", f"{MOVEMENTS}?location_id={POLANCO}", MANAGER).status_code == 404
    # another tenant's location is not found either
    assert adjust(i, "opening_balance", "1", "g", ing, loc=i.location2).status_code == 404
    assert i.call("GET", f"{STOCK}?location_id={i.location2}").status_code == 404


def test_an_archived_ingredient_with_stock_is_corrected_and_lines_do_not_repeat(i: Inv) -> None:
    flour = i.flour()
    ing = flour["id"]
    assert adjust(i, "opening_balance", "5", "kg", ing).status_code == 201
    assert i.call("DELETE", f"{INGREDIENTS}/{ing}").status_code == 204
    shown = item(i, ing)
    assert shown is not None and shown["on_hand"] == "5000"  # archived, but its stock shows
    assert adjust(i, "manual_adjustment", "-5", "kg", ing).status_code == 201
    got = item(i, ing)
    assert got is None or got["on_hand"] == "0"
    assert error(adjust(i, "opening_balance", "0", "kg", ing))[0] == 422  # archived: no opening
    other = i.flour()["id"]
    assert adjust(i, "opening_balance", "1", "g", other).status_code == 201
    assert error(adjust(i, "opening_balance", "0", "g", other))[0] == 409  # it has movements
    twice = {"location_id": str(CENTRO), "kind": "manual_adjustment", "lines": [
        {"ingredient_id": other, "qty": "1", "unit": "g"},
        {"ingredient_id": other, "qty": "2", "unit": "g"}]}  # fmt: skip
    answer = i.m.qr.api.post(ADJUSTMENTS, json=twice, headers=i.m.qr.bearer(OWNER))
    assert error(answer) == (422, "validation_error", ["lines[1].ingredient_id"])
    assert len(ledger(i, other)) == 1  # the twice request wrote nothing


def test_a_new_ingredient_starts_with_what_its_boxes_hold(i: Inv) -> None:
    """TM-2068: 2 boxes of 12 cans of 355 ml are 8520 ml at today's cost, in the ledger once."""
    packs = [
        {"name": "caja", "qty_base": "4260", "is_default": True},
        {"name": "lata", "qty_base": "355"},
    ]
    body = {"name": i.name("Refresco"), "base_unit": "ml", "purchase_units": packs}
    key = f"new-{i.run}"
    made = i.create(INGREDIENTS, {**body, "unit_cost": "0.05"}, key=key).json()
    assert i.create(INGREDIENTS, {**body, "unit_cost": "0.05"}, key=key).json() == made
    assert [u["name"] for u in made["purchase_units"]] == ["caja", "lata"]
    first = adjust(i, "opening_balance", "2", "caja", made["id"], key=f"open-{i.run}")
    assert first.status_code == 201, first.text
    assert adjust(i, "opening_balance", "2", "caja", made["id"], key=f"open-{i.run}").json() == (
        first.json()
    )
    rows = [(m["kind"], m["qty_delta"], m["unit_cost"], m["value"]) for m in ledger(i, made["id"])]
    assert rows == [("opening_balance", "8520", "0.05", 42600)]
    # the largest pack the app lets through, and the first it does not
    for size, status in (("9999999999.999999", 201), ("10000000000", 422)):
        pack = [{"name": "caja", "qty_base": size}]
        got = i.create(INGREDIENTS, {**body, "name": i.name(size), "purchase_units": pack})
        assert got.status_code == status, got.text


def test_the_name_of_a_storage_area_is_taken_only_as_it_is_written(i: Inv) -> None:
    """TM-2068: the server compares it letter by letter (archived ones too), so the app is who
    says that "ALMACÉN" is there already."""
    area = i.area()
    same = {"location_id": str(CENTRO), "name": area["name"]}
    assert error(i.create(AREAS, same))[:2] == (409, "conflict")
    assert i.call("DELETE", f"{AREAS}/{area['id']}").status_code == 204
    assert error(i.create(AREAS, same))[:2] == (409, "conflict")
    assert i.create(AREAS, {**same, "name": area["name"].upper()}).status_code == 201
