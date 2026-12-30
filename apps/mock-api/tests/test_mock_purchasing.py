"""TM-202: the mock reads an invoice, remembers what it was told and takes it all back."""

from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)
FILES = Path(__file__).parent / "cfdi"
ID = {i.name: str(i.id) for i in demo.INGREDIENTS}
CATEGORY = {c.name: str(c.id) for c in demo.EXPENSE_CATEGORIES}


class Shop:
    """A restaurant of its own."""

    def __init__(self) -> None:
        self.headers = {"X-Mock-Scope": uuid4().hex, "Authorization": "Bearer mock-owner"}

    def call(self, method: str, path: str, status: int = 200, **kw: Any) -> Any:
        answer = client.request(method, f"/v1{path}", headers=self.headers, **kw)
        assert answer.status_code == status, answer.text
        return answer.json()

    def upload(self, name: str | bytes, status: int = 201) -> Any:
        data = name if isinstance(name, bytes) else (FILES / f"factura_a_{name}.xml").read_bytes()
        form = {"data": {"location_id": LOC}, "files": {"file": ("f.xml", data, "text/xml")}}
        return self.call("POST", "/purchases/import/cfdi", status, **form)

    def confirm(
        self,
        purchase: Any,
        says: list[dict[str, Any]],
        status: int = 200,
        same: tuple[str, ...] = (),
    ) -> Any:
        lines = [{"line_id": x["id"], **d} for x, d in zip(purchase["lines"], says, strict=True)]
        body = {"lines": lines, "payment_method": "cash", "same_goods": same}
        return self.call("POST", f"/purchases/{purchase['id']}/confirm", status, json=body)

    def expenses(self) -> list[Any]:
        rows: list[Any] = self.call("GET", "/finance/expenses")["items"]
        return rows

    def stock(self, name: str) -> float:
        rows = self.call("GET", f"/inventory/stock?location_id={LOC}&limit=200")["items"]
        return next((float(r["on_hand"]) for r in rows if r["ingredient_id"] == ID[name]), 0.0)

    def cost(self, name: str) -> str:
        cost: str = self.call("GET", f"/ingredients/{ID[name]}")["current_cost"]
        return cost


SAYS: list[dict[str, Any]] = [
    {"ingredient_id": ID["Cebolla blanca"]},
    {"ingredient_id": ID["Jitomate"], "qty_per_unit": "10000"},
    {"ingredient_id": ID["Aguacate Hass"], "qty_per_unit": "9000"},
    {"expense_category_id": CATEGORY["Insumos varios"]},
]


@pytest.fixture
def shop() -> Shop:
    return Shop()


def test_a_draft_says_what_it_knows_and_moves_nothing(shop: Shop) -> None:
    before = shop.stock("Cebolla blanca")
    read = shop.upload("1042")
    p = read["purchase"]
    assert (p["folio"], p["subtotal"], p["tax"], p["total"]) == ("A-1042", 173600, 1200, 174800)
    assert [x["match"] for x in p["lines"]] == ["matched", "suggested", "unmatched", "unmatched"]
    assert [x["ingredient_name"] for x in p["lines"]][:2] == ["Cebolla blanca", "Jitomate"]
    assert [x["qty_per_unit"] for x in p["lines"]][:2] == ["1000", "10000"]
    assert p["lines"][3]["expense_category_name"] == "Insumos varios"
    assert shop.stock("Cebolla blanca") == before
    assert shop.upload("1042")["purchase"]["id"] == p["id"]  # still the same draft
    assert read["already_saved"] is False


def test_saving_brings_in_the_goods_makes_the_expense_and_cancel_undoes_it(shop: Shop) -> None:
    stock, expenses = shop.stock("Aguacate Hass"), shop.expenses()
    draft = shop.upload("1042")["purchase"]
    made = shop.confirm(draft, SAYS)
    assert shop.confirm(draft, SAYS) == made  # twice does nothing
    assert shop.stock("Aguacate Hass") == stock + 9000
    assert (shop.cost("Jitomate"), shop.cost("Aguacate Hass")) == ("0.031", "0.089")
    [spent] = [e for e in shop.expenses() if e not in expenses]
    assert (spent["amount"], spent["payment_method"]) == (7500, "cash")  # without IVA

    cancel = shop.call("GET", f"/purchases/{made['id']}")["cancel"]
    assert [(c["name"], c["unit_cost"]) for c in cancel["costs"]] == [("Jitomate", "0.028")]
    assert cancel["below_zero"] == []
    shop.call("POST", f"/purchases/{made['id']}/reverse")
    shop.call("POST", f"/purchases/{made['id']}/reverse", 409)
    assert shop.stock("Aguacate Hass") == stock
    assert shop.cost("Jitomate") == "0.028"
    assert shop.expenses() == expenses
    listed = {x["id"]: x["status"] for x in shop.call("GET", "/purchases")["items"]}
    assert listed[made["id"]] == "reversed"
    again = shop.upload("1042")
    assert again["already_saved"] is False and again["purchase"]["id"] != made["id"]


def test_the_second_invoice_remembers_and_the_first_is_not_saved_twice(shop: Shop) -> None:
    made = shop.confirm(shop.upload("1042")["purchase"], SAYS)
    twin = shop.upload("1042")
    assert (twin["already_saved"], twin["purchase"]["id"]) == (True, made["id"])
    second = shop.upload("1057")
    lines = second["purchase"]["lines"]
    assert {x["match"] for x in lines} == {"matched"}
    assert [x["qty_per_unit"] for x in lines] == ["10000", "9000", None]
    assert lines[2]["expense_category_id"] == CATEGORY["Insumos varios"]
    assert second["last_payment_method"] == "cash"


def test_cancelling_an_older_purchase_leaves_the_newer_price(shop: Shop) -> None:
    first = shop.confirm(shop.upload("1042")["purchase"], SAYS)
    typed = {
        "location_id": LOC, "ingredient_id": ID["Jitomate"], "qty": "1", "unit": "kg",
        "paid": 4000, "includes_iva": False,
    }  # fmt: skip
    second = shop.call("POST", "/inventory/receipts", 201, json=typed)
    assert shop.call("GET", f"/purchases/{first['id']}")["cancel"]["costs"] == []
    shop.call("POST", f"/purchases/{first['id']}/reverse")
    assert shop.cost("Jitomate") == "0.04"
    shop.call("POST", f"/purchases/{second['id']}/reverse")
    assert shop.cost("Jitomate") == "0.028"


def test_cancelling_goods_already_used_warns(shop: Shop) -> None:
    made = shop.confirm(shop.upload("1042")["purchase"], SAYS)
    waste = {
        "location_id": LOC, "subject_kind": "ingredient", "subject_id": ID["Jitomate"],
        "qty": "15", "unit": "kg", "reason_code": "expired",
    }  # fmt: skip
    shop.call("POST", "/inventory/waste", 201, json=waste)
    assert shop.call("GET", f"/purchases/{made['id']}")["cancel"]["below_zero"] == ["Jitomate"]


def test_what_was_counted_after_the_purchase_stays(shop: Shop) -> None:
    made = shop.confirm(shop.upload("1042")["purchase"], SAYS)
    line = {"ingredient_id": ID["Jitomate"], "entries": [{"qty": "4", "unit": "kg"}]}
    shop.call("POST", "/inventory/quick-counts", 201, json={"location_id": LOC, "lines": [line]})
    cancel = shop.call("GET", f"/purchases/{made['id']}")["cancel"]
    assert (cancel["below_zero"], cancel["stock_stays"]) == ([], ["Jitomate"])
    shop.call("POST", f"/purchases/{made['id']}/reverse")
    assert shop.stock("Jitomate") == 4000


def test_a_draft_is_saved_only_at_the_branch_it_was_reviewed_for(shop: Shop) -> None:
    draft = shop.upload("1042")["purchase"]
    lines = [{"line_id": x["id"], **d} for x, d in zip(draft["lines"], SAYS, strict=True)]
    body = {"lines": lines, "payment_method": "cash", "location_id": str(uuid4())}
    path = f"/purchases/{draft['id']}/confirm"
    assert "otra sucursal" in shop.call("POST", path, 409, json=body)["error"]["message_es"]
    shop.call("POST", path, json={**body, "location_id": draft["location_id"]})


def test_cancel_says_the_expense_as_it_is_now(shop: Shop) -> None:
    made = shop.confirm(shop.upload("1042")["purchase"], SAYS)
    mine = next(e for e in shop.expenses() if e["description"] == "CLORO LIQ 5L")
    change = {"version": mine["version"], "amount": 9000}
    shop.call("PATCH", f"/finance/expenses/{mine['id']}", json=change)
    said = shop.call("GET", f"/purchases/{made['id']}")["cancel"]["expenses"]
    assert said == [{"category_name": "Insumos varios", "amount": 9000}]
    shop.headers["Authorization"] = "Bearer mock-manager"
    assert shop.call("GET", f"/purchases/{made['id']}")["cancel"]["expenses"] is None


def test_cancelling_forgets_what_the_purchase_taught(shop: Shop) -> None:
    made = shop.confirm(shop.upload("1042")["purchase"], SAYS)
    shop.call("POST", f"/purchases/{made['id']}/reverse")
    lines = shop.upload("1057")["purchase"]["lines"]
    assert [x["match"] for x in lines] == ["suggested", "unmatched", "unmatched"]


def test_cancelling_keeps_what_an_earlier_purchase_taught(shop: Shop) -> None:
    shop.confirm(shop.upload("1042")["purchase"], SAYS)
    made = shop.confirm(shop.upload("1057")["purchase"], [SAYS[1], {}, SAYS[3]])
    shop.call("POST", f"/purchases/{made['id']}/reverse")
    assert {x["match"] for x in shop.upload("1057")["purchase"]["lines"]} == {"matched"}


def test_one_text_answered_two_ways_is_not_learned(shop: Shop) -> None:
    twice = (FILES / "factura_a_1042.xml").read_bytes().replace(b"HASS 1A CJ", b"JITOM SALAD 10K")
    shop.confirm(shop.upload(twice)["purchase"], SAYS)
    assert shop.upload("1057")["purchase"]["lines"][0]["match"] == "suggested"


def test_leaving_a_line_out_clears_what_was_learned(shop: Shop) -> None:
    shop.confirm(shop.upload("1042")["purchase"], SAYS)
    second = shop.upload("1057")["purchase"]
    shop.confirm(second, [{}, SAYS[2], SAYS[3]])
    other = (FILES / "factura_a_1057.xml").read_bytes()
    other = other.replace(
        second["cfdi_uuid"].upper().encode(), b"7C0E2B52-1B1A-4E57-9D0C-2F6A5B8E1099"
    )
    again = shop.upload(other)
    assert again["already_saved"] is False
    assert [x["match"] for x in again["purchase"]["lines"]] == ["suggested", "matched", "matched"]


def test_what_was_left_out_is_asked_again(shop: Shop) -> None:
    shop.confirm(shop.upload("1042")["purchase"], [*SAYS[:3], {}])
    assert [x["match"] for x in shop.upload("1057")["purchase"]["lines"]][-1] == "unmatched"
    assert shop.expenses() == Shop().expenses()


def test_who_cannot_save_an_expense_is_not_offered_one(shop: Shop) -> None:
    draft = shop.upload("1042")["purchase"]
    owner, manager = shop.headers, {**shop.headers, "Authorization": "Bearer mock-manager"}
    shop.headers = manager
    line = shop.upload("1042")["purchase"]["lines"][3]
    assert (line["match"], line["expense_category_id"]) == ("unmatched", None)
    shop.confirm(draft, SAYS, 403)
    shop.headers = owner
    shop.confirm(draft, SAYS)
    shop.headers = manager
    shop.call("POST", f"/purchases/{draft['id']}/reverse", 403)
    assert shop.upload("1057")["purchase"]["lines"][2]["match"] == "unmatched"


def test_a_confirm_that_misses_something_saves_nothing(shop: Shop) -> None:
    draft = shop.upload("1042")["purchase"]
    path, before = f"/purchases/{draft['id']}/confirm", shop.stock("Cebolla blanca")
    shop.call("POST", path, 409)
    shop.confirm(draft, [*SAYS[:2], {"ingredient_id": ID["Aguacate Hass"]}, SAYS[3]], 422)
    lines = [{"line_id": x["id"], **d} for x, d in zip(draft["lines"], SAYS, strict=True)]
    shop.call("POST", path, 422, json={"lines": lines})  # an expense, and not how it was paid
    shop.call("POST", path, 422, json={"lines": lines[:3], "payment_method": "cash"})
    assert shop.stock("Cebolla blanca") == before


@pytest.mark.parametrize(
    "data",
    [
        b"%PDF-1.7",
        b"<html/>",
        b"",
        b'<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>',
        b'<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" TipoDeComprobante="I"/>',
    ],
)
def test_another_file_is_refused(shop: Shop, data: bytes) -> None:
    says = shop.upload(data, 422)["error"]["message_es"]
    assert says == "Ese archivo no es una factura XML. Pídele el XML a tu proveedor."


def test_the_list_names_a_purchase_with_no_supplier(shop: Shop) -> None:
    rows = shop.call("GET", "/purchases")["items"]
    assert rows[0]["ingredient_names"] and {x["status"] for x in rows} == {"confirmed", "draft"}
    demo_one = next(x for x in rows if x["status"] == "confirmed")
    cancel = shop.call("GET", f"/purchases/{demo_one['id']}")["cancel"]
    assert [c["name"] for c in cancel["costs"]] == ["Suadero"]


def test_the_same_goods_are_cancelled_with_the_save_or_nothing_is(shop: Shop) -> None:
    typed = {
        "location_id": LOC, "ingredient_id": ID["Jitomate"], "qty": "20", "unit": "kg",
        "paid": 62000, "includes_iva": False,
    }  # fmt: skip
    had = shop.stock("Jitomate")
    hand = shop.call("POST", "/inventory/receipts", 201, json=typed)["id"]
    draft = shop.upload("1042")["purchase"]
    wrong = shop.call("GET", "/purchases")["items"][-1]["id"]
    for other in (wrong, str(uuid4())):
        shop.confirm(draft, SAYS, 422, (other,))
    shop.confirm(draft, SAYS, same=(hand, hand))
    assert shop.stock("Jitomate") == had + 20000
    assert shop.call("GET", f"/purchases/{hand}")["status"] == "reversed"
    shop.confirm(draft, SAYS, same=(hand,))  # the first answer was lost
    again = shop.call("POST", "/inventory/receipts", 201, json=typed)["id"]
    shop.confirm(draft, SAYS, 409, (again,))


def test_the_list_is_of_one_location(shop: Shop) -> None:
    assert shop.call("GET", f"/purchases?location_id={LOC}")["items"]
    assert shop.call("GET", f"/purchases?location_id={uuid4()}")["items"] == []


def test_a_supplier_as_the_real_api_answers(shop: Shop) -> None:
    """TM-2223: no two active suppliers with one name, and only who may write writes."""
    meat, market = demo.SUPPLIERS[:2]
    said = f" {meat.name.upper()} ".replace(" ", "  ")
    refused = shop.call("POST", "/suppliers", 409, json={"name": said})["error"]
    assert refused["code"] == "conflict" and refused["message_es"].startswith("Ya hay un proveedor")
    shop.call("PATCH", f"/suppliers/{market.id}", 409, json={"name": said})
    shop.call("PATCH", f"/suppliers/{meat.id}", json={"name": said, "phone": "55 1"})
    assert shop.call("POST", "/suppliers", 201, json={"name": "Otro"})["kind"] == "other"
    shop.headers["Authorization"] = "Bearer mock-kitchen"
    shop.call("POST", "/suppliers", 403, json={"name": "Otro más"})
    shop.call("PATCH", f"/suppliers/{meat.id}", 403, json={"phone": "55 2"})
    shop.call("DELETE", f"/suppliers/{meat.id}", 403)


def test_an_invoice_finds_a_supplier_made_in_this_session(shop: Shop) -> None:
    made = shop.call("POST", "/suppliers", 201, json={"name": "verduras  la huerta"})
    read = shop.upload("1042")["purchase"]
    assert (read["supplier_id"], read["supplier_name"]) == (made["id"], "verduras  la huerta")


def test_what_to_order_never_names_an_archived_supplier(shop: Shop) -> None:
    def seller() -> str | None:
        groups = shop.call("GET", f"/purchasing/reorder-suggestions?location_id={LOC}")["groups"]
        ids = {x["ingredient_id"]: g["supplier_id"] for g in groups for x in g["lines"]}
        found: str | None = ids[ID["Aguacate Hass"]]
        return found

    made = shop.call("POST", "/suppliers", 201, json={"name": "La Central"})
    own = {"default_supplier_id": made["id"]}
    shop.call("PATCH", f"/ingredients/{ID['Aguacate Hass']}", json=own)
    assert seller() == made["id"]
    client.delete(f"/v1/suppliers/{made['id']}", headers=shop.headers)
    assert seller() is None
    shop.call("PATCH", f"/ingredients/{ID['Aguacate Hass']}", 422, json=own)


def test_goods_in_sent_twice_enter_once(shop: Shop) -> None:
    body = {
        "location_id": str(LOC),
        "ingredient_id": str(ID["Aguacate Hass"]),
        "qty": "1",
        "unit": "kg",
        "paid": 8900,
    }
    shop.headers["Idempotency-Key"] = str(uuid4())
    first = shop.call("POST", "/inventory/receipts", 201, json=body)
    assert shop.call("POST", "/inventory/receipts", 201, json=body)["id"] == first["id"]
