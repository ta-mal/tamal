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


def upload(d: Desk, *kilos: str, loc: UUID | None = None) -> Any:
    """The draft of an invoice with one line of tomato for each quantity, at $20 a kilo."""
    day = d.w.one("select app.price_today(%s)", d.w.mine.tenant)
    lines = "".join(
        concepto(f"JITOMATE {n}", kg, "20.00", f"{int(kg) * 20}.00") for n, kg in enumerate(kilos)
    )
    total = f"{sum(map(int, kilos)) * 20}.00"
    xml = cfdi(lines, uuid=str(uuid4()), subtotal=total, total=total, fecha=f"{day}T09:15:00")
    answer = d.call(
        "POST", "/v1/purchases/import/cfdi", data={"location_id": str(loc or d.w.loc)},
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


@pytest.mark.parametrize(
    ("kilos", "says"),
    [
        (("10",), ("received", "10000", "0", "0")),
        (("6",), ("pending", "6000", "4000", "0")),
        (("7", "5"), ("received", "12000", "0", "2000")),
    ],
)
def test_the_invoice_that_comes_later_says_what_came(
    d: Desk, kilos: tuple[str, ...], says: tuple[str, str, str, str]
) -> None:
    order = d.order()
    came = d.came(order, (0, "10", "kg", 20000))
    draft = upload(d, *kilos)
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
    before = d.rows()
    taken = confirm(d, second, came)  # else the same goods would come in twice (TM-2232)
    assert error(taken)[:2] == (409, "conflict") and "otra factura" in taken.text
    assert d.rows() == before and d.left(order) == ("received", "10000", "0", "0")
    assert undo(d, first).status_code == 200
    assert d.left(order) == ("pending", "0", "10000", "0")
    third = upload(d, "10")  # the first one again, after it was undone
    late = confirm(d, third, came)  # cancelled with the first: nothing is left to take
    assert error(late)[:2] == (409, "conflict") and "se canceló" in late.text
    assert d.left(order) == ("pending", "0", "10000", "0") and d.on_hand() == 0


def test_an_invoice_and_an_undo_at_once_agree_with_the_stock(d: Desk) -> None:
    order = d.order()
    came = d.came(order, (0, "10", "kg", 20000))
    draft = upload(d, "10")
    got = d.at_once(partial(confirm, d, draft, came), partial(undo, d, came))
    assert sorted(x.status_code for x in got) == [200, 409]
    assert (d.on_hand(), d.left(order)) == (
        (10000, ("received", "10000", "0", "0"))
        if d.ok("GET", f"/v1/purchases/{draft['id']}")["status"] == "confirmed"
        else (0, ("pending", "0", "10000", "0"))
    )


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


# TM-2232: the invoice of an order, or of a part of a delivery ------------------------------------


def seller(d: Desk) -> str:
    """Who the invoices of `upload` are from."""
    return str(
        d.w.one(
            "insert into public.supplier (tenant_id, name, kind, rfc)"
            " values (%s, 'Carnes Selectas', 'cfdi', 'CSB150301AB1') returning id",
            d.w.mine.tenant,
        )
    )


def priced_before(d: Desk) -> None:
    """A cost typed the very day of an invoice stays over the invoice's: these are from before."""
    d.w.admin.execute(
        "update public.ingredient_price set effective_from = effective_from - 9"
        " where tenant_id = %s",
        (d.w.mine.tenant,),
    )


def save(d: Desk, draft: Any, *goods: str, order: Any = None, same: tuple[Any, ...] = (),
         per: str = "1000", who: Any = None) -> Any:  # fmt: skip
    """Saves the invoice: `goods` are its lines' ingredients, `order` as the person saw it."""
    says = [
        {"line_id": x["id"], "ingredient_id": i, "qty_per_unit": per}
        for x, i in zip(draft["lines"], goods or [d.tomato] * len(draft["lines"]), strict=True)
    ]
    body: dict[str, Any] = {"lines": says, "same_goods": [x["id"] for x in same]}
    if order is not None:
        seen = [{"line_id": x["id"], "received_base": x["received_base"]} for x in order["lines"]]
        body["purchase_order"] = {"id": order["id"], "lines": seen}
    return d.call("POST", f"/v1/purchases/{draft['id']}/confirm", who, json=body)


def saved(d: Desk, draft: Any, *goods: str, **more: Any) -> Any:
    answer = save(d, draft, *goods, **more)
    assert answer.status_code == 200, answer.text
    return answer.json()


@pytest.mark.parametrize(
    ("kilos", "says"),
    [
        (("8",), ("received", "8000", "0", "0")),
        (("5",), ("pending", "5000", "3000", "0")),
        (("7", "4"), ("received", "11000", "0", "3000")),
    ],
)
def test_2232_c1_the_invoice_of_an_order_receives_it(
    d: Desk, kilos: tuple[str, ...], says: tuple[str, str, str, str]
) -> None:
    priced_before(d)
    order = d.order((d.tomato, "8", "kg"), supplier_id=seller(d))
    made = saved(d, upload(d, *kilos), order=order)
    assert made["purchase_order_id"] == order["id"]
    assert (d.on_hand(), d.cost(), d.left(order)) == (int(says[1]), "0.02", says)
    [one] = d.read(order)["deliveries"]
    assert (one["purchase_id"], one["status"]) == (made["id"], "confirmed")
    # C5: cancelled, that quantity is still to come and the cost is the one before
    assert undo(d, made).status_code == 200
    assert (d.on_hand(), d.cost()) == (0, "0.015")
    assert d.left(order) == ("pending", "0", "8000", "0")
    assert d.w.audits(UUID(order["id"])) == ["purchase_order.created", "purchase_order.received"]


def test_2232_c1_packs_count_in_the_base_unit_and_what_was_not_ordered_only_enters(
    d: Desk,
) -> None:
    pack = [{"name": "caja", "qty_base": "4000", "is_default": True}]
    chile, salt = d.ingredient("Chile", purchase_units=pack), d.ingredient("Sal")
    order = d.order((chile, "2", "caja"), supplier_id=seller(d))
    draft = upload(d, "5", "3")  # 5 units that hold 1 kg each, and salt
    saved(d, draft, chile, salt, order=order)
    assert d.left(order) == ("pending", "5000", "3000", "0")
    assert (d.on_hand(chile), d.on_hand(salt)) == (5000, 3000)
    assert len(d.read(order)["lines"]) == 1
    low = saved(d, upload(d, "3"), chile, order=d.read(order))  # the rest, with its own invoice
    assert d.left(order) == ("received", "8000", "0", "0") and d.on_hand(chile) == 8000
    assert undo(d, low).status_code == 200  # gives back its own part, not the first one's
    assert d.left(order) == ("pending", "5000", "3000", "0") and d.on_hand(chile) == 5000


def test_2232_c1_a_part_received_by_hand_before_and_the_rest_by_invoice(d: Desk) -> None:
    order = d.order((d.tomato, "8", "kg"), supplier_id=seller(d))
    d.came(order, (0, "5", "kg", 10000))
    made = saved(d, upload(d, "3"), order=d.read(order))
    assert d.left(order) == ("received", "8000", "0", "0") and d.on_hand() == 8000
    assert undo(d, made).status_code == 200
    assert d.left(order) == ("pending", "5000", "3000", "0") and d.on_hand() == 5000


def test_2232_c2_no_order_leaves_the_order_as_it_was(d: Desk) -> None:
    order = d.order((d.tomato, "8", "kg"), supplier_id=seller(d))
    made = saved(d, upload(d, "8"))
    assert made["purchase_order_id"] is None
    assert d.on_hand() == 8000 and d.read(order) == order


def test_2232_c3_an_order_of_somebody_else_is_refused_and_not_told(d: Desk) -> None:
    mine = seller(d)
    draft = upload(d, "8")
    here = d.w.member("manager", locations=[d.w.loc])
    far = d.order(location_id=str(d.w.loc2), supplier_id=mine)
    foreign = d.call(
        "POST", "/v1/ingredients", d.w.other, json={"name": "Jitomate", "base_unit": "g"}
    ).json()["id"]
    loc = d.w.one(
        "insert into public.location (tenant_id, name, timezone)"
        " values (%s, 'Otra', 'America/Mexico_City') returning id",
        d.w.other.tenant,
    )
    body = {
        "location_id": str(loc),
        "lines": [{"ingredient_id": foreign, "qty": "1", "unit": "kg"}],
    }
    other = d.call("POST", URL, d.w.other, json=body).json()
    unknown = {"id": str(uuid4()), "lines": far["lines"]}
    wrong = (d.order(supplier_id=d.supplier()), far, other, unknown)
    before = d.rows()
    said = set()
    for order in wrong:
        for who in (None, here):
            answer = save(d, draft, order=order, who=who)
            assert answer.status_code == 404, answer.text
            said.add((answer.json()["error"]["message"], answer.json()["error"]["message_es"]))
    assert len(said) == 1  # whichever it is, the answer is the same
    assert d.rows() == before and d.on_hand() == 0
    assert d.ok("GET", f"/v1/purchases/{draft['id']}")["status"] == "draft"


def test_2232_c3_an_order_that_changed_meanwhile_saves_nothing(d: Desk) -> None:
    who = seller(d)

    def changed(change: Callable[[Any], Any]) -> str:
        order = d.order((d.tomato, "8", "kg"), supplier_id=who)
        d.came(order, (0, "1", "kg", 100))
        seen, draft = d.read(order), upload(d, "7")
        change(seen)
        before, now = d.rows(), d.read(order)
        answer = save(d, draft, order=seen)
        assert error(answer)[:2] == (409, "conflict"), answer.text
        assert d.rows() == before and d.read(order) == now
        assert d.ok("GET", f"/v1/purchases/{draft['id']}")["status"] == "draft"
        return str(answer.json()["error"]["message_es"])

    assert "cambió" in changed(lambda o: d.came(o, (0, "2", "kg", 100)))  # received in part
    assert "cambió" in changed(lambda o: d.came(o, (0, "7", "kg", 100)))  # and whole
    assert "canceló" in changed(lambda o: d.ok("POST", f"{URL}/{o['id']}/cancel"))
    assert "cambió" in changed(lambda o: undo(d, {"id": o["deliveries"][0]["purchase_id"]}))
    whole = d.order((d.tomato, "1", "kg"), supplier_id=who)
    d.came(whole, (0, "1", "kg", 100))
    late = save(d, upload(d, "1"), order=d.read(whole))
    assert late.status_code == 409 and "completo" in late.text


def test_2232_an_order_that_is_not_of_the_invoice_or_counts_twice_is_refused(d: Desk) -> None:
    who, salt = seller(d), d.ingredient("Sal")
    order = d.order((d.tomato, "8", "kg"), (salt, "2", "kg"), supplier_id=who)
    came = d.came(order, (0, "8", "kg", 100))
    now, draft = d.read(order), upload(d, "8")
    before = d.rows()
    pepper = d.ingredient("Pimienta")
    assert save(d, draft, pepper, order=now).status_code == 422  # nothing in common
    # the delivery that it replaces already counts for its own order
    other = d.order((d.tomato, "8", "kg"), supplier_id=who)
    before = d.rows()
    assert save(d, draft, order=other, same=(came,)).status_code == 422
    half = {**now, "lines": now["lines"][:1]}
    assert save(d, draft, order=half).status_code == 409
    assert d.rows() == before and d.on_hand() == 8000


def test_2232_goods_typed_with_no_order_and_then_the_invoice_of_the_order(d: Desk) -> None:
    order = d.order((d.tomato, "8", "kg"), supplier_id=seller(d))
    body = {"location_id": str(d.w.loc), "ingredient_id": d.tomato, "qty": "8", "unit": "kg"}
    loose = d.ok("POST", "/v1/inventory/receipts", 201, json=body | {"paid": 1})
    draft = upload(d, "8")
    for _ in "12":  # the first answer was lost
        made = saved(d, draft, order=order, same=(loose,))
        assert made["purchase_order_id"] == order["id"]
        assert d.on_hand() == 8000 and d.left(order) == ("received", "8000", "0", "0")
    assert undo(d, made).status_code == 200
    assert d.on_hand() == 0 and d.left(order) == ("pending", "0", "8000", "0")


def test_2232_c4_a_lost_answer_and_taps_at_once_raise_the_stock_once(d: Desk) -> None:
    order = d.order((d.tomato, "8", "kg"), supplier_id=seller(d))
    draft = upload(d, "8")
    got = d.at_once(*[lambda: save(d, draft, order=order)] * 4)
    assert [x.status_code for x in got] == [200] * 4
    before = d.rows()
    assert save(d, draft, order=order).json() == got[0].json()  # as it was sent, though it changed
    assert d.rows() == before and d.on_hand() == 8000
    assert d.left(order) == ("received", "8000", "0", "0")


def test_2232_c4_somebody_saved_it_with_no_order_first(d: Desk) -> None:
    order = d.order((d.tomato, "8", "kg"), supplier_id=seller(d))
    draft = upload(d, "8")
    saved(d, draft)
    before = d.rows()
    late = save(d, draft, order=order)
    assert late.status_code == 409 and "ya se había guardado" in late.text
    assert d.rows() == before and d.read(order) == order


def test_2232_c4_two_invoices_or_two_ways_at_once_count_once(d: Desk) -> None:
    who = seller(d)

    def race(other: Callable[[Any], Callable[[], Any]]) -> tuple[list[int], int, Any]:
        order, before = d.order((d.tomato, "8", "kg"), supplier_id=who), d.on_hand()
        draft = upload(d, "8")
        got = d.at_once(lambda: save(d, draft, order=order), other(order))
        assert all(x.status_code < 500 for x in got), [x.text for x in got]
        return sorted(x.status_code for x in got), d.on_hand() - before, d.left(order)

    def another_invoice(order: Any) -> Callable[[], Any]:
        return partial(save, d, upload(d, "8"), order=order)

    done = ("received", "8000", "0", "0")
    for _ in range(4):
        assert race(another_invoice) == ([200, 409], 8000, done)
        assert race(lambda o: lambda: d.send(o, (0, "8", "kg", 100))) in (
            ([200, 409], 8000, done), ([201, 409], 8000, done),
        )  # fmt: skip
        codes, came, left = race(lambda o: lambda: d.call("POST", f"{URL}/{o['id']}/cancel"))
        assert codes == [200, 409]
        assert (came, left) in ((8000, done), (0, ("cancelled", "0", "0", "0")))


def test_2232_c5_an_invoice_cancelled_and_sent_again_at_once(d: Desk) -> None:
    order = d.order((d.tomato, "8", "kg"), supplier_id=seller(d))
    draft = upload(d, "8")
    saved(d, draft, order=order)
    got = d.at_once(
        *[partial(undo, d, draft)] * 2, *[lambda: save(d, draft, order=order)] * 2
    )  # fmt: skip
    assert all(x.status_code in (200, 409) for x in got)
    assert d.on_hand() == 0 and d.left(order) == ("pending", "0", "8000", "0")


class Part:
    """10 kg of tomato for $116 with IVA and 6 kg of salt for $60 with none, typed in one delivery
    of an order; a dish uses 100 g of each."""

    def __init__(self, d: Desk) -> None:
        self.d = d
        self.salt = d.ingredient("Sal", unit_cost="0.005")
        priced_before(d)
        self.dish = d.w.one(
            "insert into public.menu_item (tenant_id, name) values (%s, 'Salsa') returning id",
            d.w.mine.tenant,
        )
        d.w.admin.execute(
            "insert into public.menu_item_price (tenant_id, menu_item_id, location_id, price_gross,"
            " effective_from) values (%s, %s, %s, 5000, app.price_today(%s) - 20)",
            (d.w.mine.tenant, self.dish, d.w.loc, d.w.mine.tenant),
        )
        uses = [{"ingredient_id": i, "qty": "100", "unit": "g"} for i in (d.tomato, self.salt)]
        d.ok("POST", "/v1/recipes", 201, json={
            "target_kind": "menu_item", "target_id": str(self.dish), "yield_qty": "1",
            "lines": uses})  # fmt: skip
        self.order = d.order((d.tomato, "10", "kg"), (self.salt, "6", "kg"), supplier_id=seller(d))
        lines = [
            {"line_id": self.order["lines"][0]["id"], "qty": "10", "unit": "kg", "paid": 11600,
             "includes_iva": True},
            {"line_id": self.order["lines"][1]["id"], "qty": "6", "unit": "kg", "paid": 6000},
        ]  # fmt: skip
        url = f"{URL}/{self.order['id']}/receipts"
        self.hand = d.ok("POST", url, 201, json={"lines": lines})

    def now(self) -> tuple[Any, ...]:
        """Stock and cost of each, what the dish costs, and what came and is pending."""
        d = self.d
        cost = d.w.one(
            "select cost from public.dish_cost_snapshot where menu_item_id = %s"
            " order by date desc limit 1",
            self.dish,
        )
        came = [(x["received_base"], x["pending_base"]) for x in d.read(self.order)["lines"]]
        return d.on_hand(), d.cost(), d.on_hand(self.salt), d.cost(self.salt), cost, came

    def rest(self) -> Any:
        """The delivery that stands with what the invoice did not bring."""
        items = self.d.ok("GET", "/v1/purchases", params={"status": "confirmed"})["items"]
        [one] = [x for x in items if x["capture"] == "manual"]
        return one


ALL = [("10000", "0"), ("6000", "0")]


def test_2232_c6_an_invoice_of_a_part_replaces_only_what_it_brings(d: Desk) -> None:
    p = Part(d)
    assert p.now() == (10000, "0.01", 6000, "0.01", 200, ALL)
    moved = "select count(*) from public.stock_movement where ingredient_id = %s"
    draft = upload(d, "10")
    for _ in "12":  # and again when the answer is lost
        saved(d, draft, same=(p.hand,))
        assert p.now() == (10000, "0.02", 6000, "0.01", 300, ALL)
    assert d.w.one(moved, UUID(p.salt)) == 1  # the salt was not touched
    rest = p.rest()
    assert (rest["total"], rest["purchase_order_id"]) == (6000, p.order["id"])
    assert rest["goods"] == [{"ingredient_id": p.salt, "qty": "6000"}]
    full = d.ok("GET", f"/v1/purchases/{rest['id']}")
    assert (full["subtotal"], full["tax"], full["received_at"]) == (6000, 0, p.hand["received_at"])
    gone = d.ok("GET", f"/v1/purchases/{p.hand['id']}")
    assert (gone["status"], gone["subtotal"], gone["tax"], gone["total"]) == (
        "reversed", 10000, 1600, 11600)  # fmt: skip
    assert [x["ingredient_id"] for x in gone["lines"]] == [d.tomato]
    points = d.ok("GET", f"/v1/ingredients/{p.salt}/price-history")["items"]
    assert [x["purchase_id"] for x in points] == [None, rest["id"]]  # and its history says where
    ids = [x["purchase_id"] for x in d.read(p.order)["deliveries"]]
    assert sorted(ids) == sorted([draft["id"], rest["id"]])
    url = f"/v1/inventory/movements?location_id={d.w.loc}&ingredient_id={p.salt}"
    assert [x["source_id"] for x in d.ok("GET", url)["items"]] == [rest["id"]]


@pytest.mark.parametrize("counted", [False, True])
def test_2232_c7_cancelling_what_is_left_of_the_delivery(d: Desk, counted: bool) -> None:
    """Its movement was made by the delivery that it was a part of."""
    p = Part(d)
    if counted:
        line = {"ingredient_id": p.salt, "entries": [{"qty": "5900", "unit": "g"}]}
        d.ok("POST", "/v1/inventory/quick-counts", 201,
             json={"location_id": str(d.w.loc), "lines": [line]})  # fmt: skip
    saved(d, upload(d, "10"), same=(p.hand,))
    has = 5900 if counted else 6000
    assert p.now()[2:4] == (has, "0.01")
    rest = p.rest()
    said = d.ok("GET", f"/v1/purchases/{rest['id']}")["cancel"]
    assert said["stock_stays"] == (["Sal"] if counted else []) and said["below_zero"] == []
    assert [(c["name"], c["unit_cost"]) for c in said["costs"]] == [("Sal", "0.005")]
    assert undo(d, rest).status_code == 200
    assert p.now() == (10000, "0.02", 5900 if counted else 0, "0.005", 250,
                       [("10000", "0"), ("0", "6000")])  # fmt: skip


def test_2232_c7_the_invoice_of_a_part_is_cancelled(d: Desk) -> None:
    p = Part(d)
    draft = upload(d, "10")
    saved(d, draft, same=(p.hand,))
    assert undo(d, draft).status_code == 200
    # what was typed does not come back with it, as when it replaced a whole delivery
    none = (0, "0.015", 6000, "0.01", 250, [("0", "10000"), ("6000", "0")])
    assert p.now() == none
    assert undo(d, p.hand).status_code == 409 and p.now() == none
    # and the invoice, uploaded again, is asked for the order as any other
    saved(d, upload(d, "10"), order=d.read(p.order))
    assert p.now() == (10000, "0.02", 6000, "0.01", 300, ALL)


@pytest.mark.parametrize("first", ["tomato", "salt"])
def test_2232_c7_an_invoice_for_each_part_and_both_cancelled(d: Desk, first: str) -> None:
    p = Part(d)
    one, two = upload(d, "10"), upload(d, "6")
    saved(d, one, same=(p.hand,))
    saved(d, two, p.salt, same=(p.rest(),))
    assert p.now() == (10000, "0.02", 6000, "0.02", 400, ALL)
    assert d.ok("GET", "/v1/purchases", params={"status": "confirmed"})["items"].__len__() == 2
    tomato_gone = (0, "0.015", 6000, "0.02", 350, [("0", "10000"), ("6000", "0")])
    salt_gone = (10000, "0.02", 0, "0.005", 250, [("10000", "0"), ("0", "6000")])
    assert undo(d, one if first == "tomato" else two).status_code == 200
    assert p.now() == (tomato_gone if first == "tomato" else salt_gone)
    assert undo(d, two if first == "tomato" else one).status_code == 200
    assert p.now() == (0, "0.015", 0, "0.005", 200, [("0", "10000"), ("0", "6000")])


def test_2232_c7_what_was_seen_before_the_other_invoice_is_not_taken_again(d: Desk) -> None:
    """Two people review an invoice each, of the same delivery, at the same time."""
    p = Part(d)
    tomato, both = upload(d, "10"), upload(d, "10", "6")
    saved(d, tomato, same=(p.hand,))
    before = d.rows()
    late = save(d, both, d.tomato, p.salt, same=(p.hand,))
    assert late.status_code == 409 and "otra factura" in late.text and d.rows() == before
    assert undo(d, tomato).status_code == 200
    late = save(d, both, d.tomato, p.salt, same=(p.hand,))  # no invoice has it, and it is gone
    assert late.status_code == 409 and "se canceló" in late.text
    saved(d, both, d.tomato, p.salt, same=(p.rest(),))  # read again
    assert p.now() == (10000, "0.02", 6000, "0.02", 400, ALL)


def test_2232_c7_a_part_each_at_once_and_against_a_cancel(d: Desk) -> None:
    p = Part(d)
    one, two = upload(d, "10"), upload(d, "6")
    got = d.at_once(
        lambda: save(d, one, same=(p.hand,)), lambda: save(d, two, p.salt, same=(p.hand,))
    )
    assert sorted(x.status_code for x in got) == [200, 409], [x.text for x in got]
    assert p.now()[0] == 10000 and p.now()[2] == 6000 and p.now()[5] == ALL
    left = two if d.ok("GET", f"/v1/purchases/{two['id']}")["status"] == "draft" else one
    goods, rest = p.salt if left is two else d.tomato, p.rest()
    got = d.at_once(lambda: save(d, left, goods, same=(rest,)), lambda: undo(d, rest))
    assert sorted(x.status_code for x in got) == [200, 409]
    if d.ok("GET", f"/v1/purchases/{left['id']}")["status"] == "confirmed":
        assert (p.now()[0], p.now()[2], p.now()[5]) == (10000, 6000, ALL)
    else:  # the rest was cancelled first, and only the other invoice stands
        assert sorted([p.now()[0], p.now()[2]]) in ([0, 6000], [0, 10000])


def test_2232_the_cents_of_a_part_add_up(d: Desk) -> None:
    """3 lines that do not divide evenly, 2 with IVA: no centavo is lost between the two."""
    goods = [d.tomato, d.ingredient("Sal"), d.ingredient("Chile")]
    order = d.order(*[(i, "7", "kg") for i in goods])
    url = f"{URL}/{order['id']}/receipts"
    lines = [
        {"line_id": x["id"], "qty": "6999", "unit": "g", "paid": paid, "includes_iva": iva}
        for x, paid, iva in zip(order["lines"], (9999, 3333, 101), (True, False, True), strict=True)
    ]
    hand = d.ok("POST", url, 201, json={"lines": lines})
    saved(d, upload(d, "7"), same=(hand,))
    items = d.ok("GET", "/v1/purchases")["items"]
    [rest] = [x for x in items if x["capture"] == "manual" and x["status"] == "confirmed"]
    kept, gone = (d.ok("GET", f"/v1/purchases/{x['id']}") for x in (rest, hand))
    assert (gone["total"], kept["total"]) == (9999, 3434)
    assert (gone["tax"], kept["tax"]) == (1379, 14)


def test_2232_c3_a_delivery_of_another_supplier_is_not_the_same_goods(d: Desk) -> None:
    order = d.order((d.tomato, "10", "kg"), supplier_id=d.supplier("Otro"))
    theirs, draft = d.came(order, (0, "10", "kg", 20000)), upload(d, "4")
    seller(d)
    for invoice in (draft, upload(d, "4")):  # its supplier is made with the save, or was known
        before = d.rows()
        assert error(save(d, invoice, same=(theirs,)))[:2] == (422, "validation_error")
        assert d.rows() == before
    assert d.left(order) == ("received", "10000", "0", "0") and d.on_hand() == 10000


@pytest.mark.parametrize("kilos", [("10",), ("10", "6")])
def test_2232_c3_a_delivery_cancelled_while_the_invoice_is_reviewed(
    d: Desk, kilos: tuple[str, ...]
) -> None:
    p = Part(d)
    draft, goods = upload(d, *kilos), (d.tomato, p.salt)[: len(kilos)]
    assert undo(d, p.hand).status_code == 200
    before = d.rows()
    late = save(d, draft, *goods, same=(p.hand,))
    assert error(late)[:2] == (409, "conflict") and "se canceló" in late.text
    assert d.rows() == before
    saved(d, draft, *goods, order=d.read(p.order))  # asked again: it is of the order
    assert d.on_hand() == 10000 and d.on_hand(p.salt) == (6000 if len(kilos) == 2 else 0)


@pytest.mark.parametrize("known", [True, False])
def test_2232_an_order_that_names_no_supplier_can_be_of_any_invoice(d: Desk, known: bool) -> None:
    if known:
        seller(d)
    order = d.order((d.tomato, "8", "kg"))
    draft = upload(d, "5")
    for _ in "12":  # the first answer was lost
        assert saved(d, draft, order=order)["purchase_order_id"] == order["id"]
        assert d.on_hand() == 5000 and d.left(order) == ("pending", "5000", "3000", "0")
    assert d.read(order)["supplier_id"] is None  # it stays as it was made
    typed = d.came(d.read(order), (0, "3", "kg", 100))
    saved(d, upload(d, "3"), same=(typed,))
    assert d.on_hand() == 8000 and d.left(order) == ("received", "8000", "0", "0")
    assert undo(d, draft).status_code == 200
    assert d.on_hand() == 3000 and d.left(order) == ("pending", "3000", "5000", "0")
    assert d.read(order)["supplier_id"] is None


@pytest.mark.parametrize("known", [True, False])
def test_2232_the_list_finds_what_was_typed_and_an_invoice_may_be(d: Desk, known: bool) -> None:
    """The review asks about it whatever its date, and reads nothing else of the history."""
    mine = seller(d) if known else d.supplier("Igual")
    other = d.supplier("Otro")
    typed = [
        d.came(d.order((d.tomato, "9", "kg"), supplier_id=x), (0, "5", "kg", 1))
        for x in (mine, other, None)
    ]
    far = d.order((d.tomato, "9", "kg"), location_id=str(d.w.loc2))
    d.came(far, (0, "5", "kg", 1))
    body = {"location_id": str(d.w.loc), "ingredient_id": d.tomato, "qty": "8", "unit": "kg"}
    d.ok("POST", "/v1/inventory/receipts", 201, json=body | {"paid": 1})  # of no order
    undo(d, d.came(d.order((d.tomato, "9", "kg"), supplier_id=mine), (0, "5", "kg", 1)))
    saved(d, upload(d, "3"), order=d.order((d.tomato, "3", "kg")))
    draft = upload(d, "5")

    def ids(who: Any = None) -> Any:
        answer = d.call("GET", "/v1/purchases", who, params={"deliveries_for": draft["id"]})
        return {x["id"]: x["supplier_id"] for x in answer.json()["items"]}

    assert ids() == {typed[2]["id"]: None} | ({typed[0]["id"]: mine} if known else {})
    assert ids(d.w.other) == {}


def two_of_three(d: Desk) -> tuple[str, str, Any, Any, Any]:
    """8 kg each of three goods ordered; 4 kg of the first two typed; an invoice of the first (4 kg)
    and the third (8 kg)."""
    salt, pepper = d.ingredient("Sal " + uuid4().hex), d.ingredient("Pimienta " + uuid4().hex)
    order = d.order(*[(i, "8", "kg") for i in (d.tomato, salt, pepper)])
    hand = d.came(order, (0, "4", "kg", 4000), (1, "4", "kg", 4000))
    return salt, pepper, d.read(order), hand, upload(d, "4", "8")


def test_2232_what_the_order_received_while_its_delivery_was_reviewed(d: Desk) -> None:
    _, pepper, seen, hand, draft = two_of_three(d)
    d.came(seen, (2, "8", "kg", 8000))
    before, had = d.rows(), d.on_hand()
    late = save(d, draft, d.tomato, pepper, order=seen, same=(hand,))
    assert error(late)[:2] == (409, "conflict") and "cambió" in late.text
    assert (d.rows(), d.on_hand(), d.on_hand(pepper)) == (before, had, 8000)
    assert d.ok("GET", f"/v1/purchases/{draft['id']}")["status"] == "draft"
    now = d.read(seen)
    for _ in "12":  # seen as it is, and again when the answer is lost
        saved(d, draft, d.tomato, pepper, order=now, same=(hand,))
        assert d.on_hand(pepper) == 16000 and d.on_hand() == had


def test_2232_the_order_of_a_delivery_is_received_or_cancelled_at_once(d: Desk) -> None:
    """The invoice completes the order, so whoever comes second is refused."""
    pepper, had = d.ingredient("Pimienta"), 0
    for n in range(12):
        order = d.order((d.tomato, "4", "kg"), (pepper, "8", "kg"))
        hand = d.came(order, (0, "4", "kg", 4000))
        seen, draft = d.read(order), upload(d, "4", "8")
        invoice = partial(save, d, draft, d.tomato, pepper, order=seen, same=(hand,))
        receipt = partial(d.send, seen, (1, "8", "kg", 4000))
        cancel = partial(d.call, "POST", f"{URL}/{seen['id']}/cancel")
        got = d.at_once(invoice, cancel if n % 2 else receipt)
        assert sorted(x.status_code // 100 for x in got) == [2, 4], [x.text for x in got]
        now = d.read(order)
        assert now["status"] == "received" or (n % 2 and now["status"] == "cancelled")
        came = int(now["lines"][1]["received_base"])
        assert came == (0 if now["status"] == "cancelled" else 8000)
        assert d.on_hand(pepper) - had == came and d.on_hand() == 4000 * (n + 1)
        had += came


def test_2232_the_order_of_a_delivery_is_cancelled_meanwhile(d: Desk) -> None:
    salt, pepper, seen, hand, draft = two_of_three(d)
    d.ok("POST", f"{URL}/{seen['id']}/cancel")
    before, had = d.rows(), d.on_hand()
    late = save(d, draft, d.tomato, pepper, order=seen, same=(hand,))
    assert error(late)[:2] == (409, "conflict") and "se canceló" in late.text
    assert (d.rows(), d.on_hand(), d.on_hand(pepper)) == (before, had, 0)
    # seen cancelled, it is not named: what came before that day is still invoiced
    for _ in "12":
        saved(d, draft, d.tomato, pepper, same=(hand,))
        assert (d.on_hand(), d.on_hand(salt), d.on_hand(pepper)) == (had, 4000, 8000)
    assert d.read(seen)["status"] == "cancelled"


def test_2232_the_same_save_again_though_its_order_changed(d: Desk) -> None:
    _, pepper, seen, hand, draft = two_of_three(d)
    sent = partial(save, d, draft, d.tomato, pepper, order=seen, same=(hand,))
    assert [x.status_code for x in d.at_once(*[sent] * 4)] == [200] * 4
    d.came(seen, (1, "1", "kg", 100))
    d.ok("POST", f"{URL}/{seen['id']}/cancel")
    before = d.rows()
    assert sent().status_code == 200 and d.rows() == before and d.on_hand(pepper) == 8000
