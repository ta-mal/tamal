"""TM-2223: suppliers on the real API (`/v1/suppliers`), against the database, in a tenant of the
tests' own. One test per criterion of the ticket (C1 to C8), then what surrounds them.
"""

# ruff: noqa: E501

import logging
import threading
import time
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
URL = "/v1/suppliers"
TAKEN_ES = "Ya hay un proveedor con ese nombre. Elígelo de la lista o usa otro nombre."
FULL: dict[str, Any] = {
    "name": "Carnes Pérez", "kind": "market", "rfc": "CPE150301AB1", "contact_name": "Rosa Luna",
    "phone": "55 1234 5678", "delivery_days": [1, 4], "notes": "Toca en la puerta de atrás",
}  # fmt: skip


class Book:
    def __init__(self, w: World) -> None:
        self.w = w

    def call(
        self, method: str, url: str, who: Any = None, key: str | None = None, **kw: Any
    ) -> Any:
        headers = self.w.as_(who or self.w.mine) | ({"Idempotency-Key": key} if key else {})
        return self.w.api.request(method, url, headers=headers, **kw)

    def ok(self, method: str, url: str, status: int = 200, **kw: Any) -> Any:
        answer = self.call(method, url, **kw)
        assert answer.status_code == status, answer.text
        return answer.json() if answer.content else None

    def make(self, name: str = "Carnes Pérez", **more: Any) -> Any:
        return self.ok("POST", URL, 201, json={"name": name, **more})

    def patch(self, row: Any, **changes: Any) -> Any:
        return self.call("PATCH", f"{URL}/{row['id']}", json={**changes, "version": row["version"]})

    def names(self, query: str = "") -> list[str]:
        return sorted(x["name"] for x in self.ok("GET", f"{URL}{query}")["items"])

    def stored(self, name: str, tenant: UUID | None = None, **more: Any) -> str:
        """A supplier as an invoice or an old import left it: no rule on its name."""
        return str(
            self.w.one(
                "insert into public.supplier (tenant_id, name, kind, rfc) values (%s, %s, 'cfdi', %s)"
                " returning id",
                tenant or self.w.mine.tenant, name, more.get("rfc"),
            )
        )  # fmt: skip

    def flour(self, **more: Any) -> Any:
        return self.call("POST", "/v1/ingredients", json={"name": "Harina", "base_unit": "g", **more})  # fmt: skip

    def draft(self, name: str = "CARNES SELECTAS DEL BAJIO") -> Any:
        day = self.w.one("select app.price_today(%s)", self.w.mine.tenant)
        line = concepto("LIMON AGRIO", "1", "30.01", "30.01")
        xml = cfdi(line, uuid=str(uuid4()), subtotal="30.01", total="30.01", fecha=f"{day}T09:15:00")  # fmt: skip
        xml = xml.replace(b"CARNES SELECTAS DEL BAJIO", name.encode())
        return self.ok(
            "POST", "/v1/purchases/import/cfdi", 201, data={"location_id": str(self.w.loc)},
            files={"file": ("factura.xml", xml, "text/xml")},
        )["purchase"]  # fmt: skip

    def confirm(self, doc: Any, ingredient: str) -> Any:
        lines = [{"line_id": doc["lines"][0]["id"], "ingredient_id": ingredient}]
        return self.ok("POST", f"/v1/purchases/{doc['id']}/confirm", json={"lines": lines})


@pytest.fixture
def b(w: World) -> Book:
    return Book(w)


def test_c1_a_supplier_is_listed_and_an_ingredient_takes_it(b: Book) -> None:
    made = b.make(**FULL)
    assert made == {**FULL, "id": made["id"], "is_active": True, "version": 1}
    assert b.ok("GET", f"{URL}/{made['id']}") == made
    assert b.ok("GET", URL)["items"] == [made]
    linked = b.flour(default_supplier_id=made["id"])
    assert (linked.status_code, linked.json()["default_supplier_id"]) == (201, made["id"])
    bare = b.make("Verduras Lupita")
    assert (bare["kind"], bare["rfc"], bare["delivery_days"]) == ("other", None, [])


def test_the_list_goes_in_pages(b: Book) -> None:
    ids = [b.make(f"Proveedor {n}")["id"] for n in range(3)]
    first = b.ok("GET", f"{URL}?limit=2")
    rest = b.ok("GET", f"{URL}?limit=2&cursor={first['next_cursor']}")
    assert [x["id"] for x in first["items"] + rest["items"]] == ids
    assert rest["next_cursor"] is None


def test_c2_the_same_key_answers_the_same_supplier(b: Book) -> None:
    body = {"name": "Carnes Pérez"}
    first, again = (b.call("POST", URL, key="k1", json=body) for _ in range(2))
    assert (first.status_code, again.status_code) == (201, 201)
    assert first.json() == again.json() and b.names() == ["Carnes Pérez"]
    other = b.call("POST", URL, key="k1", json={"name": "Otro"})
    assert error(other)[:2] == (409, "idempotency_conflict")


@pytest.mark.parametrize("name", ["CARNES  PEREZ", " carnes pérez ", "Carnes\u00a0Perez"])
def test_c3_a_taken_name_is_refused(b: Book, name: str) -> None:
    b.make()
    refused = b.call("POST", URL, json={"name": name})
    assert error(refused)[:2] == (409, "conflict")
    assert refused.json()["error"]["message_es"] == TAKEN_ES
    assert b.names() == ["Carnes Pérez"]
    # the same name at another restaurant is another supplier
    assert b.call("POST", URL, b.w.other, json={"name": name}).status_code == 201


def test_c3_of_two_at_once_one_is_made(b: Book, db_url: str) -> None:
    """Both wait at the tenant's lock, held here until they are in line."""
    got: list[Any] = []
    names = ("Carnes Pérez", "CARNES  PEREZ")
    threads = [
        threading.Thread(target=lambda n=n: got.append(b.call("POST", URL, json={"name": n})))
        for n in names
    ]
    waiting = (
        "select count(*) from pg_locks where locktype = 'advisory' and not granted"
        " and database = (select oid from pg_database where datname = current_database())"
    )
    with psycopg.connect(db_url) as gate:
        gate.execute("select app.inventory_lock(%s)", (b.w.mine.tenant,))
        for t in threads:
            t.start()
        until = time.monotonic() + 10
        while b.w.one(waiting) < 2 and time.monotonic() < until:
            time.sleep(0.02)
        assert b.w.one(waiting) == 2
    for t in threads:
        t.join()
    assert sorted(x.status_code for x in got) == [201, 409]
    assert len(b.names()) == 1


def test_c3_a_rename_or_a_return_from_the_archive_takes_no_ones_name(b: Book) -> None:
    old = b.make()
    b.ok("DELETE", f"{URL}/{old['id']}", 204)
    new = b.make("CARNES PEREZ")  # an archived one holds no name
    archived = b.ok("GET", f"{URL}/{old['id']}")
    back = b.patch(archived, is_active=True)
    assert error(back)[:2] == (409, "conflict")
    assert back.json()["error"]["message_es"] == TAKEN_ES
    fish = b.make("Pescados del Golfo")
    assert error(b.patch(fish, name="carnes pérez"))[:2] == (409, "conflict")
    assert b.ok("GET", f"{URL}/{fish['id']}") == fish
    respelled = b.patch(new, name="Carnes Pérez")  # its own name, spelled better
    assert (respelled.status_code, respelled.json()["name"]) == (200, "Carnes Pérez")
    both = b.patch(archived, is_active=True, name="Carnes Pérez Norte")
    assert (both.status_code, both.json()["is_active"]) == (200, True)


def test_names_already_repeated_stay_and_can_be_worked_on(b: Book) -> None:
    """Two companies with one name, as invoices leave them: nothing touches them."""
    one, two = (b.stored("Carnes Pérez", rfc=r) for r in ("CPE150301AB1", "OTR150301AB1"))
    row = b.ok("GET", f"{URL}/{one}")
    assert b.names() == ["Carnes Pérez", "Carnes Pérez"]
    called = b.patch(row, phone="55 1", name="Carnes Pérez", is_active=True)
    assert (called.status_code, called.json()["phone"]) == (200, "55 1")
    assert error(b.call("POST", URL, json={"name": "carnes perez"}))[:2] == (409, "conflict")
    b.ok("DELETE", f"{URL}/{two}", 204)
    assert b.names() == ["Carnes Pérez"]


def test_c4_who_may_not_write_reads(b: Book, caplog: pytest.LogCaptureFixture) -> None:
    made = b.make(**FULL)
    url = f"{URL}/{made['id']}"
    body = {**FULL, "name": "Otro"}
    with caplog.at_level(logging.INFO):
        for role, reads in (("support", 200), ("kitchen", 403), ("waiter", 403), ("cashier", 403)):
            who = b.w.member(role)
            assert b.call("GET", URL, who).status_code == reads
            assert b.call("GET", url, who).status_code == reads
            for method, at, sent in (("POST", URL, body), ("PATCH", url, body), ("DELETE", url, None)):  # fmt: skip
                assert error(b.call(method, at, who, json=sent))[:2] == (403, "forbidden")
    assert b.ok("GET", url) == made
    said = caplog.text + "".join(str(r.args) for r in caplog.records)
    assert "write_refused kind=supplier" in said
    assert not [x for x in ("CPE150301AB1", "Rosa Luna", "55 1234 5678") if x in said]


def test_c4_a_pin_session_reads_and_writes_none(pins: Pins) -> None:
    pin = auth(pins.staff_token(pins.session()))
    for method, url, body in (
        ("GET", URL, None), ("GET", f"{URL}/{uuid4()}", None), ("POST", URL, FULL),
        ("PATCH", f"{URL}/{uuid4()}", {"name": "X"}), ("DELETE", f"{URL}/{uuid4()}", None),
    ):  # fmt: skip
        assert pins.api.request(method, url, headers=pin, json=body).status_code == 403, url


def test_c5_another_restaurants_supplier_is_not_there(b: Book) -> None:
    theirs = b.ok("POST", URL, 201, who=b.w.other, json=FULL)
    flour = b.flour().json()
    url = f"{URL}/{theirs['id']}"
    for answer in (
        b.call("GET", url), b.call("PATCH", url, json={"name": "Mío"}), b.call("DELETE", url),
        b.flour(default_supplier_id=theirs["id"]),
        b.call("PATCH", f"/v1/ingredients/{flour['id']}", json={"default_supplier_id": theirs["id"]}),
    ):  # fmt: skip
        assert error(answer)[:2] == (404, "not_found")
        assert answer.json()["error"]["message"] == "supplier not found"
        assert "Carnes" not in answer.text and "CPE150301AB1" not in answer.text
    assert b.names("?include_inactive=true") == []
    assert b.ok("GET", url, who=b.w.other) == theirs


def test_c6_an_old_version_changes_nothing(b: Book) -> None:
    made = b.make()
    new = b.patch(made, phone="55 2").json()
    assert new["version"] == made["version"] + 1
    late = b.patch(made, phone="55 3")
    assert error(late)[:2] == (409, "version_conflict")
    assert b.ok("GET", f"{URL}/{made['id']}") == new


def test_c7_an_archived_supplier_is_not_offered_and_keeps_its_purchases(b: Book) -> None:
    lime = b.flour(name="Limón").json()["id"]
    bought = b.confirm(b.draft(), lime)
    seller = bought["supplier_id"]
    order = b.ok("POST", "/v1/purchase-orders", 201, json={
        "location_id": str(b.w.loc), "supplier_id": seller,
        "lines": [{"ingredient_id": lime, "qty": "1", "unit": "g"}],
    })  # fmt: skip
    flour = b.flour(default_supplier_id=seller).json()

    b.ok("DELETE", f"{URL}/{seller}", 204)
    b.ok("DELETE", f"{URL}/{seller}", 204)  # again: nothing to do
    assert b.names() == [] and b.names("?include_inactive=true") == ["CARNES SELECTAS DEL BAJIO"]
    kept = b.ok("GET", f"/v1/purchases/{bought['id']}")
    assert (kept["supplier_id"], kept["supplier_name"]) == (seller, "CARNES SELECTAS DEL BAJIO")
    assert b.ok("GET", f"/v1/purchase-orders/{order['id']}")["supplier_id"] == seller
    assert b.ok("GET", f"/v1/ingredients/{flour['id']}")["default_supplier_id"] == seller
    refused = b.flour(name="Sal", default_supplier_id=seller)
    assert error(refused) == (422, "validation_error", ["default_supplier_id"])
    # its next invoice is still its own, and it stays archived
    again = b.confirm(b.draft(), lime)
    assert again["supplier_id"] == seller and b.names() == []
    # what an invoice made is audited by the invoice; each change after it, once
    assert b.w.audits(UUID(seller)) == ["supplier.created", "supplier.archived"]


def test_c8_an_invoice_finds_who_was_made_here_and_two_companies_stay_two(b: Book) -> None:
    lime = b.flour(name="Limón").json()["id"]
    made = b.make("Carnes Selectas del Bajío")
    draft = b.draft()
    assert draft["supplier_id"] == made["id"]
    b.confirm(draft, lime)
    now = b.ok("GET", f"{URL}/{made['id']}")
    assert (now["name"], now["rfc"]) == ("Carnes Selectas del Bajío", "CSB150301AB1")
    # one with that name and another RFC: the invoice still makes its own, as before
    b.make("Mariscos Toño", rfc="OTR150301AB1")
    b.w.admin.execute("update public.supplier set rfc = null where id = %s", (UUID(made["id"]),))
    b.patch(b.ok("GET", f"{URL}/{made['id']}"), name="Otra Razón")
    second = b.confirm(b.draft("MARISCOS TOÑO"), lime)
    assert b.names() == ["MARISCOS TOÑO", "Mariscos Toño", "Otra Razón"]
    assert b.ok("GET", f"{URL}/{second['supplier_id']}")["rfc"] == "CSB150301AB1"


def test_what_changed_is_audited_without_the_private_data(b: Book) -> None:
    made = b.make(**FULL)
    new = b.patch(made, phone="55 9999 0000", rfc=None, delivery_days=[5, 2, 2]).json()
    assert (new["rfc"], new["delivery_days"]) == (None, [2, 5])
    assert b.patch(new, phone="55 9999 0000").json() == new  # the same again: no write
    rows = b.w.admin.execute(
        "select action, before, after, actor_user_id is not null, request_id is not null"
        " from public.audit_log where entity_id = %s order by ts, id",
        (UUID(made["id"]),),
    ).fetchall()
    assert rows == [
        ("supplier.created", None, {
            "name": "Carnes Pérez", "kind": "market", "rfc": True, "contact_name": True,
            "phone": True, "delivery_days": [1, 4], "notes": True, "is_active": True,
        }, True, True),
        ("supplier.updated", {"phone": True, "rfc": True, "delivery_days": [1, 4]},
         {"phone": True, "rfc": None, "delivery_days": [2, 5]}, True, True),
    ]  # fmt: skip


def test_what_the_contract_allows_is_stored_and_the_rest_is_422(b: Book) -> None:
    daily = b.make("Tortillería", delivery_days=[1, 2, 3, 4, 5, 6, 7])
    assert daily["delivery_days"] == [1, 2, 3, 4, 5, 6, 7]
    for body, field in (
        ({"name": "   "}, "name"), ({"name": "X", "phone": ""}, "phone"),
        ({"name": "X", "rfc": "CPE150301AB12"}, None), ({"name": "X", "rfc": "CPE150301AB123"}, "rfc"),
        ({"name": "X", "contact_name": "a" * 121}, "contact_name"),
    ):  # fmt: skip
        answer = b.call("POST", URL, json=body)
        if field is None:
            assert answer.status_code == 201
        else:
            assert error(answer) == (422, "validation_error", [field])
    assert error(b.patch(daily, name=None)) == (422, "validation_error", ["name"])
    assert error(b.patch(daily, delivery_days=None)) == (422, "validation_error", ["delivery_days"])
