"""TM-2069: orders to a supplier and their partial deliveries on the real API, against the database,
in a tenant of the tests' own.

10 kg of tomato are ordered. They come as 6 kg for $120 (0.02 pesos per gram) and 4 kg for $100
(0.025). An order moves nothing; each delivery is a confirmed purchase.
"""

import threading
import time
from collections.abc import Callable
from functools import partial
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from _cfdi_builder import cfdi, concepto
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (`w`, `pins`)
from menu_rig import error
from pin_session_rig import Pins
from route_rig import auth

pytestmark = pytest.mark.db
URL = "/v1/purchase-orders"


class Desk:
    def __init__(self, w: World) -> None:
        self.w = w
        self.tomato = self.ingredient("Jitomate", unit_cost="0.015")

    def call(
        self, method: str, url: str, who: Any = None, key: str | None = None, **kw: Any
    ) -> Any:
        headers = self.w.as_(who or self.w.mine) | ({"Idempotency-Key": key} if key else {})
        return self.w.api.request(method, url, headers=headers, **kw)

    def ok(self, method: str, url: str, status: int = 200, **kw: Any) -> Any:
        answer = self.call(method, url, **kw)
        assert answer.status_code == status, answer.text
        return answer.json() if answer.content else None

    def ingredient(self, name: str, unit: str = "g", **extra: Any) -> str:
        body = {"name": name, "base_unit": unit, **extra}
        return str(self.ok("POST", "/v1/ingredients", 201, json=body)["id"])

    def supplier(self, name: str = "Abarrotes") -> str:
        return str(
            self.w.one(
                "insert into public.supplier (tenant_id, name, kind)"
                " values (%s, %s, 'other') returning id",
                self.w.mine.tenant,
                name,
            )
        )

    def body(self, *lines: tuple[str, str, str], **more: Any) -> dict[str, Any]:
        return {
            "location_id": str(self.w.loc),
            "lines": [
                {"ingredient_id": i, "qty": q, "unit": u}
                for i, q, u in lines or ((self.tomato, "10", "kg"),)
            ],
            **more,
        }

    def order(self, *lines: tuple[str, str, str], **more: Any) -> Any:
        return self.ok("POST", URL, 201, json=self.body(*lines, **more))

    def send(self, order: Any, *came: tuple[int, str, str, int], who: Any = None,
             key: str | None = None, **more: Any) -> Any:  # fmt: skip
        """A delivery: (which line of the order, quantity, unit, paid)."""
        lines = [
            {"line_id": order["lines"][n]["id"], "qty": q, "unit": u, "paid": p, **more}
            for n, q, u, p in came
        ]
        return self.call("POST", f"{URL}/{order['id']}/receipts", who, key, json={"lines": lines})

    def came(self, order: Any, *came: tuple[int, str, str, int], **more: Any) -> Any:
        answer = self.send(order, *came, **more)
        assert answer.status_code == 201, answer.text
        return answer.json()

    def read(self, order: Any) -> Any:
        return self.ok("GET", f"{URL}/{order['id']}")

    def left(self, order: Any) -> tuple[str, str, str, str]:
        """Its status, and of its first line what came, what is pending and what was extra."""
        now = self.read(order)
        x = now["lines"][0]
        return now["status"], x["received_base"], x["pending_base"], x["extra_base"]

    def on_hand(self, ing: str | None = None) -> int:
        got = self.w.one(
            "select on_hand from public.stock_level where ingredient_id = %s and location_id = %s",
            UUID(ing or self.tomato),
            self.w.loc,
        )
        return int(got or 0)

    def cost(self, ing: str | None = None) -> str | None:
        got: str | None = self.ok("GET", f"/v1/ingredients/{ing or self.tomato}")["current_cost"]
        return got

    def rows(self) -> tuple[Any, ...]:
        """How much there is of everything an order or a delivery could write."""
        return tuple(
            self.w.one(f"select count(*) from public.{x} where tenant_id = %s", self.w.mine.tenant)
            for x in (
                "purchase_order", "purchase_order_line", "purchase_doc", "purchase_line",
                "stock_movement", "ingredient_price", "expense",
            )
        )  # fmt: skip

    def at_once(self, *calls: Callable[[], Any]) -> list[Any]:
        got: list[Any] = []
        threads = [threading.Thread(target=lambda c=c: got.append(c())) for c in calls]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        return got


@pytest.fixture
def d(w: World) -> Desk:
    return Desk(w)


def test_c1_an_order_moves_no_stock_no_price_and_no_expense(d: Desk) -> None:
    before = d.rows()
    seller = d.supplier()
    made = d.order(supplier_id=seller)
    assert (made["status"], made["supplier_id"], made["supplier_name"]) == (
        "pending", seller, "Abarrotes",
    )  # fmt: skip
    [line] = made["lines"]
    assert (line["qty"], line["unit"], line["qty_base"]) == ("10", "kg", "10000")
    assert (line["received_base"], line["pending_base"], line["extra_base"]) == ("0", "10000", "0")
    assert made["deliveries"] == [] and d.read(made) == made
    assert d.rows() == (before[0] + 1, before[1] + 1, *before[2:])
    assert (d.on_hand(), d.cost()) == (0, "0.015")


def test_c2_two_deliveries_raise_the_stock_and_finish_the_order(d: Desk) -> None:
    order = d.order(supplier_id=d.supplier())
    first = d.came(order, (0, "6", "kg", 12000))
    assert (first["status"], first["purchase_order_id"]) == ("confirmed", order["id"])
    assert (first["supplier_name"], first["total"]) == ("Abarrotes", 12000)
    assert (d.on_hand(), d.cost()) == (6000, "0.02")
    assert d.left(order) == ("pending", "6000", "4000", "0")
    second = d.came(order, (0, "4", "kg", 10000))
    assert (d.on_hand(), d.cost()) == (10000, "0.025")  # the price of that delivery
    assert d.left(order) == ("received", "10000", "0", "0")
    assert [(x["purchase_id"], x["total"]) for x in d.read(order)["deliveries"]] == [
        (first["id"], 12000), (second["id"], 10000),
    ]  # fmt: skip
    late = d.send(order, (0, "1", "kg", 100))
    assert error(late)[:2] == (409, "conflict") and "completo" in late.text
    assert d.on_hand() == 10000


def test_c3_what_is_on_order_is_taken_off_the_suggestion(d: Desk) -> None:
    level = {"location_id": str(d.w.loc), "min_qty": "8000", "max_qty": "12000"}
    lime = d.ingredient("Limón", levels=[level])

    def suggested(loc: UUID | None = None) -> Any:
        params = {"location_id": str(loc or d.w.loc)}
        got = d.ok("GET", "/v1/purchasing/reorder-suggestions", params=params)
        return [(x["on_hand"], x["on_order"], x["suggested_qty"])
                for g in got["groups"] for x in g["lines"]]  # fmt: skip

    assert suggested() == [("0", "0", "12000")]
    d.order((lime, "3", "kg"), location_id=str(d.w.loc2))  # another branch's
    assert suggested() == [("0", "0", "12000")]
    order = d.order((lime, "10", "kg"))
    assert suggested() == [("0", "10000", "2000")]
    d.came(order, (0, "6", "kg", 12000))
    assert suggested() == [("6000", "4000", "2000")]
    more = d.order((lime, "2", "kg"))
    assert suggested() == []  # nothing else to ask for
    for x in (order, more):
        d.ok("POST", f"{URL}/{x['id']}/cancel")
    assert suggested() == [("6000", "0", "6000")]


def test_c3_what_came_over_one_order_is_not_taken_off_another(d: Desk) -> None:
    level = {"location_id": str(d.w.loc), "min_qty": "50000", "max_qty": "50000"}
    lime = d.ingredient("Limón", levels=[level])
    salt = d.ingredient("Sal")
    big = d.order((lime, "1", "kg"), (salt, "1", "kg"))
    d.came(big, (0, "5", "kg", 100))  # 4 kg more than ordered, and the salt still to come
    d.order((lime, "10", "kg"))
    got = d.ok("GET", "/v1/purchasing/reorder-suggestions", params={"location_id": str(d.w.loc)})
    [line] = got["groups"][0]["lines"]
    assert (line["on_hand"], line["on_order"], line["suggested_qty"]) == ("5000", "10000", "35000")


def test_c4_the_same_delivery_sent_twice_enters_once(d: Desk) -> None:
    order = d.order()
    first = d.send(order, (0, "6", "kg", 12000), key="k1")
    again = d.send(order, (0, "6", "kg", 12000), key="k1")
    assert (first.status_code, again.status_code) == (201, 201) and again.json() == first.json()
    assert d.on_hand() == 6000
    other = d.send(order, (0, "4", "kg", 12000), key="k1")  # the key with another content
    assert error(other)[:2] == (409, "idempotency_conflict")
    twin = d.order()  # nor for another order
    assert error(d.send(twin, (0, "6", "kg", 12000), key="k1"))[:2] == (409, "idempotency_conflict")
    assert d.on_hand() == 6000 and d.left(order) == ("pending", "6000", "4000", "0")
    both = d.at_once(*[lambda: d.send(order, (0, "4", "kg", 10000), key="k2")] * 2)
    assert [x.status_code for x in both] == [201, 201] and both[0].json() == both[1].json()
    assert d.on_hand() == 10000


def test_c4_an_order_sent_twice_is_one_order(d: Desk) -> None:
    first, again = (d.call("POST", URL, key="o1", json=d.body()) for _ in "12")
    assert first.status_code == 201 and first.json() == again.json()
    assert len(d.ok("GET", URL)["items"]) == 1


def test_c5_reversing_one_of_two_deliveries_makes_it_pending_again(d: Desk) -> None:
    order = d.order()
    first = d.came(order, (0, "6", "kg", 12000))
    d.came(order, (0, "4", "kg", 10000))
    d.ok("POST", f"/v1/purchases/{first['id']}/reverse")
    assert (d.on_hand(), d.cost()) == (4000, "0.025")
    assert d.left(order) == ("pending", "4000", "6000", "0")
    assert [x["status"] for x in d.read(order)["deliveries"]] == ["reversed", "confirmed"]
    assert d.call("POST", f"/v1/purchases/{first['id']}/reverse").status_code == 409
    d.came(order, (0, "6", "kg", 13000))
    assert d.left(order)[0] == "received" and d.on_hand() == 10000


def test_c6_cancelling_keeps_what_came(d: Desk) -> None:
    order = d.order()
    came = d.came(order, (0, "6", "kg", 12000))
    gone = d.ok("POST", f"{URL}/{order['id']}/cancel")
    assert (gone["status"], gone["cancelled_by"]) == ("cancelled", str(d.w.mine.user))
    assert d.left(order) == ("cancelled", "6000", "0", "0")
    assert (d.on_hand(), d.cost()) == (6000, "0.02")
    assert d.ok("GET", f"/v1/purchases/{came['id']}")["status"] == "confirmed"
    assert d.ok("POST", f"{URL}/{order['id']}/cancel") == gone  # twice does nothing
    late = d.send(order, (0, "4", "kg", 10000))
    assert error(late)[:2] == (409, "conflict") and "canceló" in late.text
    # undone after: the stock goes down, and the order stays cancelled with nothing to come
    d.ok("POST", f"/v1/purchases/{came['id']}/reverse")
    assert d.left(order) == ("cancelled", "0", "0", "0") and d.on_hand() == 0
    whole = d.order()
    d.came(whole, (0, "10", "kg", 100))
    assert d.call("POST", f"{URL}/{whole['id']}/cancel").status_code == 409
    assert d.w.audits(UUID(order["id"])) == [
        "purchase_order.created", "purchase_order.received", "purchase_order.cancelled",
    ]  # fmt: skip


def test_c7_each_sees_and_receives_only_what_is_theirs(d: Desk) -> None:
    order = d.order()
    url, before = f"{URL}/{order['id']}", d.rows()
    here = d.w.member("manager", locations=[d.w.loc])
    there = d.w.member("manager", locations=[d.w.loc2])
    assert d.call("GET", url, here).status_code == 200
    for who in (there, d.w.other):
        assert d.call("GET", url, who).status_code == 404
        assert d.call("GET", URL, who).json()["items"] == []
        here_only = {"location_id": str(d.w.loc)}
        assert d.call("GET", URL, who, params=here_only).status_code == 404
        assert d.send(order, (0, "6", "kg", 1), who=who).status_code == 404
        assert d.call("POST", f"{url}/cancel", who).status_code == 404
        assert d.call("POST", URL, who, json=d.body()).status_code == 404
    for role, reads in (("support", 200), ("kitchen", 403), ("waiter", 403), ("cashier", 403)):
        who = d.w.member(role)
        assert d.call("GET", URL, who).status_code == reads, role
        assert d.call("GET", url, who).status_code == reads, role
        assert d.send(order, (0, "6", "kg", 1), who=who).status_code == 403, role
        assert d.call("POST", f"{url}/cancel", who).status_code == 403, role
        assert d.call("POST", URL, who, json=d.body()).status_code == 403, role
    assert d.rows() == before and d.on_hand() == 0 and d.left(order)[0] == "pending"


def test_c7_a_line_is_at_the_location_of_its_order(d: Desk) -> None:
    order = d.order()
    with pytest.raises(psycopg.errors.ForeignKeyViolation):
        d.w.admin.execute(
            "update public.purchase_order_line set location_id = %s where purchase_order_id = %s",
            (d.w.loc2, UUID(order["id"])),
        )


def test_c7_a_pin_session_orders_nothing(pins: Pins) -> None:
    pin = pins.staff_token(pins.session())
    line = {"line_id": str(uuid4()), "qty": "1", "unit": "g", "paid": 1}
    for method, url, body in (
        ("GET", URL, None), ("GET", f"{URL}/{uuid4()}", None),
        ("POST", f"{URL}/{uuid4()}/cancel", None),
        ("POST", f"{URL}/{uuid4()}/receipts", {"lines": [line]}),
    ):  # fmt: skip
        answer = pins.api.request(method, url, headers=auth(pin), json=body)
        assert answer.status_code == 403, url


def test_two_people_receiving_the_rest_at_once_enter_it_once(d: Desk) -> None:
    order = d.order()
    got = d.at_once(*[lambda: d.send(order, (0, "10", "kg", 20000))] * 3)
    assert sorted(x.status_code for x in got) == [201, 409, 409] and d.on_hand() == 10000


def test_cancelling_while_it_is_received_ends_in_one_of_the_two(d: Desk) -> None:
    for _ in range(5):
        order, before = d.order(), d.on_hand()
        receive = partial(d.send, order, (0, "10", "kg", 20000))
        got = d.at_once(receive, partial(d.call, "POST", f"{URL}/{order['id']}/cancel"))
        status = d.left(order)[0]
        codes, came = ([201, 409], 10000) if status == "received" else ([200, 409], 0)
        assert (sorted(x.status_code for x in got), d.on_hand() - before) == (codes, came)


def test_more_than_what_was_ordered_goes_in_and_is_said(d: Desk) -> None:
    order = d.order()
    d.came(order, (0, "6", "kg", 12000))
    d.came(order, (0, "5.5", "kg", 11000))
    assert d.left(order) == ("received", "11500", "0", "1500") and d.on_hand() == 11500


def test_packs_and_base_units_add_up_exactly(d: Desk) -> None:
    pack = [{"name": "caja", "qty_base": "333.333333", "is_default": True}]
    chile = d.ingredient("Chile", purchase_units=pack)
    order = d.order((chile, "3", "caja"))
    assert d.left(order) == ("pending", "0", "999.999999", "0")
    d.came(order, (0, "1", "caja", 1000))
    d.came(order, (0, "0.6666", "kg", 1000))
    assert d.left(order) == ("pending", "999.933333", "0.066666", "0")
    # the pack changes after the order: what was asked for stays as it was
    boxes = d.order((chile, "2", "caja"))
    d.w.admin.execute(
        "update public.unit_conversion set factor = 500 where ingredient_id = %s", (UUID(chile),)
    )
    d.came(boxes, (0, "1", "caja", 1000))
    assert d.left(boxes) == ("pending", "500", "166.666666", "0")


def test_iva_is_per_line_and_the_cents_add_up(d: Desk) -> None:
    oil = d.ingredient("Aceite", "ml")
    order = d.order((d.tomato, "1", "kg"), (oil, "1", "l"))
    lines = [
        {"line_id": order["lines"][0]["id"], "qty": "1", "unit": "kg", "paid": 2000},
        {"line_id": order["lines"][1]["id"], "qty": "1", "unit": "l", "paid": 9999,
         "includes_iva": True},
    ]  # fmt: skip
    url = f"{URL}/{order['id']}/receipts"
    made = d.ok("POST", url, 201, json={"lines": lines})
    # 99.99 / 1.16 = 86.1983 pesos
    assert (made["subtotal"], made["tax"], made["total"]) == (2000 + 8620, 1379, 11999)
    assert [x["line_total"] for x in made["lines"]] == [2000, 8620]
    assert (d.cost(), d.cost(oil)) == ("0.02", "0.086198")

    def boxes() -> list[bool]:
        return [d.ok("GET", f"/v1/ingredients/{i}")["buys_with_iva"] for i in (d.tomato, oil)]

    assert boxes() == [False, True]
    next_one = d.order((d.tomato, "1", "kg"), (oil, "1", "l"))
    second = d.came(next_one, (0, "1", "kg", 2320), (1, "1", "l", 5000), includes_iva=False)
    assert boxes() == [False, False]
    d.ok("POST", f"/v1/purchases/{second['id']}/reverse")
    assert boxes() == [False, True]  # each as its own line said, not as the whole purchase


def test_what_was_archived_after_ordering(d: Desk) -> None:
    seller, salt = d.supplier(), d.ingredient("Sal")
    order = d.order((d.tomato, "1", "kg"), (salt, "1", "kg"), supplier_id=seller)
    d.w.admin.execute("update public.supplier set is_active = false where id = %s", (seller,))
    d.ok("DELETE", f"/v1/ingredients/{salt}", 204)
    refused = d.send(order, (0, "1", "kg", 100), (1, "1", "kg", 100))
    assert refused.status_code == 422 and "«Sal» está archivado" in refused.text
    assert d.on_hand() == 0  # all of it or nothing
    d.came(order, (0, "1", "kg", 100))  # what is not archived still comes in, from who sold it
    assert d.ok("POST", f"{URL}/{order['id']}/cancel")["status"] == "cancelled"
    for body in (d.body((salt, "1", "kg")), d.body(supplier_id=seller)):
        again = d.call("POST", URL, json=body)
        assert again.status_code == 422 and "archivado" in again.text


def test_what_is_refused_saves_nothing(d: Desk) -> None:
    order, other = d.order(), d.order()
    before = d.rows()
    for body in (
        d.body((d.tomato, "0", "kg")), d.body((d.tomato, "1", "caja")), {**d.body(), "lines": []},
        d.body((d.tomato, "1", "kg"), (d.tomato, "2", "kg")),
    ):  # fmt: skip
        assert d.call("POST", URL, json=body).status_code == 422, body
    for body in (
        d.body((str(uuid4()), "1", "kg")), d.body(location_id=str(uuid4())),
        d.body(supplier_id=str(uuid4())),
    ):  # fmt: skip
        assert d.call("POST", URL, json=body).status_code == 404, body
    for came in (
        [(0, "0", "kg", 1)], [(0, "1", "caja", 1)], [(0, "1", "kg", -1)],
        [(0, "1", "kg", 1), (0, "1", "kg", 1)], [],
    ):  # fmt: skip
        assert d.send(order, *came).status_code == 422, came
    mixed = d.send({**order, "lines": other["lines"]}, (0, "1", "kg", 1))
    assert mixed.status_code == 422 and "Ábrelo otra vez" in mixed.text
    assert d.rows() == before


def upload(d: Desk, *kilos: str) -> Any:
    """The draft of an invoice with one line of tomato for each quantity, at $20 a kilo."""
    day = d.w.one("select app.price_today(%s)", d.w.mine.tenant)
    lines = "".join(
        concepto(f"JITOMATE {n}", kg, "20.00", f"{int(kg) * 20}.00") for n, kg in enumerate(kilos)
    )
    total = f"{sum(map(int, kilos)) * 20}.00"
    xml = cfdi(lines, uuid=str(uuid4()), subtotal=total, total=total, fecha=f"{day}T09:15:00")
    answer = d.call(
        "POST", "/v1/purchases/import/cfdi", data={"location_id": str(d.w.loc)},
        files={"file": ("factura.xml", xml, "text/xml")},
    )  # fmt: skip
    assert answer.status_code == 201, answer.text
    return answer.json()["purchase"]


def confirm(d: Desk, draft: Any, *same: Any) -> Any:
    says = [
        {"line_id": x["id"], "ingredient_id": d.tomato, "qty_per_unit": "1000"}
        for x in draft["lines"]
    ]
    body = {"lines": says, "same_goods": [x["id"] for x in same]}
    return d.call("POST", f"/v1/purchases/{draft['id']}/confirm", json=body)


def undo(d: Desk, purchase: Any) -> Any:
    return d.call("POST", f"/v1/purchases/{purchase['id']}/reverse")


@pytest.mark.parametrize("undone", [False, True])
@pytest.mark.parametrize(
    ("kilos", "says"),
    [
        (("10",), ("received", "10000", "0", "0")),
        (("6",), ("pending", "6000", "4000", "0")),
        (("7", "5"), ("received", "12000", "0", "2000")),
    ],
)
def test_the_invoice_that_comes_later_says_what_came(
    d: Desk, kilos: tuple[str, ...], says: tuple[str, str, str, str], undone: bool
) -> None:
    order = d.order()
    came = d.came(order, (0, "10", "kg", 20000))
    draft = upload(d, *kilos)
    if undone:  # before the invoice was saved
        assert undo(d, came).status_code == 200
    for _ in "12":  # and saved again it is the same
        assert confirm(d, draft, came).status_code == 200
        assert (d.left(order), d.on_hand()) == (says, int(says[1]))
    assert [x["purchase_id"] for x in d.read(order)["deliveries"]] == [draft["id"]]
    assert undo(d, draft).status_code == 200  # and without the invoice nothing came
    assert d.on_hand() == 0 and d.left(order) == ("pending", "0", "10000", "0")


def test_what_the_invoice_did_not_bring_can_still_come(d: Desk) -> None:
    order = d.order()
    assert confirm(d, upload(d, "6"), d.came(order, (0, "10", "kg", 20000))).status_code == 200
    d.came(order, (0, "4", "kg", 8000))
    assert d.on_hand() == 10000 and d.left(order) == ("received", "10000", "0", "0")


def test_one_invoice_is_shared_among_what_it_replaces(d: Desk) -> None:
    """6 kg of one order, 3 kg of another and 1 kg with no order; the invoice says 20, twice it."""
    a, b = d.order(), d.order()
    first, second = d.came(a, (0, "6", "kg", 1)), d.came(b, (0, "3", "kg", 1))
    body = {"location_id": str(d.w.loc), "ingredient_id": d.tomato, "qty": "1", "unit": "kg"}
    loose = d.ok("POST", "/v1/inventory/receipts", 201, json=body | {"paid": 1})
    assert confirm(d, upload(d, "20"), first, second, loose).status_code == 200
    assert d.on_hand() == 20000
    assert d.left(a) == ("received", "12000", "0", "2000")
    assert d.left(b) == ("pending", "6000", "4000", "0")


def test_the_invoice_counts_what_nobody_typed(d: Desk) -> None:
    """Tomato and salt were ordered and only the tomato was typed; the invoice brings both."""
    salt = d.ingredient("Sal", levels=[
        {"location_id": str(d.w.loc), "min_qty": "8000", "max_qty": "20000"}])  # fmt: skip
    order = d.order((d.tomato, "10", "kg"), (salt, "5", "kg"))
    came = d.came(order, (0, "10", "kg", 20000))
    draft = upload(d, "10", "5")
    says = [
        {"line_id": x["id"], "ingredient_id": i, "qty_per_unit": "1000"}
        for x, i in zip(draft["lines"], (d.tomato, salt), strict=True)
    ]
    body = {"lines": says, "same_goods": [came["id"]]}
    saved = d.ok("POST", f"/v1/purchases/{draft['id']}/confirm", json=body)
    assert saved["purchase_order_id"] is None
    now = d.read(order)
    assert (now["status"], [x["received_base"] for x in now["lines"]]) == (
        "received", ["10000", "5000"])  # fmt: skip
    assert [x["purchase_id"] for x in now["deliveries"]] == [draft["id"]]
    assert d.send(order, (1, "5", "kg", 1)).status_code == 409 and d.on_hand(salt) == 5000
    low = d.ok("GET", "/v1/purchasing/reorder-suggestions", params={"location_id": str(d.w.loc)})
    [line] = [x for g in low["groups"] for x in g["lines"]]
    assert (line["on_order"], line["suggested_qty"]) == ("0", "15000")
    said = d.w.one(
        "select after -> 'deliveries' ->> 0 from public.audit_log"
        " where action = 'purchase.replaced_deliveries' and tenant_id = %s",
        d.w.mine.tenant,
    )
    assert said == came["id"]
    assert undo(d, draft).status_code == 200
    now = d.read(order)
    assert [x["pending_base"] for x in now["lines"]] == ["10000", "5000"]


def test_what_nobody_typed_does_not_go_to_a_cancelled_order(d: Desk) -> None:
    salt = d.ingredient("Sal")
    gone, live = (d.order((d.tomato, "5", "kg"), (salt, "9", "kg")) for _ in "12")
    came = [d.came(x, (0, "5", "kg", 1)) for x in (gone, live)]
    d.ok("POST", f"{URL}/{gone['id']}/cancel")
    draft = upload(d, "10", "9")
    says = [
        {"line_id": x["id"], "ingredient_id": i, "qty_per_unit": "1000"}
        for x, i in zip(draft["lines"], (d.tomato, salt), strict=True)
    ]
    body = {"lines": says, "same_goods": [x["id"] for x in came]}
    d.ok("POST", f"/v1/purchases/{draft['id']}/confirm", json=body)
    assert [d.read(x)["lines"][1]["received_base"] for x in (gone, live)] == ["0", "9000"]
    assert [d.read(x)["status"] for x in (gone, live)] == ["cancelled", "received"]


def test_a_delivery_stays_with_the_invoice_that_stands_for_it(d: Desk) -> None:
    order = d.order()
    came = d.came(order, (0, "10", "kg", 20000))
    first, second = upload(d, "10"), upload(d, "3")
    assert confirm(d, first, came).status_code == 200
    assert confirm(d, second, came).status_code == 200
    assert d.left(order) == ("received", "10000", "0", "0")
    assert undo(d, first).status_code == 200
    assert d.left(order) == ("pending", "0", "10000", "0")
    third = upload(d, "10")  # the first one again, after it was undone
    assert confirm(d, third, came).status_code == 200
    assert d.left(order) == ("received", "10000", "0", "0")


def test_an_invoice_and_an_undo_at_once_agree_with_the_stock(d: Desk) -> None:
    order = d.order()
    came = d.came(order, (0, "10", "kg", 20000))
    draft = upload(d, "10")
    d.at_once(partial(confirm, d, draft, came), partial(undo, d, came))
    assert d.on_hand() == 10000 and d.left(order) == ("received", "10000", "0", "0")


def test_a_trace_of_rounding_is_not_pending(d: Desk) -> None:
    pack = [{"name": "caja", "qty_base": "333.333333", "is_default": True}]
    order = d.order((d.ingredient("Chile", purchase_units=pack), "1", "caja"))
    for _ in "123":
        d.came(order, (0, "0.25", "caja", 1000))
    assert d.left(order)[0] == "pending"
    d.came(order, (0, "0.25", "caja", 1000))
    assert d.left(order) == ("received", "333.333332", "0", "0")
    one = d.order((d.tomato, "1000", "kg"))
    d.came(one, (0, "999.999", "kg", 1000))  # 1 g of a ton is still goods
    assert d.left(one) == ("pending", "999999", "1", "0")


def test_two_amounts_that_do_not_fit_in_one_total_are_refused(d: Desk) -> None:
    order = d.order((d.tomato, "10", "kg"), (d.ingredient("Sal"), "10", "kg"))
    before = d.rows()
    most = 2**53 - 1
    assert d.send(order, (0, "1", "kg", most), (1, "1", "kg", most)).status_code == 422
    assert d.rows() == before


def test_what_came_is_added_up_once_for_all_the_orders(d: Desk) -> None:
    """200 orders of 30 lines, all received: line by line, each of these took seconds."""
    level = {"location_id": str(d.w.loc), "min_qty": "8000", "max_qty": "12000"}
    goods = [UUID(d.ingredient(f"I{n}", levels=[level])) for n in range(30)]
    ids = {"t": d.w.mine.tenant, "l": d.w.loc, "u": d.w.mine.user, "i": goods}
    d.w.admin.execute(
        """
        with o as (insert into public.purchase_order (tenant_id, location_id, created_by)
          select %(t)s, %(l)s, %(u)s from generate_series(1, 200) returning id),
        ol as (insert into public.purchase_order_line
            (tenant_id, location_id, purchase_order_id, ingredient_id, qty, unit, qty_base)
          select %(t)s, %(l)s, o.id, i, 1, 'g', 1 from o, unnest(%(i)s::uuid[]) i
          returning id, ingredient_id),
        doc as (insert into public.purchase_doc (tenant_id, location_id, kind, status,
            document_date, received_at, subtotal, tax, total)
          values (%(t)s, %(l)s, 'manual', 'confirmed', current_date, now(), 1, 0, 1) returning id)
        insert into public.purchase_line (tenant_id, purchase_doc_id, description, qty, unit,
          unit_price_net, ingredient_id, qty_base, line_total, match, purchase_order_line_id)
        select %(t)s, doc.id, 'x', 1, 'g', 1, ol.ingredient_id, 1, 1, 'matched', ol.id from doc, ol
        """,
        ids,
    )
    for table in ("purchase_order", "purchase_order_line", "purchase_doc", "purchase_line"):
        d.w.admin.execute(f"analyze public.{table}")  # as autovacuum does after so many rows
    low = "/v1/purchasing/reorder-suggestions"
    start = time.monotonic()
    assert d.ok("GET", URL, params={"status": "pending"})["items"] == []
    assert len(d.ok("GET", URL)["items"]) == 50
    got = d.ok("GET", low, params={"location_id": str(d.w.loc)})["groups"]
    assert {x["on_order"] for g in got for x in g["lines"]} == {"0"}
    assert time.monotonic() - start < 2


def test_the_list_is_newest_first_in_pages_and_filters(d: Desk) -> None:
    seller = d.supplier()
    a, b = d.order(supplier_id=seller), d.order()
    c = d.order(location_id=str(d.w.loc2))
    d.came(a, (0, "10", "kg", 1))
    d.ok("POST", f"{URL}/{b['id']}/cancel")

    def ids(**params: Any) -> list[str]:
        return [x["id"] for x in d.ok("GET", URL, params=params)["items"]]

    assert ids() == [c["id"], b["id"], a["id"]]
    assert ids(status="received") == [a["id"]] and ids(status="cancelled") == [b["id"]]
    assert ids(status="pending") == [c["id"]] and ids(supplier_id=seller) == [a["id"]]
    assert ids(location_id=str(d.w.loc)) == [b["id"], a["id"]]
    first = d.ok("GET", URL, params={"limit": 2})
    rest = d.ok("GET", URL, params={"limit": 2, "cursor": first["next_cursor"]})
    assert [x["id"] for x in first["items"] + rest["items"]] == ids()
    assert rest["next_cursor"] is None
