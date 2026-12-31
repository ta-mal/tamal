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


@pytest.mark.parametrize(
    ("asked", "typed", "says"),
    [
        ("20", "20", ("received", "20000", "0")),
        ("25", "25", ("pending", "20000", "5000")),  # the invoice brings less than what was typed
        ("20", "15", ("received", "20000", "0")),  # and more
    ],
)
def test_what_the_invoice_says_came_is_what_came(
    shop: Shop, asked: str, typed: str, says: tuple[str, str, str]
) -> None:
    read, order = shop.upload("1042")["purchase"], ask(shop, qty=asked)
    came = send(shop, order, typed)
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


# TM-2232: as the real API (test_purchase_orders_route_db.py) -------------------------------------
LA_HUERTA = {"name": "Verduras La Huerta", "kind": "cfdi", "rfc": "AAA010101AAA"}
ONION = "Cebolla blanca"


def of_the_invoice(shop: Shop, *goods: tuple[str, str], seller: str | None = None) -> Any:
    """An order to who sends A-1042, which brings 20 kg of tomato and 10 kg of onion."""
    if seller is None:
        found = shop.call("GET", "/suppliers?limit=200")["items"]
        mine = [x for x in found if x["rfc"] == LA_HUERTA["rfc"]]
        seller = (mine or [shop.call("POST", "/suppliers", 201, json=LA_HUERTA)])[0]["id"]
    lines = [{"ingredient_id": ID[x], "qty": q, "unit": "kg"} for x, q in goods]
    body = {"location_id": LOC, "supplier_id": seller, "lines": lines}
    return shop.call("POST", URL, 201, json=body)


def link(shop: Shop, read: Any, order: Any, status: int = 200, same: tuple[str, ...] = ()) -> Any:
    seen = [{"line_id": x["id"], "received_base": x["received_base"]} for x in order["lines"]]
    body = {
        "lines": [{"line_id": x["id"], **y} for x, y in zip(read["lines"], SAYS, strict=True)],
        "payment_method": "cash",
        "same_goods": same,
        "purchase_order": {"id": order["id"], "lines": seen},
    }
    return shop.call("POST", f"/purchases/{read['id']}/confirm", status, json=body)


@pytest.mark.parametrize(
    ("asked", "says"),
    [
        ("20", ("received", "20000", "0")),
        ("25", ("pending", "20000", "5000")),
        ("15", ("received", "20000", "0")),
    ],
)
def test_2232_the_invoice_of_an_order_receives_it(
    shop: Shop, asked: str, says: tuple[str, str, str]
) -> None:
    order, stock = of_the_invoice(shop, (NAME, asked)), shop.stock(NAME)
    read = shop.upload("1042")["purchase"]
    for _ in "12":  # and again when the answer is lost
        assert link(shop, read, order)["purchase_order_id"] == order["id"]
        assert left(shop, order) == says and shop.stock(NAME) == stock + 20000
    shop.call("POST", f"/purchases/{read['id']}/reverse")
    assert left(shop, order) == ("pending", "0", f"{asked}000") and shop.stock(NAME) == stock


def test_2232_an_order_that_is_not_so_any_more_saves_nothing(shop: Shop) -> None:
    order = of_the_invoice(shop, (NAME, "25"))
    read = shop.upload("1042")["purchase"]
    alone = of_the_invoice(shop, ("Limón", "1"))
    other = shop.call("GET", "/suppliers")["items"][0]["id"]
    stock = shop.stock(NAME)
    link(shop, read, of_the_invoice(shop, (NAME, "1"), seller=other), 404)
    link(shop, read, alone, 422)
    came = send(shop, order, "1")
    link(shop, read, order, 409)
    now = shop.call("GET", f"{URL}/{order['id']}")
    link(shop, read, of_the_invoice(shop, (NAME, "25")), 422, (came["id"],))
    shop.call("POST", f"{URL}/{order['id']}/cancel")
    link(shop, read, now, 409)
    assert shop.stock(NAME) == stock + 1000
    assert shop.call("GET", f"/purchases/{read['id']}")["status"] == "draft"
    shop.confirm(read, SAYS)
    link(shop, read, of_the_invoice(shop, (NAME, "20")), 409)  # saved by somebody without it


def test_2232_an_invoice_of_a_part_leaves_the_rest(shop: Shop) -> None:
    lime = "Limón"
    order = of_the_invoice(shop, (NAME, "20"), (lime, "6"))
    had = shop.stock(NAME), shop.stock(lime)
    was = shop.cost(lime)
    lines = [
        {"line_id": order["lines"][0]["id"], "qty": "20", "unit": "kg", "paid": 11600,
         "includes_iva": True},
        {"line_id": order["lines"][1]["id"], "qty": "6", "unit": "kg", "paid": 6000},
    ]  # fmt: skip
    hand = shop.call("POST", f"{URL}/{order['id']}/receipts", 201, json={"lines": lines})
    read = shop.upload("1042")["purchase"]
    for _ in "12":
        shop.confirm(read, SAYS, same=(hand["id"],))
        assert (shop.stock(NAME), shop.stock(lime)) == (had[0] + 20000, had[1] + 6000)
    assert (shop.cost(NAME), shop.cost(lime)) == ("0.031", "0.01")

    def came() -> list[str]:
        now = shop.call("GET", f"{URL}/{order['id']}")
        return [x["received_base"] for x in now["lines"]]

    assert came() == ["20000", "6000"]
    [rest] = [x for x in shop.call("GET", "/purchases")["items"]
              if x["capture"] == "manual" and x["purchase_order_id"] == order["id"]
              and x["status"] == "confirmed"]  # fmt: skip
    assert rest["total"] == 6000
    gone = shop.call("GET", f"/purchases/{hand['id']}")
    assert (gone["status"], gone["tax"], gone["total"]) == ("reversed", 1600, 11600)
    # somebody who saw the whole delivery does not take it for another invoice
    second = shop.upload("1057")["purchase"]
    shop.confirm(second, SAYS[1:], 409, (hand["id"],))
    shop.call("POST", f"/purchases/{read['id']}/reverse")
    assert came() == ["0", "6000"] and shop.stock(NAME) == had[0]
    shop.call("POST", f"/purchases/{rest['id']}/reverse")
    assert came() == ["0", "0"] and shop.stock(lime) == had[1] and shop.cost(lime) == was


def test_2232_a_delivery_of_another_supplier_or_cancelled_meanwhile(shop: Shop) -> None:
    own = of_the_invoice(shop, (NAME, "20"))
    other = shop.call("GET", "/suppliers")["items"][0]["id"]
    theirs = send(shop, of_the_invoice(shop, (NAME, "20"), seller=other), "20")
    came, read = send(shop, own, "20"), shop.upload("1042")["purchase"]
    nobody = send(shop, ask(shop), "1")
    listed = shop.call("GET", f"/purchases?deliveries_for={read['id']}")["items"]
    assert [x["id"] for x in listed] == [nobody["id"], came["id"]]
    stock = shop.stock(NAME)
    shop.confirm(read, SAYS, 422, (theirs["id"],))
    shop.call("POST", f"/purchases/{came['id']}/reverse")
    no = shop.confirm(read, SAYS, 409, (came["id"],))
    assert "se canceló" in no["error"]["message_es"] and shop.stock(NAME) == stock - 20000
    link(shop, read, shop.call("GET", f"{URL}/{own['id']}"))  # asked again: it is of the order
    assert left(shop, own) == ("received", "20000", "0")


def test_2232_what_an_invoice_took_is_free_of_it_once_cancelled_but_gone(shop: Shop) -> None:
    order = of_the_invoice(shop, (NAME, "20"))
    came, first = send(shop, order, "20"), shop.upload("1042")["purchase"]
    shop.confirm(first, SAYS, same=(came["id"],))
    second = shop.upload("1057")["purchase"]
    no = shop.confirm(second, SAYS[1:], 409, (came["id"],))
    assert "otra factura" in no["error"]["message_es"]
    shop.call("POST", f"/purchases/{first['id']}/reverse")
    no = shop.confirm(second, SAYS[1:], 409, (came["id"],))
    assert "se canceló" in no["error"]["message_es"]


def test_2232_an_order_that_names_no_supplier_can_be_of_any_invoice(shop: Shop) -> None:
    order, read = ask(shop, qty="25"), shop.upload("1042")["purchase"]
    assert link(shop, read, order)["purchase_order_id"] == order["id"]
    assert left(shop, order) == ("pending", "20000", "5000")
    assert shop.call("GET", f"{URL}/{order['id']}")["supplier_id"] is None


@pytest.mark.parametrize("change", ["received", "cancelled"])
def test_2232_the_order_of_a_delivery_changes_meanwhile(shop: Shop, change: str) -> None:
    order = of_the_invoice(shop, (NAME, "25"), ("Aguacate Hass", "9"))
    came, read = send(shop, order, "20"), shop.upload("1042")["purchase"]
    seen = shop.call("GET", f"{URL}/{order['id']}")
    if change == "received":
        line = {"line_id": order["lines"][1]["id"], "qty": "9", "unit": "kg", "paid": 100}
        shop.call("POST", f"{URL}/{order['id']}/receipts", 201, json={"lines": [line]})
    else:
        shop.call("POST", f"{URL}/{order['id']}/cancel")
    stock = shop.stock(NAME), shop.stock("Aguacate Hass")
    no = link(shop, read, seen, 409, (came["id"],))
    assert ("cambió" if change == "received" else "se canceló") in no["error"]["message_es"]
    assert (shop.stock(NAME), shop.stock("Aguacate Hass")) == stock
    assert shop.call("GET", f"/purchases/{read['id']}")["status"] == "draft"
    for _ in "12":  # as it is seen now: with what it received, or not named when it is cancelled
        if change == "received":
            link(shop, read, shop.call("GET", f"{URL}/{order['id']}"), 200, (came["id"],))
        else:
            shop.confirm(read, SAYS, same=(came["id"],))
        assert (shop.stock(NAME), shop.stock("Aguacate Hass")) == (stock[0], stock[1] + 9000)


def test_2232_the_same_save_again_though_its_order_changed(shop: Shop) -> None:
    order = of_the_invoice(shop, (NAME, "25"), ("Aguacate Hass", "9"))
    came, read = send(shop, order, "20"), shop.upload("1042")["purchase"]
    seen = shop.call("GET", f"{URL}/{order['id']}")
    link(shop, read, seen, 200, (came["id"],))
    shop.call("POST", f"{URL}/{order['id']}/cancel")
    stock = shop.stock("Aguacate Hass")
    link(shop, read, seen, 200, (came["id"],))
    assert shop.stock("Aguacate Hass") == stock


def test_2232_the_price_history_says_which_purchase_it_came_from(shop: Shop) -> None:
    lime = "Limón"

    def points(name: str) -> list[Any]:
        found = shop.call("GET", f"/ingredients/{ID[name]}/price-history")["items"]
        return [(x["purchase_id"], x["source"], x["unit_price"]) for x in found if x["purchase_id"]]

    had = points(NAME)
    order = of_the_invoice(shop, (NAME, "20"), (lime, "6"))
    lines = [
        {"line_id": x["id"], "qty": q, "unit": "kg", "paid": 6000}
        for x, q in zip(order["lines"], ("20", "6"), strict=True)
    ]
    hand = shop.call("POST", f"{URL}/{order['id']}/receipts", 201, json={"lines": lines})
    assert points(NAME) == [*had, (hand["id"], "manual", "0.003")]
    read = shop.upload("1042")["purchase"]
    shop.confirm(read, SAYS, same=(hand["id"],))
    [rest] = shop.call("GET", f"/purchases?deliveries_for={read['id']}")["items"]
    assert points(NAME) == [*had, (read["id"], "cfdi", "0.031")]
    assert points(lime)[-1] == (rest["id"], "manual", "0.01")
    shop.call("POST", f"/purchases/{read['id']}/reverse")
    assert points(NAME) == had
