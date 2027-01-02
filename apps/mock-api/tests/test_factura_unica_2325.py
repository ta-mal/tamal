"""TM-2325 (proposed, recommended default "factura-unica", waiter loop r168) in the mock.

1. A tablet's bare `factura_requested` event (no RFC, no email) is stored like any event and
   reaches every tablet in the pull, so a second tablet reads "Factura pedida".
2. Caja's "Facturas pendientes" lists each check once: the earliest request is the row (its data
   wins), its repeats with the same data ride along in `repeat_ids` and "Hecha" on the row marks
   them done too; a later one with other data says `data_differs` and stays pending, the check's
   row once the first is done. A repeat of a factura already made, with the same data, is not
   pending. Fake RFCs only.
"""

import datetime as dt
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from test_factura_requests_1904 import _body, _done, _pending, _put, _session

from tamal_contracts import pos as p
from tamal_contracts.factura import FacturaRequest
from tamal_contracts.sync import PullResponse, PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_pos_core.factura import factura_asked_at

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
T0 = dt.datetime.now(dt.UTC).replace(microsecond=0) - dt.timedelta(minutes=30)
OTHER_RFC = "XOXO850505ZZ9"


def _push(order: p.Order) -> None:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([order]),
    )
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert answer.status_code == 200, answer.text
    [result] = PushResponse.model_validate(answer.json()).results
    assert result.outcome.value in {"applied", "merged", "unchanged"}, result
    assert result.flags == [], result.flags


def _pulled(order_id: UUID) -> p.Order:
    where = {"location_id": str(demo.LOC), "cursor": "0", "limit": "500"}
    while True:
        page = PullResponse.model_validate(client.get("/v1/pos/sync/pull", params=where).json())
        found = next((o for o in page.changes.orders if o.id == order_id), None)
        if found is not None:
            return found
        assert page.has_more, "the order never came back in the pull"
        where["cursor"] = page.cursor


def _order(check: UUID) -> p.Order:
    return p.Order(
        id=uuid4(),
        location_id=demo.LOC,
        business_date=demo.TODAY,
        folio="R168-2325",
        channel=p.OrderChannel.dine_in,
        status=p.OrderStatus.open,
        opened_at=T0,
        opened_by=demo.ANA,
        assigned_to=demo.ANA,
        device_id=demo.DEVICE_2,
        updated_at=T0,
        checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=ZERO)],
        totals=ZERO,
    )


def _asked(order: p.Order, who: UUID, minute: int) -> p.Order:
    """The order as a tablet pushes it after "Pide factura" on its check."""
    when = T0 + dt.timedelta(minutes=minute)
    ask = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.factura_requested,
        at=when,
        by=who,
        device_id=demo.DEVICE_2,
        data={"check_id": str(order.checks[0].id)},
    )
    return order.model_copy(update={"events": [*order.events, ask], "updated_at": when})


def test_a_factura_asked_on_one_tablet_reaches_the_others_without_personal_data() -> None:
    check = uuid4()
    base = _order(check)
    _push(base)
    _push(_asked(base, demo.BETO, 11))  # tablet B's ask arrives first
    _push(_asked(base, demo.ANA, 8))  # tablet A's, asked earlier, after it
    pulled = _pulled(base.id)
    asks = [e for e in pulled.events if e.kind is p.OrderEventKind.factura_requested]
    assert len(asks) == 2  # both kept, neither rewritten
    assert factura_asked_at(pulled) == {check: T0 + dt.timedelta(minutes=8)}
    assert all(set(e.data) == {"check_id"} for e in asks)  # a bare fact: nothing of the guest


def _mine(order_id: str) -> list[FacturaRequest]:
    return [r for r in _pending() if str(r.order_id) == order_id]


def _ask(order_id: str, check: str, minute: int, **changes: object) -> UUID:
    rid = uuid4()
    when = (T0 + dt.timedelta(minutes=minute)).isoformat()
    body = _body(order_id=order_id, check_id=check, requested_at=when) | changes
    assert _put(rid, body).json()["outcome"] == "applied"
    return rid


def test_four_asks_for_one_check_are_one_row_and_one_hecha_closes_them_all() -> None:
    order_id, check = str(uuid4()), str(uuid4())
    late = _ask(order_id, check, 3, requested_by=str(demo.BETO))
    first = _ask(order_id, check, 0)  # asked first, arrived second
    others = [_ask(order_id, check, m) for m in (1, 2)]
    [row] = _mine(order_id)
    assert row.id == first
    assert row.repeat_ids == [*others, late]
    assert row.data_differs is False
    device, session, _ = _session(demo.MARISOL)
    answer = _done(first, device, session)
    assert answer.status_code == 200, answer.text
    assert sorted(FacturaRequest.model_validate(answer.json()).repeat_ids) == sorted(
        [*others, late]
    )
    assert _mine(order_id) == []
    again = _done(first, device, session)  # done is once: nothing more is closed
    assert FacturaRequest.model_validate(again.json()).repeat_ids == []
    done = client.get(
        "/v1/factura-requests",
        params={"status": "done", "limit": 200},
        headers={"Authorization": "Bearer mock-manager"},
    ).json()["items"]
    mine = [r for r in done if r["order_id"] == order_id]
    assert len(mine) == 4 and all(r["repeat_ids"] == [] for r in mine)  # each as stored


def test_a_later_ask_with_other_data_says_the_data_differs_and_is_never_closed_unseen() -> None:
    order_id, check = str(uuid4()), str(uuid4())
    first = _ask(order_id, check, 0)
    other = _ask(order_id, check, 4, rfc=OTHER_RFC)
    same = _ask(order_id, check, 6)
    [row] = _mine(order_id)
    assert (row.id, row.repeat_ids, row.data_differs) == (first, [same], True)
    assert row.rfc == "TACO900101AB1"  # the earliest's data
    device, session, _ = _session(demo.MARISOL)
    answer = _done(first, device, session)
    assert FacturaRequest.model_validate(answer.json()).repeat_ids == [same]
    [row] = _mine(order_id)  # the other data is the check's row now, never closed unseen
    assert (row.id, row.repeat_ids, row.data_differs, row.rfc) == (other, [], True, OTHER_RFC)


def test_a_repeat_of_a_factura_already_made_is_not_pending_other_data_is() -> None:
    order_id, check = str(uuid4()), str(uuid4())
    first = _ask(order_id, check, 0)
    device, session, _ = _session(demo.MARISOL)
    assert _done(first, device, session).status_code == 200
    _ask(order_id, check, 9)  # an offline tablet's, with the same data, after it was made
    assert _mine(order_id) == []
    other = _ask(order_id, check, 10, email="otro@correo.example")
    [row] = _mine(order_id)
    assert (row.id, row.repeat_ids, row.data_differs) == (other, [], True)


def test_a_request_with_more_data_than_the_row_is_never_closed_with_it() -> None:
    order_id, check = str(uuid4()), str(uuid4())
    bare = _ask(order_id, check, 0)  # RFC and email only
    fuller = _ask(order_id, check, 1, postal_code="44100", tax_regime="612")
    other = _ask(order_id, check, 2, postal_code="44600", tax_regime="626")
    [row] = _mine(order_id)
    assert (row.id, row.repeat_ids, row.data_differs) == (bare, [], True)
    device, session, _ = _session(demo.MARISOL)
    assert FacturaRequest.model_validate(_done(bare, device, session).json()).repeat_ids == []
    [row] = _mine(order_id)  # the postal code and regime are seen, never closed unseen
    assert (row.id, row.postal_code, row.data_differs) == (fuller, "44100", True)
    assert other != fuller


def test_two_checks_of_one_order_are_two_rows() -> None:
    order_id = str(uuid4())
    one, two = _ask(order_id, str(uuid4()), 0), _ask(order_id, str(uuid4()), 1)
    assert [r.id for r in _mine(order_id)] == [one, two]
