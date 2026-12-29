"""TM-2069: the mock orders, receives in parts, reverses and cancels as the real API does."""

from typing import Any
from uuid import uuid4

import pytest
from test_mock_purchasing import ID, LOC, SAYS, Shop

from tamal_mock_api import demo

NAME = "Jitomate"
URL = "/purchase-orders"


@pytest.fixture
def shop() -> Shop:
    return Shop()


def ask(shop: Shop, name: str = NAME, qty: str = "10", unit: str = "kg", status: int = 201) -> Any:
    lines = [{"ingredient_id": ID[name], "qty": qty, "unit": unit}]
    return shop.call("POST", URL, status, json={"location_id": LOC, "lines": lines})


def send(shop: Shop, order: Any, qty: str, paid: int = 12000, status: int = 201) -> Any:
    body = {"lines": [{"line_id": order["lines"][0]["id"], "qty": qty, "unit": "kg", "paid": paid}]}
    return shop.call("POST", f"{URL}/{order['id']}/receipts", status, json=body)


def left(shop: Shop, order: Any) -> tuple[str, str, str]:
    now = shop.call("GET", f"{URL}/{order['id']}")
    return now["status"], now["lines"][0]["received_base"], now["lines"][0]["pending_base"]


def test_an_order_moves_nothing_and_its_deliveries_do(shop: Shop) -> None:
    stock, cost, spent = shop.stock(NAME), shop.cost(NAME), shop.expenses()
    order = ask(shop)
    assert (shop.stock(NAME), shop.cost(NAME), shop.expenses()) == (stock, cost, spent)
    first = send(shop, order, "6")
    assert (first["purchase_order_id"], shop.stock(NAME)) == (order["id"], stock + 6000)
    assert shop.cost(NAME) == "0.02" and left(shop, order) == ("pending", "6000", "4000")
    send(shop, order, "4")
    assert left(shop, order) == ("received", "10000", "0") and shop.stock(NAME) == stock + 10000
    send(shop, order, "1", status=409)
    shop.call("POST", f"/purchases/{first['id']}/reverse")
    assert left(shop, order) == ("pending", "4000", "6000") and shop.stock(NAME) == stock + 4000


def test_cancelling_keeps_what_came(shop: Shop) -> None:
    stock, order = shop.stock(NAME), ask(shop)
    send(shop, order, "6")
    for _ in "12":
        assert shop.call("POST", f"{URL}/{order['id']}/cancel")["status"] == "cancelled"
    assert left(shop, order) == ("cancelled", "6000", "0") and shop.stock(NAME) == stock + 6000
    send(shop, order, "4", status=409)


def test_the_same_key_enters_once_and_with_other_data_is_refused(shop: Shop) -> None:
    order, stock = ask(shop), shop.stock(NAME)
    shop.headers["Idempotency-Key"] = uuid4().hex
    assert send(shop, order, "6") == send(shop, order, "6")
    send(shop, order, "4", status=409)
    assert shop.stock(NAME) == stock + 6000


def test_the_suggestion_takes_off_what_is_on_order(shop: Shop) -> None:
    def lines() -> dict[str, Any]:
        got = shop.call("GET", f"/purchasing/reorder-suggestions?location_id={LOC}")
        return {x["name"]: x for g in got["groups"] for x in g["lines"]}

    name, low = next(iter(lines().items()))
    need = float(low["suggested_qty"])
    order = shop.call("POST", URL, 201, json={"location_id": LOC, "lines": [
        {"ingredient_id": low["ingredient_id"], "qty": "1",
         "unit": next(i.base_unit for i in demo.INGREDIENTS if i.name == name)}]})  # fmt: skip
    now = lines()[name]
    assert (float(now["on_order"]), float(now["suggested_qty"])) == (1, need - 1)
    shop.call("POST", f"{URL}/{order['id']}/cancel")
    assert lines()[name] == low


def test_the_list_filters_and_what_is_refused(shop: Shop) -> None:
    a, b = ask(shop), ask(shop)
    shop.call("POST", f"{URL}/{a['id']}/cancel")
    assert [x["id"] for x in shop.call("GET", URL)["items"]] == [b["id"], a["id"]]
    assert [x["id"] for x in shop.call("GET", f"{URL}?status=pending")["items"]] == [b["id"]]
    shop.call("GET", f"{URL}/{uuid4()}", 404)
    ask(shop, qty="0", status=422)


@pytest.mark.parametrize("undone", [False, True])
@pytest.mark.parametrize(
    ("asked", "typed", "says"),
    [
        ("20", "20", ("received", "20000", "0")),
        ("25", "25", ("pending", "20000", "5000")),  # the invoice brings less than what was typed
        ("20", "15", ("received", "20000", "0")),  # and more
    ],
)
def test_what_the_invoice_says_came_is_what_came(
    shop: Shop, asked: str, typed: str, says: tuple[str, str, str], undone: bool
) -> None:
    read, order = shop.upload("1042")["purchase"], ask(shop, qty=asked)
    came = send(shop, order, typed)
    if undone:
        shop.call("POST", f"/purchases/{came['id']}/reverse")
    shop.confirm(read, SAYS, same=(came["id"],))
    assert left(shop, order) == says
    shop.call("POST", f"/purchases/{read['id']}/reverse")
    assert left(shop, order) == ("pending", "0", f"{asked}000")


def test_the_invoice_counts_what_nobody_typed(shop: Shop) -> None:
    read = shop.upload("1042")["purchase"]
    lines = [
        {"ingredient_id": ID[x], "qty": q, "unit": "kg"}
        for x, q in ((NAME, "20"), ("Aguacate Hass", "9"))
    ]
    order = shop.call("POST", URL, 201, json={"location_id": LOC, "lines": lines})
    shop.confirm(read, SAYS, same=(send(shop, order, "20")["id"],))
    now = shop.call("GET", f"{URL}/{order['id']}")
    assert (now["status"], [x["received_base"] for x in now["lines"]]) == (
        "received", ["20000", "9000"])  # fmt: skip
    assert [x["purchase_id"] for x in now["deliveries"]] == [read["id"]]
    shop.call("POST", f"/purchases/{read['id']}/reverse")
    now = shop.call("GET", f"{URL}/{order['id']}")
    assert [x["pending_base"] for x in now["lines"]] == ["20000", "9000"]


def test_what_nobody_typed_does_not_go_to_a_cancelled_order(shop: Shop) -> None:
    read = shop.upload("1042")["purchase"]
    lines = [{"ingredient_id": ID[x], "qty": "9", "unit": "kg"} for x in (NAME, "Aguacate Hass")]
    body = {"location_id": LOC, "lines": lines}
    gone, live = (shop.call("POST", URL, 201, json=body) for _ in "12")
    came = tuple(send(shop, x, "9")["id"] for x in (gone, live))
    shop.call("POST", f"{URL}/{gone['id']}/cancel")
    shop.confirm(read, SAYS, same=came)
    now = [shop.call("GET", f"{URL}/{x['id']}")["lines"][1]["received_base"] for x in (gone, live)]
    assert now == ["0", "9000"]


def test_a_trace_of_rounding_is_not_pending(shop: Shop) -> None:
    order = ask(shop, qty="1")
    for _ in "123":
        send(shop, order, "0.333333")
    assert left(shop, order) == ("received", "999.999", "0")


def test_two_amounts_that_do_not_fit_in_one_total_are_refused(shop: Shop) -> None:
    lines = [{"ingredient_id": ID[x], "qty": "1", "unit": "kg"} for x in (NAME, "Cebolla blanca")]
    order = shop.call("POST", URL, 201, json={"location_id": LOC, "lines": lines})
    came = [
        {"line_id": x["id"], "qty": "1", "unit": "kg", "paid": 2**53 - 1} for x in order["lines"]
    ]
    shop.call("POST", f"{URL}/{order['id']}/receipts", 422, json={"lines": came})
