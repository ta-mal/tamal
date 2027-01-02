"""TM-2325 (proposed, recommended default "factura-unica", waiter loop r168) against the database.

1. A tablet's bare `factura_requested` event (`data` `{check_id}`) is stored like any event (the
   enum value of the migration), so the pull brings it to every tablet.
2. Caja's pending list shows one row per check: the earliest request's data wins, its repeats
   with the same data are `repeat_ids` and done on the row marks them done, each with its own
   audit row; one with other data sets `data_differs` and stays pending (the check's row once
   the first is done). Fake RFCs only.
"""

import base64
import datetime as dt
from uuid import UUID, uuid4

import pytest
from pin_session_rig import Pins
from push_rig import Rig
from sales_rig import edited, on, paid_order
from test_factura_requests_db_1904 import an_order, body, done, listed, pins, put, row
from test_push_sync_numbers_db import pushed

from mermia_api.v1 import factura_requests
from tamal_contracts import pos as p
from tamal_contracts.factura import FacturaRequest
from tamal_contracts.sync import PushOutcome
from tamal_pos_core.factura import factura_asked_at

pytestmark = pytest.mark.db

__all__ = ["pins"]  # the fixture, shared with #1904's tests

DAY = dt.date(2027, 3, 1)
OTHER_RFC = "XOXO850505ZZ9"


@pytest.mark.usefixtures("sales_day")
def test_a_bare_factura_requested_event_is_stored_and_read_back_whole(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY, 13), 2800)
    check = order.checks[0].id
    ask = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.factura_requested,
        at=on(DAY, 14),
        by=cashier,
        device_id=tablet,
        data={"check_id": str(check)},
    )
    _, answer = pushed(rig, tablet, [edited(order, events=[*order.events, ask])])
    assert answer.results[0].outcome in (PushOutcome.applied, PushOutcome.merged)
    assert answer.results[0].flags == []
    stored = rig.stored(order.id)
    assert stored is not None
    assert [e.data for e in stored.events if e.id == ask.id] == [{"check_id": str(check)}]
    assert factura_asked_at(stored) == {check: on(DAY, 14)}


def _items(pins: Pins, token: str) -> list[FacturaRequest]:
    got = listed(pins, token)
    assert got.status_code == 200, got.text
    return [FacturaRequest.model_validate(i) for i in got.json()["items"]]


def _ask(pins: Pins, order: UUID, check: UUID, by: UUID, minutes: int, **over: object) -> UUID:
    rid = uuid4()
    when = (dt.datetime.now(dt.UTC) - dt.timedelta(minutes=60 - minutes)).isoformat()
    answer = put(pins, rid, body(order, by, check_id=str(check), requested_at=when) | over)
    assert answer.status_code == 200, answer.text
    assert answer.json()["outcome"] == "applied"
    return rid


def _audits(pins: Pins, rid: UUID) -> object:
    return pins.one(
        "select count(*) from public.audit_log where entity_id = %s"
        " and action = 'factura_request.done'",
        (rid,),
    )


def test_four_asks_for_one_check_are_one_row_and_one_done_closes_them_all(pins: Pins) -> None:
    order, check = an_order(pins)
    waiter = pins.rig.person("waiter")
    late = _ask(pins, order, check, waiter, 3)
    first = _ask(pins, order, check, waiter, 0)  # asked first, arrived second
    others = [_ask(pins, order, check, waiter, m) for m in (1, 2)]
    s = pins.session()
    token = pins.staff_token(s)
    [lead] = _items(pins, token)
    assert lead.id == first and lead.repeat_ids == [*others, late]
    assert lead.data_differs is False and lead.total == 20000
    marked = done(pins, first, s)
    assert marked.status_code == 200, marked.text
    assert FacturaRequest.model_validate(marked.json()).repeat_ids == [*others, late]
    assert _items(pins, token) == []
    for rid in (first, *others, late):
        held = row(pins, rid)
        assert held is not None and held[4] is not None  # done
        assert _audits(pins, rid) == 1  # each with its own audit row, no personal data
    again = done(pins, first, s)
    assert again.status_code == 200 and again.json()["repeat_ids"] == []
    finished = listed(pins, token, status="done").json()["items"]
    assert sorted(i["id"] for i in finished) == sorted(str(x) for x in (first, *others, late))


def test_other_data_is_never_closed_unseen_and_a_repeat_of_one_made_is_not_pending(
    pins: Pins,
) -> None:
    order, check = an_order(pins)
    waiter = pins.rig.person("waiter")
    s = pins.session()
    token = pins.staff_token(s)
    first = _ask(pins, order, check, waiter, 0)
    other = _ask(pins, order, check, waiter, 5, rfc=OTHER_RFC)
    same = _ask(pins, order, check, waiter, 6)
    [lead] = _items(pins, token)
    assert (lead.id, lead.repeat_ids, lead.data_differs) == (first, [same], True)
    assert lead.rfc != OTHER_RFC  # the earliest's data wins
    marked = done(pins, first, s)
    assert marked.status_code == 200 and marked.json()["repeat_ids"] == [str(same)]
    [lead] = _items(pins, token)  # the other data is the check's row now
    assert (lead.id, lead.repeat_ids, lead.data_differs) == (other, [], True)
    held = row(pins, other)
    assert held is not None and held[4] is None and _audits(pins, other) == 0  # still pending
    assert done(pins, other, s).status_code == 200
    assert _items(pins, token) == []
    _ask(pins, order, check, waiter, 20)  # an offline tablet's, same data, after it was made
    assert _items(pins, token) == []
    again = _ask(pins, order, check, waiter, 21, email="otro@example.com")
    [lead] = _items(pins, token)
    assert (lead.id, lead.repeat_ids, lead.data_differs) == (again, [], True)


def test_a_request_with_more_data_than_the_row_is_never_closed_with_it(pins: Pins) -> None:
    order, check = an_order(pins)
    waiter = pins.rig.person("waiter")
    s = pins.session()
    token = pins.staff_token(s)
    bare = _ask(pins, order, check, waiter, 0, name=None, postal_code=None, tax_regime=None)
    fuller = _ask(pins, order, check, waiter, 1)  # gives the name, postal code and regime
    [lead] = _items(pins, token)
    assert (lead.id, lead.repeat_ids, lead.data_differs) == (bare, [], True)
    assert done(pins, bare, s).json()["repeat_ids"] == []
    [lead] = _items(pins, token)
    assert (lead.id, lead.data_differs) == (fuller, False)
    assert lead.postal_code is not None


def test_every_check_is_reached_past_checks_that_fold_to_nothing(
    pins: Pins, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(factura_requests, "_CHECK_BATCH", 2)
    order, _ = an_order(pins)
    waiter = pins.rig.person("waiter")
    s = pins.session()
    token = pins.staff_token(s)
    for minute in (0, 2, 4):  # three checks whose only pending request repeats a made factura
        made_check = uuid4()
        made = _ask(pins, order, made_check, waiter, minute)
        assert done(pins, made, s).status_code == 200
        _ask(pins, order, made_check, waiter, minute + 1)
    first = _ask(pins, order, uuid4(), waiter, 10)
    second = _ask(pins, order, uuid4(), waiter, 11)
    assert [i.id for i in _items(pins, token)] == [first, second]
    page = listed(pins, token, limit="1").json()
    assert [i["id"] for i in page["items"]] == [str(first)] and page["next_cursor"]
    rest = listed(pins, token, limit="1", cursor=page["next_cursor"]).json()
    assert [i["id"] for i in rest["items"]] == [str(second)] and rest["next_cursor"] is None


def test_a_flood_of_one_check_is_read_in_bounds_and_a_cut_page_reads_on(
    pins: Pins, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(factura_requests, "_MAX_ALONG", 2)
    monkeypatch.setattr(factura_requests, "_CHECK_BATCH", 1)
    monkeypatch.setattr(factura_requests, "_MAX_BATCHES", 1)
    order, _ = an_order(pins)
    waiter = pins.rig.person("waiter")
    s = pins.session()
    token = pins.staff_token(s)
    flooded = uuid4()
    lead = _ask(pins, order, flooded, waiter, 0)
    repeats = [_ask(pins, order, flooded, waiter, m) for m in (1, 2, 3)]
    made = uuid4()  # a check whose only pending request repeats a factura already made
    assert done(pins, _ask(pins, order, made, waiter, 4), s).status_code == 200
    _ask(pins, order, made, waiter, 5)
    last = _ask(pins, order, uuid4(), waiter, 6)
    # limit 1: batches of 2 checks, one batch per call
    page = listed(pins, token, limit="1").json()
    [row] = page["items"]
    assert row["id"] == str(lead) and row["repeat_ids"] == [str(repeats[0])]  # 2 read of 4
    assert page["next_cursor"]  # the made check folded to nothing: a short page that reads on
    rest = listed(pins, token, limit="1", cursor=page["next_cursor"]).json()
    assert [i["id"] for i in rest["items"]] == [str(last)] and rest["next_cursor"] is None


def test_copies_of_a_made_factura_never_keep_a_real_request_out_of_caja(
    pins: Pins, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(factura_requests, "_MAX_ALONG", 2)
    order, check = an_order(pins)
    waiter = pins.rig.person("waiter")
    s = pins.session()
    token = pins.staff_token(s)
    fake = {"rfc": "XAXX010101000", "email": "copia@example.com"}
    lead = _ask(pins, order, check, waiter, 0, **fake)
    for minute in (1, 2, 3, 4):  # the same fake data, dated before the guest's
        _ask(pins, order, check, waiter, minute, **fake)
    guest = _ask(pins, order, check, waiter, 10)
    assert done(pins, lead, s).status_code == 200  # the row and 2 copies; 2 copies stay pending
    [row] = _items(pins, token)
    assert (row.id, row.rfc) == (guest, body(order, waiter)["rfc"])  # the guest's, not lost


def test_the_sql_filter_is_never_looser_and_copies_it_keeps_never_hide_a_request(
    pins: Pins, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(factura_requests, "_MAX_ALONG", 2)
    order, check = an_order(pins)
    waiter = pins.rig.person("waiter")
    s = pins.session()
    token = pins.staff_token(s)
    fake = {"rfc": "XAXX010101000", "email": "copia@example.com", "name": "Juan Perez"}
    made = _ask(pins, order, check, waiter, 0, **fake)
    assert done(pins, made, s).status_code == 200
    # a case pair the fold tells apart (Python: "İ".lower() is "i̇"): listed, never filtered out
    dotted = _ask(pins, order, check, waiter, 1, **(fake | {"name": "İuan Perez"}))
    [row] = _items(pins, token)
    assert row.id == dotted
    assert done(pins, dotted, s).status_code == 200
    # copies the fold hides but the SQL keeps (a no-break space): they fill the read, and the
    # check still gets a row, so a Hecha clears them and the guest's request comes up
    for minute in (2, 3):
        _ask(pins, order, check, waiter, minute, **(fake | {"name": "Juan\u00a0Perez"}))
    guest = _ask(pins, order, check, waiter, 10)
    [row] = _items(pins, token)
    assert row.data_differs is True and row.id != guest
    assert done(pins, row.id, s).status_code == 200
    [row] = _items(pins, token)
    assert row.id == guest


def test_the_pending_rows_page_by_their_check(pins: Pins) -> None:
    order, check = an_order(pins)
    other_check = uuid4()  # a check the server does not know: a row of its own all the same
    waiter = pins.rig.person("waiter")
    a = _ask(pins, order, check, waiter, 0)
    _ask(pins, order, check, waiter, 2)
    b = _ask(pins, order, other_check, waiter, 1)
    token = pins.staff_token(pins.session())
    page = listed(pins, token, limit="1").json()
    assert [i["id"] for i in page["items"]] == [str(a)] and page["next_cursor"]
    rest = listed(pins, token, limit="1", cursor=page["next_cursor"]).json()
    assert [i["id"] for i in rest["items"]] == [str(b)] and rest["next_cursor"] is None
    # a cursor whose time has no zone is a bad cursor (422), never a 500
    naive = base64.urlsafe_b64encode(f"2027-01-01T10:00:00|{a}".encode()).decode().rstrip("=")
    bad = listed(pins, token, cursor=naive)
    assert bad.status_code == 422, bad.text
