"""#1930 (proposed, "platillo-libre") in the mock: the demo catalog has one hidden item "Fuera de
menú" (`off_menu`, open price). A line of it at any price up to the location's limit ($300.00 a
unit) is stored with no flag; above it with no manager's approval it is stored and flagged
`price_changed`, never refused; the shift's report lists the dish apart (`off_menu_items`)."""

import datetime as dt
import io
from collections.abc import Iterator
from decimal import Decimal as D
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from tamal_contracts import pos as p
from tamal_contracts.catalog import MenuItem
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE, PosState
from tamal_pos_core import UNCHECKED

client = TestClient(app)


def _item() -> MenuItem:
    (item,) = [m for m in STATE.full_menu() if m.off_menu]
    return item


def _order(price: int, qty: str = "1", *, closed: bool = False, name: str = "Flautas") -> p.Order:
    """A new order whose one line is the off-menu item rung at `price`; `closed`: paid in cash
    into the demo's open shift."""
    item, check, now = _item(), uuid4(), dt.datetime.now(dt.UTC)
    zero = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
    line = p.OrderLine(
        id=uuid4(), menu_item_id=item.id, name=name, qty=D(qty), price=price,
        tax_rate=item.tax_rate, check_id=check, station_id=item.station_id, created_at=now,
        created_by=demo.ANA, device_id=demo.DEVICE_2,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )  # fmt: skip
    base = p.Order(
        id=uuid4(), location_id=demo.LOC, business_date=demo.TODAY, folio="C-1930",
        channel=p.OrderChannel.counter, status=p.OrderStatus.open, opened_at=now,
        opened_by=demo.ANA, assigned_to=demo.ANA, device_id=demo.DEVICE_2, updated_at=now,
        checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=zero)],
        lines=[line], totals=zero,
    )  # fmt: skip
    doc = compute_order(base)
    if not closed:
        return doc
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=demo.SHIFT, method=p.PaymentMethod.cash,
        amount=doc.totals.total, created_at=now, created_by=demo.BETO, device_id=demo.DEVICE,
    )  # fmt: skip
    return compute_order(
        doc.model_copy(update={"status": p.OrderStatus.closed, "closed_at": now, "payments": [pay]})
    )


def _result(order: p.Order) -> PushResult:
    body = PushRequest(
        device_id=demo.DEVICE_2, location_id=demo.LOC, sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([order]),
    )  # fmt: skip
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert answer.status_code == 200, answer.text
    return PushResponse.model_validate(answer.json()).results[0]


def test_the_demo_catalog_has_one_off_menu_item_on_the_kitchen_station() -> None:
    item = _item()
    assert (item.name, item.open_price, item.station_id) == ("Fuera de menú", True, demo.KITCHEN)
    assert item.category_id in {c.id for c in demo.CATEGORIES}
    assert item.tax_rate == demo.MENU_ITEMS[0].tax_rate
    assert STATE.location[1].off_menu_pin_above == 30000


def test_a_dish_at_95_pesos_is_stored_with_no_flag() -> None:
    result = _result(_order(9500, "2"))
    assert (result.outcome, result.flags) == (PushOutcome.applied, [])


def test_a_dish_at_350_pesos_with_no_approval_is_stored_and_held_not_refused() -> None:
    doc = _order(35000)
    result = _result(doc)
    assert (result.outcome, result.flags) == (PushOutcome.applied, [p.SyncFlag.price_changed])
    assert STATE.orders[doc.id][1].lines[0].price == 35000


def test_the_corte_lists_the_off_menu_line_with_name_qty_and_amount() -> None:
    state = PosState()
    now = dt.datetime.now(dt.UTC)
    for doc in (_order(9500, "2", closed=True), _order(9500, closed=True)):
        request = PushRequest(
            device_id=demo.DEVICE, location_id=demo.LOC, sent_at=now, orders=as_json([doc])
        )
        results = state.push(request, now, device_id=demo.DEVICE, proof_keys=UNCHECKED)
        assert all(r.code is None for r in results), results
    report = state.shift_report(demo.SHIFT)
    assert report.off_menu_items == [
        p.OffMenuItem(name="Flautas", price=9500, qty=D("3"), amount=28500)
    ]
    assert report.off_menu_items_omitted == 0


# The back office never shows or edits the hidden item.
OWNER = {"Authorization": "Bearer mock-owner"}


@pytest.fixture(autouse=True)
def demo_menu() -> Iterator[None]:
    """A refused edit must leave the demo menu as it was; start and end on the demo's menu."""
    STATE.menu.clear()
    yield
    STATE.menu.clear()


def test_the_back_office_menu_list_leaves_the_hidden_item_out() -> None:
    rows = client.get("/v1/menu/items", params={"limit": 200}, headers=OWNER).json()["items"]
    assert rows and "Fuera de menú" not in [m["name"] for m in rows]
    assert str(_item().id) not in [m["id"] for m in rows]


def test_the_costing_dishes_and_the_import_template_leave_it_out() -> None:
    costs = client.get(
        "/v1/costing/dishes", params={"location_id": str(demo.LOC), "limit": 200}, headers=OWNER
    )
    assert costs.status_code == 200, costs.text
    assert "Fuera de menú" not in [d["name"] for d in costs.json()["items"]]
    template = client.get("/v1/ingredients/import/template", headers=OWNER)
    assert template.status_code == 200
    book = load_workbook(io.BytesIO(template.content))
    cells = {str(c.value) for sheet in book for row in sheet.iter_rows() for c in row}
    assert "Fuera de menú" not in cells


def test_the_hidden_item_cannot_be_edited_or_archived() -> None:
    path = f"/v1/menu/items/{_item().id}"
    edit = client.patch(path, json={"name": "Otro"}, headers=OWNER)
    assert edit.status_code == 409, edit.text
    gone = client.delete(path, headers=OWNER)
    assert gone.status_code == 409, gone.text
    assert _item().is_active and _item().name == "Fuera de menú"
