"""TM-202: a supplier's CFDI becomes a purchase on the real API, against the database, in a tenant of
the tests' own.

The invoice has 2 boxes of 10 kg of tomato for $400, a kilo of lime for $30.01 and chlorine for $58:
$488.01 without IVA. Tomato costs 0.02 pesos per gram after it, whatever it cost before, and what it cost
before once the purchase is cancelled.
"""

# ruff: noqa: E501

import datetime as dt
import threading
from typing import Any
from uuid import UUID, uuid4

import pytest
from _cfdi_builder import cfdi, concepto
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w`, `pins`)
from menu_rig import error
from pin_session_rig import Pins
from route_rig import auth

pytestmark = pytest.mark.db
URL, IMPORT = "/v1/purchases", "/v1/purchases/import/cfdi"
BOX = concepto("JITOMATE SALADETTE 10K", "2", "200.00", "400.00", unidad="XBX")
LIME = concepto("LIMON AGRIO", "1", "30.01", "30.01")
CHLORINE = concepto("CLORO 5L", "1", "58.00", "58.00", unidad="H87")
NOT_AN_INVOICE = "Ese archivo no es una factura XML. Pídele el XML a tu proveedor."


class Shop:
    def __init__(self, w: World) -> None:
        self.w = w
        self.tomato = self.ingredient("Jitomate", unit_cost="0.015")
        self.lime = self.ingredient("Limón")
        # the invoice rules' own today: the business day (its cutoff), not the calendar day (#1495)
        self.day = w.one("select app.price_today(%s)", w.mine.tenant)

    def call(self, method: str, url: str, who: Any = None, **kw: Any) -> Any:
        return self.w.api.request(method, url, headers=self.w.as_(who or self.w.mine), **kw)

    def ok(self, method: str, url: str, status: int = 200, **kw: Any) -> Any:
        answer = self.call(method, url, **kw)
        assert answer.status_code == status, answer.text
        return answer.json() if answer.content else None

    def ingredient(self, name: str, unit: str = "g", **extra: Any) -> str:
        body = {"name": name, "base_unit": unit, **extra}
        return str(self.ok("POST", "/v1/ingredients", 201, json=body)["id"])

    def xml(self, *lines: str, uuid: str | None = None, ago: int = 0, subtotal: str = "488.01",
            total: str = "497.29", rfc: str = "CSB150301AB1", name: str = "", **kw: Any) -> bytes:  # fmt: skip
        made = cfdi(*(lines or (BOX, LIME, CHLORINE)), uuid=uuid or str(uuid4()), subtotal=subtotal,
                    total=total, fecha=f"{self.day - dt.timedelta(ago)}T09:15:00", **kw)  # fmt: skip
        made = made.replace(b' Version="4.0"', b' Version="4.0" Serie="A" Folio="1042"', 1)
        made = made.replace(b"CSB150301AB1", rfc.encode())
        return made.replace(b"CARNES SELECTAS DEL BAJIO", name.encode()) if name else made

    def upload(self, data: bytes, who: Any = None, loc: UUID | None = None) -> Any:
        return self.call("POST", IMPORT, who, data={"location_id": str(loc or self.w.loc)},
                         files={"file": ("factura.xml", data, "text/xml")})  # fmt: skip

    def draft(self, *lines: str, **kw: Any) -> Any:
        answer = self.upload(self.xml(*lines, **kw))
        assert answer.status_code == 201, answer.text
        return answer.json()["purchase"]

    def one_line(self, line: str, price: str, **kw: Any) -> Any:
        return self.draft(line, subtotal=price, total=price, **kw)

    def confirm(self, doc: Any, *what: dict[str, Any], who: Any = None, pay: str | None = "transfer", loc: str | None = None,
                same: tuple[str, ...] = ()) -> Any:  # fmt: skip
        lines = [{"line_id": x["id"], **y} for x, y in zip(doc["lines"], what, strict=True)]
        return self.call("POST", f"{URL}/{doc['id']}/confirm", who,
                         json={"lines": lines, "payment_method": pay, "location_id": loc, "same_goods": same})  # fmt: skip

    def usual(self, doc: Any, **kw: Any) -> Any:
        """Two boxes of 10 kg, a kilo of lime, and the chlorine as an expense."""
        return self.confirm(doc, {"ingredient_id": self.tomato, "qty_per_unit": "10000"},
                            {"ingredient_id": self.lime}, {"expense_category_id": self.cleaning}, **kw)  # fmt: skip

    @property
    def cleaning(self) -> str:
        return str(self.w.cat("Limpieza"))

    def cost(self, ing: str | None = None) -> str | None:
        got: str | None = self.ok("GET", f"/v1/ingredients/{ing or self.tomato}")["current_cost"]
        return got

    def on_hand(self, ing: str | None = None) -> int:
        got = self.w.one(
            "select on_hand from public.stock_level where ingredient_id = %s and location_id = %s",
            UUID(ing or self.tomato), self.w.loc,
        )  # fmt: skip
        return int(got or 0)

    def expenses(self) -> list[Any]:
        got: list[Any] = self.ok("GET", "/v1/finance/expenses")["items"]
        return got

    def statement(self) -> tuple[int, list[str]]:
        day = str(self.day)
        got = self.ok("GET", "/v1/finance/income-statement", params={"start": day, "end": day})
        said = [m for m in got["total"]["quality"]["missing_es"] if "compras" in m]
        return got["total"]["lines"]["net_profit"], said

    def rows(self) -> tuple[Any, ...]:
        """How much of everything a purchase writes there is, to see that nothing was."""
        t = self.w.mine.tenant
        return tuple(
            self.w.one(f"select count(*) from public.{x} where tenant_id = %s", t)
            for x in ("stock_movement", "ingredient_price", "expense", "supplier", "ingredient_alias")
        )  # fmt: skip


@pytest.fixture
def s(w: World) -> Shop:
    return Shop(w)


# The draft ----------------------------------------------------------------------------------------


def test_an_xml_becomes_a_draft_that_moves_nothing(s: Shop) -> None:
    before = s.rows()
    got = s.upload(s.xml()).json()
    doc = got["purchase"]
    assert (got["already_saved"], got["last_payment_method"]) == (False, None)
    assert (doc["status"], doc["capture"], doc["folio"]) == ("draft", "cfdi", "A-1042")
    assert (doc["supplier_id"], doc["supplier_name"]) == (None, "CARNES SELECTAS DEL BAJIO")
    assert (doc["subtotal"], doc["tax"], doc["total"]) == (48801, 928, 49729)
    assert doc["document_date"] == str(s.day)
    box, lime, chlorine = doc["lines"]
    assert (box["match"], box["ingredient_id"], box["unit"]) == ("suggested", s.tomato, "caja")
    assert (box["qty"], box["qty_per_unit"], box["qty_base"]) == ("2", "10000", "20000")
    assert (box["last_unit_cost"], box["line_total"], box["base_unit"]) == ("0.015", 40000, "g")
    assert (lime["ingredient_name"], lime["unit"], lime["qty_per_unit"]) == ("Limón", "kg", "1000")
    assert (chlorine["match"], chlorine["ingredient_id"]) == ("unmatched", None)
    assert chlorine["expense_category_name"] == "Limpieza"
    assert s.rows() == before and "CSB150301AB1" not in str(got) and "TEG190415MX2" not in str(got)


def test_the_same_invoice_is_the_same_draft_read_with_what_is_known_now(s: Shop) -> None:
    xml = s.xml(concepto("PEPINO", "1", "10.00", "10.00"), subtotal="10.00", total="10.00")
    first = s.upload(xml).json()["purchase"]
    assert first["lines"][0]["match"] == "unmatched"
    pepino = s.ingredient("Pepino")
    again = s.upload(xml, loc=s.w.loc2).json()
    assert (again["already_saved"], again["purchase"]["id"]) == (False, first["id"])
    (line,) = again["purchase"]["lines"]
    assert (line["id"], line["ingredient_id"]) == (first["lines"][0]["id"], pepino)
    assert again["purchase"]["location_id"] == str(s.w.loc2)
    assert len(s.ok("GET", URL)["items"]) == 1


def test_a_review_left_open_does_not_save_at_the_branch_the_draft_moved_to(s: Shop) -> None:
    xml = s.xml()
    here = s.upload(xml).json()["purchase"]
    moved = s.upload(xml, loc=s.w.loc2).json()["purchase"]
    before = s.rows()
    stale = s.usual(here, loc=here["location_id"])
    assert error(stale)[:2] == (409, "conflict") and "otra sucursal" in stale.text
    assert s.rows() == before
    assert s.ok("GET", f"{URL}/{here['id']}")["status"] == "draft"
    saved = s.usual(moved, loc=moved["location_id"])
    assert (saved.status_code, saved.json()["location_id"]) == (200, str(s.w.loc2))


def test_a_draft_moved_out_of_reach_says_where_it_may_be(s: Shop) -> None:
    here = s.w.member("manager", locations=[s.w.loc])
    xml = s.xml()
    doc = s.upload(xml, here).json()["purchase"]
    s.upload(xml, loc=s.w.loc2)
    before = s.rows()
    gone = s.usual(doc, who=here, loc=doc["location_id"])
    assert error(gone)[:2] == (404, "not_found") and "otra sucursal" in gone.text
    assert s.rows() == before


def test_an_ingredient_that_is_gone_is_not_a_moved_draft(s: Shop) -> None:
    doc = s.one_line(BOX, "400.00")
    gone = s.confirm(
        doc, {"ingredient_id": str(uuid4()), "qty_per_unit": "1"}, loc=doc["location_id"]
    )
    assert gone.status_code == 404 and "sucursal" not in gone.text


def typed(s: Shop, ing: str | None = None, loc: Any = None) -> str:
    body = {"location_id": str(loc or s.w.loc), "ingredient_id": ing or s.tomato, "qty": "20",
            "unit": "kg", "paid": 60000, "includes_iva": False}  # fmt: skip
    return str(s.ok("POST", "/v1/inventory/receipts", 201, json=body)["id"])


def test_the_same_goods_typed_by_hand_are_cancelled_with_the_save(s: Shop) -> None:
    s.w.admin.execute(
        "update public.ingredient_price set effective_from = effective_from - 9"
        " where tenant_id = %s", (s.w.mine.tenant,),
    )  # fmt: skip
    hand, other = typed(s), typed(s, s.lime)
    doc = s.draft()
    assert s.usual(doc, same=(hand,)).status_code == 200
    assert s.ok("GET", f"{URL}/{hand}")["status"] == "reversed"
    assert s.ok("GET", f"{URL}/{other}")["status"] == "confirmed"
    assert (s.on_hand(), s.cost()) == (20000, "0.02")  # the invoice's
    before = s.rows()
    assert s.usual(doc, same=(hand,)).status_code == 200  # the first answer was lost
    assert s.rows() == before


def test_an_invoice_saved_by_someone_else_does_not_cancel_what_was_typed(s: Shop) -> None:
    hand = typed(s)
    doc = s.one_line(BOX, "400.00")
    assert s.confirm(doc, {}, pay=None).status_code == 200  # left out by the other person
    before = s.rows()
    late = s.confirm(doc, {"ingredient_id": s.tomato, "qty_per_unit": "10000"}, same=(hand,))
    assert error(late)[:2] == (409, "conflict") and "ya se había guardado" in late.text
    assert (s.rows(), s.on_hand()) == (before, 20000)


def test_only_what_the_invoice_brings_can_be_cancelled_with_it(s: Shop) -> None:
    doc = s.one_line(LIME, "30.01")
    invoice = s.draft()
    assert s.usual(invoice).status_code == 200
    for wrong in (typed(s), typed(s, s.lime, s.w.loc2), invoice["id"], str(uuid4())):
        before = s.rows()
        assert s.confirm(doc, {"ingredient_id": s.lime}, same=(wrong,)).status_code == 422
        assert s.rows() == before
    assert s.ok("GET", f"{URL}/{doc['id']}")["status"] == "draft"


@pytest.mark.parametrize(
    ("data", "says"),
    [
        (b"", NOT_AN_INVOICE), (b"%PDF-1.7 hola", NOT_AN_INVOICE), (b"<html></html>", NOT_AN_INVOICE),
        (b"<?xml version='1.0'?><cfdi", NOT_AN_INVOICE),
        (b'<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>', NOT_AN_INVOICE),
        (b'<!DOCTYPE a [<!ENTITY a "aa"><!ENTITY b "&a;&a;">]><a>&b;</a>', NOT_AN_INVOICE),
        (b"<" + b"a" * 1024 * 1024, "Ese archivo es demasiado grande para una factura."),
        (b"<" + b"a" * 6 * 1024 * 1024, "Ese archivo es demasiado grande para una factura."),
        (cfdi(tipo="E"), "Este XML es una nota de crédito"), (cfdi(moneda="USD"), "por ahora solo leo"),
        (cfdi(ns="3", version="3.3"), "Esta factura es CFDI 3.3"),
    ],
    ids=["empty", "pdf", "html", "broken", "xxe", "laughs", "big", "huge", "credit", "usd", "3.3"],
)  # fmt: skip
def test_another_file_is_refused_in_plain_words(s: Shop, data: bytes, says: str) -> None:
    answer = s.upload(data)
    assert error(answer)[:2] == (422, "validation_error")
    assert says in answer.json()["error"]["message_es"]
    assert s.ok("GET", URL)["items"] == []


def test_an_invoice_to_another_restaurant_is_refused_and_an_unknown_rfc_is_said(s: Shop) -> None:
    def tenant(rfc: str | None) -> None:
        s.w.admin.execute("update public.tenant set rfc = %s where id = %s", (rfc, s.w.mine.tenant))

    assert any("No tengo registrado el RFC" in x for x in s.upload(s.xml()).json()["warnings"])
    tenant("XAXX010101000")
    answer = s.upload(s.xml())
    assert error(answer)[:2] == (422, "validation_error")
    assert "no está a nombre de tu restaurante" in answer.json()["error"]["message_es"]
    assert "TEG190415MX2" not in answer.text and "XAXX010101000" not in answer.text
    tenant("teg190415mx2")
    assert s.upload(s.xml()).json()["warnings"] == []


# Confirming ---------------------------------------------------------------------------------------


def test_confirming_moves_everything_once(s: Shop) -> None:
    doc = s.draft()
    done = s.usual(doc)
    assert done.status_code == 200, done.text
    assert (done.json()["status"], done.json()["supplier_name"]) == ("confirmed", "CARNES SELECTAS DEL BAJIO")  # fmt: skip
    assert (s.on_hand(), s.on_hand(s.lime)) == (20000, 1000)
    assert (s.cost(), s.cost(s.lime)) == ("0.015", "0.03001")  # typed today: it stays the cost
    (spent,) = s.expenses()
    assert (spent["amount"], spent["payment_method"], spent["description"]) == (5800, "transfer", "CLORO 5L")  # fmt: skip
    assert (spent["business_date"], spent["supplier_id"]) == (str(s.day), done.json()["supplier_id"])  # fmt: skip
    assert s.w.audits(UUID(spent["id"])) == ["expense.created"]
    assert s.w.audits(UUID(doc["id"])) == ["purchase.imported", "purchase.confirmed"]
    assert s.statement() == (-5800, [])  # once, and no longer among what is left out
    before = s.rows()
    assert s.usual(doc).json() == done.json() and s.rows() == before
    again = s.upload(s.xml(uuid=doc["cfdi_uuid"]), loc=s.w.loc2).json()
    assert (again["already_saved"], again["purchase"]["id"]) == (True, doc["id"])
    assert again["last_payment_method"] == "transfer" and s.rows() == before


def test_the_next_invoice_knows_what_this_one_taught_and_another_supplier_does_not(s: Shop) -> None:
    first = s.draft(concepto("TOM GDE", "2", "200.00", "400.00", unidad="XBX"), LIME, CHLORINE)
    assert first["lines"][0]["match"] == "unmatched"
    assert s.usual(first).status_code == 200
    line = concepto("Tom  gde", "3", "210.00", "630.00", unidad="XBX")
    more = {"subtotal": "718.01", "total": "718.01"}
    nxt = s.draft(line, LIME, CHLORINE, **more)
    assert nxt["supplier_id"] is not None
    assert [x["match"] for x in nxt["lines"]] == ["matched"] * 3
    assert (nxt["lines"][0]["qty_base"], nxt["lines"][2]["expense_category_id"]) == ("30000", s.cleaning)  # fmt: skip
    other = s.draft(line, LIME, CHLORINE, rfc="OTR150301AB1", name="OTRO PROVEEDOR", **more)
    assert [x["match"] for x in other["lines"]] == ["unmatched", "suggested", "unmatched"]
    # the other one calls something else by the same name, and each keeps its own
    assert s.confirm(other, {"ingredient_id": s.lime, "qty_per_unit": "5"}, {}, {}).status_code == 200  # fmt: skip
    assert s.draft(line, LIME, CHLORINE, **more)["lines"][0]["ingredient_id"] == s.tomato
    last = s.draft(line, LIME, CHLORINE, rfc="OTR150301AB1", name="OTRO PROVEEDOR", **more)
    assert last["lines"][0]["ingredient_id"] == s.lime
    assert s.w.one("select count(*) from public.supplier where tenant_id = %s", s.w.mine.tenant) == 2  # fmt: skip


def test_a_known_draft_is_confirmed_without_saying_anything(s: Shop) -> None:
    doc = s.draft(BOX, LIME, subtotal="430.01", total="430.01")
    url = f"{URL}/{doc['id']}/confirm"
    assert error(s.call("POST", url))[:2] == (409, "conflict")
    both = {"ingredient_id": s.tomato, "qty_per_unit": "9500"}, {"ingredient_id": s.lime}
    assert s.confirm(doc, *both, pay=None).status_code == 200
    nxt = s.draft(BOX, LIME, subtotal="430.01", total="430.01")
    assert s.ok("POST", f"{URL}/{nxt['id']}/confirm")["lines"][0]["qty_base"] == "19000"
    assert s.on_hand() == 38000


def test_a_line_with_the_very_name_of_an_ingredient_needs_no_answer(s: Shop) -> None:
    doc = s.one_line(concepto("LIMÓN", "1", "10.00", "10.00"), "10.00")
    assert (doc["lines"][0]["match"], doc["lines"][0]["qty_base"]) == ("matched", "1000")
    assert s.ok("GET", URL)["items"][0]["unmatched_lines"] == 0
    s.ok("POST", f"{URL}/{doc['id']}/confirm")
    assert s.on_hand(s.lime) == 1000


def test_a_supplier_we_had_by_name_gets_its_rfc_and_a_person_is_not_named_in_full(s: Shop) -> None:
    old = s.w.one(
        "insert into public.supplier (tenant_id, name, kind) values (%s, 'Carnes Selectas del Bajío', 'other') returning id",
        s.w.mine.tenant,
    )
    doc = s.one_line(LIME, "30.01")
    assert doc["supplier_id"] == str(old)
    s.confirm(doc, {"ingredient_id": s.lime})
    assert s.w.one("select rfc from public.supplier where id = %s", old) == "CSB150301AB1"
    person = s.one_line(LIME, "30.01", rfc="PEGJ800101AB1", name="JUANA PEREZ GOMEZ")
    assert person["supplier_name"] == "Juana P."
    assert s.confirm(person, {"ingredient_id": s.lime}).json()["supplier_name"] == "Juana P."


def test_the_price_is_one_per_ingredient_rounded_once_and_a_free_line_leaves_it(s: Shop) -> None:
    lines = (
        concepto("LIMON A", "3", "33.33", "100.00"), concepto("LIMON B", "4", "50.00", "200.00"),
        concepto("LIMON REGALO", "1", "0.00", "0.00"), concepto("CLORO REGALO", "1", "0", "0", unidad="H87"),
    )  # fmt: skip
    doc = s.draft(*lines, subtotal="300.00", total="300.00")
    said = {"ingredient_id": s.lime}
    assert s.confirm(doc, said, said, said, {"expense_category_id": s.cleaning}).status_code == 200
    assert s.on_hand(s.lime) == 8000 and s.expenses() == []
    assert s.cost(s.lime) == "0.042857"  # 300 / 7000, once
    assert s.w.one("select count(*) from public.ingredient_price where ingredient_id = %s", UUID(s.lime)) == 1  # fmt: skip


def test_the_price_starts_on_the_invoices_day(s: Shop) -> None:
    for ago, price in ((3, "30.00"), (5, "20.00"), (3, "40.00")):
        doc = s.one_line(concepto("LIMON", "1", price, price), price, ago=ago)
        assert s.confirm(doc, {"ingredient_id": s.lime}).status_code == 200
    assert s.cost(s.lime) == "0.04"  # not the older invoice; of the same day, the last one saved
    row = s.w.admin.execute(
        "select effective_from, source::text, entered_by from public.ingredient_price"
        " where ingredient_id = %s order by created_at limit 1",
        (UUID(s.lime),),
    ).fetchone()
    assert row == (s.day - dt.timedelta(3), "cfdi", None)
    late = s.one_line(concepto("LIMON", "1", "50.00", "50.00"), "50.00", ago=-1)
    s.confirm(late, {"ingredient_id": s.lime})
    assert s.cost(s.lime) == "0.05"  # an invoice dated tomorrow counts from today


def test_the_price_history_says_which_purchase_and_supplier_it_came_from(s: Shop) -> None:
    doc = s.one_line(concepto("LIMON", "1", "30.00", "30.00"), "30.00")
    done = s.confirm(doc, {"ingredient_id": s.lime}).json()
    typed = {"location_id": str(s.w.loc), "ingredient_id": s.lime, "qty": "1", "unit": "kg",
             "paid": 4000, "includes_iva": False}  # fmt: skip
    by_hand = s.ok("POST", "/v1/inventory/receipts", 201, json=typed)["id"]
    url = f"/v1/ingredients/{s.lime}/price-history"
    keys = ("source", "purchase_id", "supplier_id", "supplier_name")
    first, second = ([p[k] for k in keys] for p in s.ok("GET", url)["items"])
    assert done["supplier_id"] is not None
    assert first == ["cfdi", doc["id"], done["supplier_id"], "CARNES SELECTAS DEL BAJIO"]
    assert second == ["manual", by_hand, None, None]
    (typed_cost,) = s.ok("GET", f"/v1/ingredients/{s.tomato}/price-history")["items"]
    assert [typed_cost[k] for k in keys] == ["manual", None, None, None]


def test_a_line_left_out_is_in_the_total_and_still_said(s: Shop) -> None:
    doc = s.draft()
    done = s.confirm(doc, {"ingredient_id": s.tomato, "qty_per_unit": "10000"}, {}, {}, pay=None)
    assert (done.status_code, done.json()["total"]) == (200, 49729)
    assert s.expenses() == []
    assert s.statement() == (0, ["$88.01 de compras sin insumo no se restan: captúralas como gasto"])  # fmt: skip


def test_an_expense_deleted_by_hand_is_said_again_and_does_not_stop_the_cancelling(s: Shop) -> None:
    doc = s.draft()
    s.usual(doc)
    s.ok("DELETE", f"/v1/finance/expenses/{s.expenses()[0]['id']}", 204)
    assert s.statement() == (0, ["$58 de compras sin insumo no se restan: captúralas como gasto"])
    s.ok("POST", f"{URL}/{doc['id']}/reverse")
    assert s.statement() == (0, [])


def test_what_is_refused_saves_nothing(s: Shop) -> None:
    doc = s.draft()
    old, made = s.ingredient("Viejo"), s.ingredient("Salsa")
    s.ok("DELETE", f"/v1/ingredients/{old}", 204)
    s.w.admin.execute(
        "update public.ingredient set is_prepared = true where id = %s", (UUID(made),)
    )
    theirs = s.w.one(
        "insert into public.ingredient (tenant_id, name, base_unit) values (%s, 'Ajeno', 'g') returning id",
        s.w.other.tenant,
    )
    their_cat = s.w.one(
        "select id from public.expense_category where tenant_id = %s limit 1", s.w.other.tenant
    )
    lime, spend = {"ingredient_id": s.lime}, {"expense_category_id": s.cleaning}
    before = s.rows()

    def refused(status: int, says: str, *what: dict[str, Any], **kw: Any) -> None:
        answer = s.confirm(doc, *what, **kw)
        assert answer.status_code == status, answer.text
        assert says in answer.json()["error"]["message_es"]
        assert s.rows() == before

    refused(422, "«Viejo» está archivado", {}, lime, {"ingredient_id": old, "qty_per_unit": "1"})
    refused(422, "«Salsa» es una preparación", {}, {"ingredient_id": made}, spend)
    refused(422, "cuánto trae cada caja de «JITOMATE", {"ingredient_id": s.tomato}, lime, spend)
    refused(
        422, "cuánto trae cada caja", {"ingredient_id": s.tomato, "qty_per_unit": "0"}, lime, {}
    )
    refused(422, "Elige cómo pagaste", {}, lime, spend, pay=None)
    refused(422, "ya no está disponible", {}, lime, {"expense_category_id": str(their_cat)})
    refused(404, "", {}, lime, {"ingredient_id": str(theirs), "qty_per_unit": "1"})
    s.w.admin.execute(
        "update public.expense_category set is_active = false where id = %s", (UUID(s.cleaning),)
    )
    refused(422, "«CLORO 5L» ya no está disponible", {}, lime, spend)
    ids = [x["id"] for x in doc["lines"]]
    for some in (ids[:2], [*ids, ids[0]], [ids[0], ids[1], str(uuid4())]):
        answer = s.call("POST", f"{URL}/{doc['id']}/confirm", json={"lines": [{"line_id": i} for i in some]})  # fmt: skip
        assert error(answer)[:2] == (422, "validation_error") and s.rows() == before
        assert "Ábrela otra vez" in answer.json()["error"]["message_es"]


def test_two_people_confirming_at_once_save_it_once(s: Shop) -> None:
    doc = s.draft()
    got: list[int] = []
    threads = [threading.Thread(target=lambda: got.append(s.usual(doc).status_code)) for _ in "123"]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert got == [200] * 3 and s.on_hand() == 20000 and len(s.expenses()) == 1


# Cancelling ---------------------------------------------------------------------------------------


def test_cancelling_does_exactly_what_it_said(s: Shop) -> None:
    dish = s.w.one(
        "insert into public.menu_item (tenant_id, name) values (%s, 'Agua') returning id",
        s.w.mine.tenant,
    )
    s.w.admin.execute(
        "insert into public.menu_item_price (tenant_id, menu_item_id, location_id, price_gross, effective_from)"
        " values (%s, %s, %s, 5000, %s)",
        (s.w.mine.tenant, dish, s.w.loc, s.day - dt.timedelta(20)),
    )
    s.ok("POST", "/v1/recipes", 201, json={
        "target_kind": "menu_item", "target_id": str(dish), "yield_qty": "1",
        "lines": [{"ingredient_id": s.lime, "qty": "100", "unit": "g"}]})  # fmt: skip

    def dish_cost() -> Any:
        return s.w.one(
            "select cost from public.dish_cost_snapshot where menu_item_id = %s order by date desc"
            " limit 1",
            dish,
        )

    s.w.admin.execute("update public.ingredient_price set effective_from = effective_from - 9 where tenant_id = %s", (s.w.mine.tenant,))  # fmt: skip
    earlier = s.one_line(concepto("LIMON", "1", "20.00", "20.00"), "20.00", ago=3)
    s.confirm(earlier, {"ingredient_id": s.lime})
    was = dish_cost()
    assert was == 200  # 100 g at 0.02
    doc = s.draft()
    s.usual(doc)
    assert (s.cost(), s.cost(s.lime)) == ("0.02", "0.03001") and dish_cost() != was
    s.ok("POST", "/v1/inventory/waste", 201, json={"location_id": str(s.w.loc), "subject_kind": "ingredient",
        "subject_id": s.lime, "qty": "1500", "unit": "g", "reason_code": "other"})  # fmt: skip
    # the cost of the earlier invoice is not in what cancelling it would change
    assert s.ok("GET", f"{URL}/{earlier['id']}")["cancel"] == {
        "costs": [],
        "below_zero": ["Limón"],
        "stock_stays": [],
        "expenses": [],
    }
    said = s.ok("GET", f"{URL}/{doc['id']}")["cancel"]
    assert {c["name"]: c["unit_cost"] for c in said["costs"]} == {"Jitomate": "0.015", "Limón": "0.02"}  # fmt: skip
    assert said["below_zero"] == ["Limón"]
    assert said["expenses"] == [{"category_name": "Limpieza", "amount": 5800}]

    back = s.ok("POST", f"{URL}/{doc['id']}/reverse")
    assert (back["status"], back["reverses_purchase_id"]) == ("reversed", doc["id"])
    assert (s.cost(), s.cost(s.lime), dish_cost()) == ("0.015", "0.02", was)
    assert (s.on_hand(), s.on_hand(s.lime)) == (0, -500)
    assert s.expenses() == [] and s.statement()[1] == []
    assert error(s.call("POST", f"{URL}/{doc['id']}/reverse"))[:2] == (409, "conflict")
    listed = s.ok("GET", URL)["items"]
    assert [(x["id"], x["status"]) for x in listed] == [(doc["id"], "reversed"), (earlier["id"], "confirmed")]  # fmt: skip
    assert s.ok("GET", f"{URL}/{doc['id']}")["cancel"] is None
    assert error(s.usual(doc))[:2] == (409, "conflict")

    again = s.upload(s.xml(uuid=doc["cfdi_uuid"])).json()
    assert again["already_saved"] is False and again["purchase"]["id"] != doc["id"]
    # what it taught is forgotten, but the lime, which the invoice before had taught as well
    assert [x["match"] for x in again["purchase"]["lines"]] == [
        "suggested",
        "suggested",
        "unmatched",
    ]
    assert s.usual(again["purchase"]).status_code == 200 and s.on_hand() == 20000


def test_a_receipt_and_a_cost_with_no_other_say_so_too(s: Shop) -> None:
    got = s.ok("POST", "/v1/inventory/receipts", 201, json={
        "location_id": str(s.w.loc), "ingredient_id": s.lime, "qty": "1", "unit": "kg", "paid": 3000,
        "includes_iva": False})  # fmt: skip
    said = s.ok("GET", f"{URL}/{got['id']}")["cancel"]
    assert said == {"below_zero": [], "stock_stays": [], "expenses": [], "costs": [
        {"ingredient_id": s.lime, "name": "Limón", "base_unit": "g", "unit_cost": None}]}  # fmt: skip
    s.ok("POST", f"{URL}/{got['id']}/reverse")
    assert s.cost(s.lime) is None


# Who, and the list --------------------------------------------------------------------------------


def test_who_cannot_write_expenses_is_not_offered_one(s: Shop) -> None:
    manager = s.w.member("manager")
    doc = s.upload(s.xml(), manager).json()["purchase"]
    assert doc["lines"][2]["expense_category_id"] is None
    before = s.rows()
    no = s.usual(doc, who=manager)
    assert error(no)[:2] == (403, "forbidden") and s.rows() == before
    assert "no puede guardar gastos" in no.json()["error"]["message_es"]
    assert s.usual(doc).status_code == 200
    before = s.rows()
    no = s.call("POST", f"{URL}/{doc['id']}/reverse", manager)
    assert error(no)[:2] == (403, "forbidden") and s.rows() == before
    assert "guardó gastos" in no.json()["error"]["message_es"]
    mine = s.draft(uuid=str(uuid4()))
    assert s.confirm(mine, {}, {"ingredient_id": s.lime}, {}, who=manager).status_code == 200
    assert s.call("POST", f"{URL}/{mine['id']}/reverse", manager).status_code == 200


def test_each_sees_and_changes_only_what_is_theirs(s: Shop) -> None:
    here, there = s.w.member("manager", locations=[s.w.loc]), s.w.member("manager", locations=[s.w.loc2])  # fmt: skip
    xml = s.xml()
    doc = s.upload(xml, here).json()["purchase"]
    url = f"{URL}/{doc['id']}"
    assert s.call("GET", url, here).status_code == 200
    for who in (there, s.w.other):
        assert s.call("GET", url, who).status_code == 404
        assert s.usual(doc, who=who).status_code == 404
        assert s.call("GET", URL, who).json()["items"] == []
        assert s.call("GET", URL, who, params={"location_id": str(s.w.loc)}).status_code == 404
        assert s.upload(s.xml(), who).status_code == 404  # a location that is not theirs
    away = s.upload(xml, there, s.w.loc2)
    assert error(away)[:2] == (409, "conflict") and "otra sucursal" in away.text
    assert s.usual(doc).status_code == 200
    assert s.upload(xml, there, s.w.loc2).status_code == 409
    assert s.call("POST", f"{url}/reverse", there).status_code == 404
    for role, reads in (("support", 200), ("kitchen", 403), ("waiter", 403), ("cashier", 403)):
        who = s.w.member(role)
        assert s.call("GET", URL, who).status_code == reads
        assert s.call("GET", url, who).status_code == reads
        assert s.upload(xml, who).status_code == 403
        assert s.usual(doc, who=who).status_code == 403


def test_a_pin_session_reads_and_writes_no_purchase(pins: Pins) -> None:
    pin = pins.staff_token(pins.session())
    for method, url, kw in (
        ("GET", URL, {}), ("GET", f"{URL}/{uuid4()}", {}),
        ("POST", f"{URL}/{uuid4()}/confirm", {"json": {"lines": [{"line_id": str(uuid4())}]}}),
        ("POST", IMPORT, {"data": {"location_id": str(pins.rig.here)}, "files": {"file": ("a.xml", b"<a/>")}}),
    ):  # fmt: skip
        assert pins.api.request(method, url, headers=auth(pin), **kw).status_code == 403, url


def test_the_list_is_newest_first_in_pages_and_filters(s: Shop) -> None:
    old = s.one_line(LIME, "30.01", ago=4)
    s.confirm(old, {"ingredient_id": s.lime})
    ids = [s.draft(ago=ago)["id"] for ago in (2, 0, 2)]
    s.w.admin.execute(
        "insert into public.purchase_doc (tenant_id, kind) values (%s, 'manual')",
        (s.w.mine.tenant,),
    )
    want = [ids[1], ids[2], ids[0], old["id"]]
    seen: list[str] = []
    cursor = None
    for _ in range(4):
        got = s.ok("GET", URL, params={"limit": 1, **({"cursor": cursor} if cursor else {})})
        seen += [x["id"] for x in got["items"]]
        cursor = got["next_cursor"]
    assert seen == want and cursor is None

    def ids_of(**params: str) -> list[str]:
        return [x["id"] for x in s.ok("GET", URL, params=params)["items"]]

    assert ids_of(status="draft") == want[:3] and ids_of(status="confirmed") == want[3:]
    supplier = s.ok("GET", f"{URL}/{old['id']}")["supplier_id"]
    assert ids_of(supplier_id=supplier) == want  # the later drafts found it by its RFC
    assert ids_of(start=str(s.day - dt.timedelta(2)), end=str(s.day - dt.timedelta(1))) == want[1:3]
    assert ids_of(location_id=str(s.w.loc2)) == []
    first = s.ok("GET", URL)["items"][0]
    assert (first["folio"], first["unmatched_lines"]) == ("A-1042", 2)
    assert first["ingredient_names"] == ["Jitomate", "Limón"]
    brought = {x["ingredient_id"]: x["qty"] for x in first["goods"]}
    assert brought == {s.tomato: "20000", s.lime: "1000"}


def test_a_category_only_taught_can_still_be_deleted(s: Shop) -> None:
    doc = s.draft()
    s.ok("DELETE", f"/v1/finance/expense-categories/{s.cleaning}", 204)
    assert s.ok("GET", f"{URL}/{doc['id']}")["lines"][2]["expense_category_id"] is None
    other = str(s.w.cat("Otros"))
    s.confirm(doc, {}, {}, {"expense_category_id": other})
    gone = s.call("DELETE", f"/v1/finance/expense-categories/{other}")
    assert error(gone)[:2] == (409, "conflict")


def test_a_retention_can_leave_the_total_under_the_lines(s: Shop) -> None:
    line = concepto("LIMON", "1", "100.00", "110.00", descuento="10.00")
    doc = s.draft(line, subtotal="110.00", descuento="10.00", total="98.75")
    assert (doc["subtotal"], doc["tax"], doc["total"]) == (10000, 0, 9875)
    assert doc["lines"][0]["line_total"] == 10000


# When what was learned is in doubt, it is asked ------------------------------------------------------


def test_one_text_answered_in_two_ways_teaches_nothing(s: Shop) -> None:
    tomato, lime = {"ingredient_id": s.tomato, "qty_per_unit": "10"}, {"ingredient_id": s.lime}
    spend = {"expense_category_id": s.cleaning}
    same = concepto("REJA", "1", "10.00", "10.00", unidad="XBX")
    again = concepto("  Reja", "1", "10.00", "10.00", unidad="XBX")

    def asked() -> str:
        return str(s.one_line(same, "10.00")["lines"][0]["match"])

    for other in (
        {**lime, "qty_per_unit": "10"}, {**tomato, "qty_per_unit": "20"}, spend, {},
    ):  # fmt: skip
        s.confirm(s.one_line(same, "10.00"), tomato)
        assert asked() == "matched"
        both = s.draft(same, again, subtotal="20.00", total="20.00")
        assert s.confirm(both, tomato, other).status_code == 200
        assert asked() == "unmatched", other
    both = s.draft(same, again, subtotal="20.00", total="20.00")
    s.confirm(both, tomato, tomato)
    assert asked() == "matched"
    s.confirm(s.one_line(again, "10.00"), {})  # left out this time
    assert asked() == "unmatched"


def test_cancelling_forgets_what_it_taught_and_not_what_a_later_one_did(s: Shop) -> None:
    box = concepto("REJA", "1", "10.00", "10.00", unidad="XBX")
    said = {"ingredient_id": s.tomato, "qty_per_unit": "10"}
    first, second = s.one_line(box, "10.00"), s.one_line(box, "10.00")
    s.confirm(first, said)
    s.confirm(second, said)
    s.ok("POST", f"{URL}/{first['id']}/reverse")
    assert s.one_line(box, "10.00")["lines"][0]["match"] == "matched"
    s.ok("POST", f"{URL}/{second['id']}/reverse")
    assert s.upload(s.xml(box, uuid=second["cfdi_uuid"], subtotal="10.00", total="10.00")).json()["purchase"]["lines"][0]["match"] == "unmatched"  # fmt: skip


def test_a_pack_is_of_the_very_unit_the_invoice_used(s: Shop) -> None:
    def line(code: str) -> Any:
        return s.one_line(concepto("REJA", "2", "5.00", "10.00", unidad=code), "10.00")

    s.confirm(line("XKI"), {"ingredient_id": s.tomato, "qty_per_unit": "10"})
    known = line("XKI")["lines"][0]
    assert (known["unit"], known["qty_per_unit"]) == ("unidad", "10")
    other = line("XCR")["lines"][0]
    assert (other["unit"], other["ingredient_id"], other["qty_per_unit"]) == ("unidad", s.tomato, None)  # fmt: skip


def test_two_companies_with_one_name_are_two_suppliers(s: Shop) -> None:
    s.w.admin.execute(
        "insert into public.supplier (tenant_id, name, kind) values (%s, 'Carnes Selectas del Bajío', 'other')",
        (s.w.mine.tenant,),
    )
    one, two = s.one_line(LIME, "30.01"), s.one_line(LIME, "30.01", rfc="OTR150301AB1")
    assert one["supplier_id"] == two["supplier_id"]
    said = {"ingredient_id": s.lime}
    first, second = s.confirm(one, said).json(), s.confirm(two, said).json()
    assert first["supplier_id"] == one["supplier_id"] != second["supplier_id"]
    rfc = "select rfc from public.supplier where id = %s"
    assert s.w.one(rfc, UUID(second["supplier_id"])) == "OTR150301AB1"
    assert s.w.one(rfc, UUID(first["supplier_id"])) == "CSB150301AB1"


def test_an_invoice_of_another_time_is_refused(s: Shop) -> None:
    for ago, says in (
        (-2, "es de una fecha que todavía no llega"),
        (366 * 5 + 1, "tiene más de 5 años"),
    ):
        answer = s.upload(s.xml(ago=ago))
        assert error(answer)[:2] == (422, "validation_error")
        assert says in answer.json()["error"]["message_es"]
    assert s.ok("GET", URL)["items"] == []
    assert s.upload(s.xml(ago=365 * 5)).status_code == 201


# A count wins over the purchase of before it ---------------------------------------------------------


def _count(s: Shop, ing: str, grams: int) -> str:
    got = s.ok("POST", "/v1/inventory/quick-counts", 201, json={"location_id": str(s.w.loc), "lines": [
        {"ingredient_id": ing, "entries": [{"qty": str(grams), "unit": "g"}]}]})  # fmt: skip
    return str(got["id"])


@pytest.mark.parametrize("receipt", [False, True])
def test_cancelling_after_a_count_leaves_what_was_counted(s: Shop, receipt: bool) -> None:
    if receipt:
        id = s.ok("POST", "/v1/inventory/receipts", 201, json={
            "location_id": str(s.w.loc), "ingredient_id": s.lime, "qty": "1", "unit": "kg",
            "paid": 3000, "includes_iva": False})["id"]  # fmt: skip
    else:
        id = s.one_line(LIME, "30.01")["id"]
        s.confirm(s.ok("GET", f"{URL}/{id}"), {"ingredient_id": s.lime})
    count = _count(s, s.lime, 900)
    assert s.ok("GET", f"{URL}/{id}")["cancel"]["below_zero"] == []
    s.ok("POST", f"{URL}/{id}/reverse")
    assert s.on_hand(s.lime) == 900
    found = "select sum(qty_delta) from public.stock_movement where source_id = %s"
    assert s.w.one(found, UUID(count)) == 900  # 100 missing of 1000 that were not there
    s.ok("DELETE", f"/v1/inventory/counts/{count}", 204)
    assert s.on_hand(s.lime) == 0


def test_cancelling_says_which_stock_stays(s: Shop) -> None:
    """#1469: what was counted since is not taken out, so the question must not say it is."""
    doc = s.draft()
    assert s.usual(doc).status_code == 200
    url = f"{URL}/{doc['id']}"
    assert s.ok("GET", url)["cancel"]["stock_stays"] == []
    _count(s, s.lime, 900)
    assert s.ok("GET", url)["cancel"]["stock_stays"] == ["Limón"]
    _count(s, s.tomato, 5000)
    assert s.ok("GET", url)["cancel"]["stock_stays"] == ["Jitomate", "Limón"]
    s.ok("POST", f"{url}/reverse")
    assert (s.on_hand(), s.on_hand(s.lime)) == (5000, 900)


def test_a_count_after_the_invoices_day_is_said(s: Shop) -> None:
    more = [s.ingredient(n) for n in ("Pepino", "Cebolla", "Chile")]
    _count(s, s.lime, 900)

    def said(*lines: str, ago: int = 1, sum: str = "30.01") -> list[str]:
        got = s.upload(s.xml(*lines, ago=ago, subtotal=sum, total=sum)).json()["warnings"]
        return [x for x in got if "Contaste" in x]

    assert said(LIME) == ["Contaste Limón después de la fecha de esta factura. Si ya estaba en tu conteo, vuelve a contarlo después de guardar."]  # fmt: skip
    assert said(LIME, ago=0) == [] and said(concepto("PEPINO", "1", "30.01", "30.01")) == []
    for ing in (s.tomato, *more):
        _count(s, ing, 5)
    names = [concepto(n, "1", "6.00", "6.00") for n in ("JITOMATE", "LIMON", "PEPINO", "CEBOLLA", "CHILE", "LIMON")]  # fmt: skip
    (many,) = said(*names, sum="36.00")
    assert many.startswith("Contaste Jitomate, Limón, Pepino y 2 más después de la fecha")
    assert "Si ya estaban en tu conteo, vuelve a contarlos" in many


def test_who_does_not_see_expenses_is_not_told_of_them(s: Shop) -> None:
    doc = s.draft()
    s.usual(doc)
    (spent,) = s.expenses()
    s.ok("PATCH", f"/v1/finance/expenses/{spent['id']}", json={"amount": 6000})
    url = f"{URL}/{doc['id']}"
    assert s.ok("GET", url)["cancel"]["expenses"] == [{"category_name": "Limpieza", "amount": 6000}]
    assert s.call("GET", url, s.w.member("manager")).json()["cancel"]["expenses"] is None
    s.ok("DELETE", f"/v1/finance/expenses/{spent['id']}", 204)
    assert s.ok("GET", url)["cancel"]["expenses"] == []
