"""#1904 (proposed, v0.240.0, "nota-factura") in the mock: a waiter's tablet saves a factura request
(`PUT /v1/pos/factura-requests/{id}`), a manager reads the pending ones in Caja and marks each done.
The server never refuses a well-formed body: it stores it and flags it. Personal data (RFC, email)
is never echoed by an acknowledgement or an error. Fake RFCs only."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.factura import FacturaFlag, FacturaRequest, FacturaRequestAck
from tamal_contracts.identity import PairResponse, StaffSession
from tamal_contracts.sync import PosSnapshot
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
LOC = str(demo.LOC)
LIST = "/v1/factura-requests"
NOW = dt.datetime.now(dt.UTC)


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _pin_token(who: UUID) -> str:
    """Pair a tablet of its own, type the person's PIN on it, trade the session for a token."""
    return _session(who)[2]


def _session(who: UUID, location: str = LOC) -> tuple[dict[str, str], p.PinSession, str]:
    """A tablet of its own (at `location`), the person's PIN session on it: the device's headers,
    the session and its token."""
    made = client.post(
        "/v1/devices/pairing-codes", json={"location_id": location, "device_name": "Caja"}
    )
    assert made.status_code == 201, made.text
    paired = client.post(
        "/v1/devices/pair",
        json={
            "code": made.json()["code"],
            "device_id": str(uuid4()),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": "r" * 42 + "w",
        },
    )
    assert paired.status_code == 201, paired.text
    pairing = PairResponse.model_validate(paired.json())
    device = _bearer(pairing.device_token)
    snap = PosSnapshot.model_validate(
        client.get("/v1/pos/snapshot", params={"location_id": location}, headers=device).json()
    )
    verifier = next(s.pin for s in snap.staff if s.id == who)
    assert verifier is not None
    key = pin.check_pin(verifier, pin.unb64(pairing.verifier_key_b64), demo.PINS[who])
    assert key is not None
    session_id, when = uuid4(), dt.datetime.now(dt.UTC)
    session = p.PinSession(
        id=session_id,
        staff_id=who,
        device_id=pairing.device.id,
        started_at=when,
        proof=pin.prove(key, pin.session_message(session_id, who, pairing.device.id, when)),
    )
    started = client.post(
        "/v1/pos/sessions",
        content=session.model_dump_json(),
        headers=device | {"content-type": "application/json"},
    )
    assert started.status_code == 201, started.text
    return device, session, StaffSession.model_validate(started.json()).token


def _done(rid: UUID, device: dict[str, str], session: p.PinSession) -> Any:
    return client.post(
        f"/v1/pos/factura-requests/{rid}/done",
        json={"pin_session": session.model_dump(mode="json")},
        headers=device,
    )


def _body(**changes: object) -> dict[str, object]:
    return {
        "order_id": str(uuid4()),
        "rfc": "TACO900101AB1",
        "email": "ana@correo.example",
        "requested_at": NOW.isoformat(),
        "requested_by": str(demo.ANA),
    } | changes


def _put(request_id: UUID, body: dict[str, object]) -> Any:
    return client.put(f"/v1/pos/factura-requests/{request_id}", json=body)


def _pending(token: str = "mock-manager") -> list[FacturaRequest]:
    answer = client.get(LIST, params={"limit": 200}, headers=_bearer(token))
    assert answer.status_code == 200, answer.text
    return [FacturaRequest.model_validate(x) for x in answer.json()["items"]]


def test_a_new_id_is_applied_and_the_answer_holds_no_personal_data() -> None:
    rid = uuid4()
    answer = _put(rid, _body())
    assert answer.status_code == 200, answer.text
    ack = FacturaRequestAck.model_validate(answer.json())
    assert (ack.id, ack.outcome, ack.flags) == (rid, "applied", [FacturaFlag.order_unknown])
    assert "TACO900101AB1" not in answer.text and "correo.example" not in answer.text


def test_the_same_id_again_is_unchanged_even_with_another_body() -> None:
    rid = uuid4()
    first = _body()
    assert _put(rid, first).json()["outcome"] == "applied"
    again = _put(rid, _body(rfc="XAXX010101000", email="otro@correo.example"))
    assert again.status_code == 200
    assert again.json()["outcome"] == "unchanged"
    kept = next(x for x in _pending() if x.id == rid)
    assert (kept.rfc, kept.email, kept.order_id) == (
        "TACO900101AB1",
        "ana@correo.example",
        UUID(str(first["order_id"])),
    )


def test_a_bad_rfc_email_or_postal_code_is_stored_and_flagged_not_refused() -> None:
    rid = uuid4()
    answer = _put(rid, _body(rfc="NOPE", email="nope", postal_code="12"))
    assert answer.status_code == 200, answer.text
    assert set(answer.json()["flags"]) == {"rfc_invalid", "email_invalid", "postal_code_invalid",
                                           "order_unknown"}  # fmt: skip
    assert answer.json()["outcome"] == "applied"
    assert next(x for x in _pending() if x.id == rid).rfc == "NOPE"


def test_a_good_request_for_a_known_order_has_no_flags_and_the_orders_facts() -> None:
    known = next(o for _, o in STATE.orders.values() if o.location_id == demo.LOC)
    rid = uuid4()
    answer = _put(
        rid,
        _body(order_id=str(known.id), check_id=str(known.checks[0].id), postal_code="44100"),
    )
    assert answer.json()["flags"] == []
    row = next(x for x in _pending() if x.id == rid)
    assert (row.folio, row.table_label) == (known.folio, known.table_label)
    assert row.total == known.checks[0].totals.total
    without_check = uuid4()
    _put(without_check, _body(order_id=str(known.id)))
    assert next(x for x in _pending() if x.id == without_check).total == known.totals.total


def test_an_unknown_order_leaves_its_facts_empty() -> None:
    rid = uuid4()
    _put(rid, _body())
    row = next(x for x in _pending() if x.id == rid)
    assert (row.folio, row.table_label, row.total) == (None, None, None)
    assert FacturaFlag.order_unknown in row.flags
    assert row.location_id == demo.LOC


def test_a_waiter_a_cashier_and_support_may_not_read_the_list() -> None:
    tokens = [f"mock-{r}" for r in ("waiter", "cashier", "support", "kitchen")]
    tokens += [_pin_token(demo.ANA), _pin_token(demo.BETO)]
    for token in tokens:
        assert client.get(LIST, headers=_bearer(token)).status_code == 403, token


def test_a_waiters_and_a_cashiers_session_may_not_mark_done() -> None:
    rid = uuid4()
    _put(rid, _body())
    for who in (demo.ANA, demo.BETO):
        device, session, _ = _session(who)
        done = _done(rid, device, session)
        assert done.status_code == 403, who
        assert "TACO900101AB1" not in done.text
    assert any(x.id == rid for x in _pending())  # still pending


def test_a_session_of_another_device_or_with_a_bad_proof_may_not_mark_done() -> None:
    rid = uuid4()
    _put(rid, _body())
    device, _, _ = _session(demo.MARISOL)
    _, elsewhere, _ = _session(demo.MARISOL)  # typed on another tablet
    assert _done(rid, device, elsewhere).status_code == 403
    _, mine, _ = _session(demo.MARISOL)
    forged = mine.model_copy(update={"started_at": mine.started_at - dt.timedelta(seconds=1)})
    other_device, _, _ = _session(demo.MARISOL)
    assert _done(rid, other_device, forged).status_code == 403
    assert any(x.id == rid for x in _pending())


def test_an_id_held_at_another_location_is_unchanged_and_says_nothing_of_it() -> None:
    from tamal_mock_api import routes_factura as rf

    rid = uuid4()
    _put(rid, _body())
    mine = next(s.row for s in rf._REQUESTS.values() if s.row.id == rid)
    elsewhere = uuid4()
    other = mine.model_copy(update={"id": elsewhere, "location_id": uuid4()})
    flagged = [FacturaFlag.rfc_invalid, FacturaFlag.order_unknown]
    rf._REQUESTS[elsewhere] = rf._Stored(other, flagged)
    try:
        answer = _put(elsewhere, _body())
    finally:
        del rf._REQUESTS[elsewhere]
    assert answer.status_code == 200, answer.text
    ack = FacturaRequestAck.model_validate(answer.json())
    assert (ack.outcome, ack.flags) == ("unchanged", [])


def test_a_person_who_does_not_work_at_the_tablets_location_may_not_mark_done() -> None:
    """Marisol works at the demo location only: on a tablet of another one she is a 403."""
    elsewhere = str(uuid4())
    device, session, _ = _session(demo.MARISOL, elsewhere)
    rid = uuid4()
    assert (
        client.put(f"/v1/pos/factura-requests/{rid}", json=_body(), headers=device).status_code
        == 200
    )
    done = _done(rid, device, session)
    assert done.status_code == 403, done.text


def test_a_managers_pin_session_and_the_owner_read_the_list() -> None:
    rid = uuid4()
    _put(rid, _body())
    for token in (_pin_token(demo.MARISOL), "mock-owner", "mock-admin", "mock-manager"):
        assert any(x.id == rid for x in _pending(token)), token


def test_done_is_idempotent_and_leaves_the_pending_list() -> None:
    rid = uuid4()
    _put(rid, _body())
    device, session, _ = _session(demo.MARISOL)
    first = _done(rid, device, session)
    assert first.status_code == 200, first.text
    row = FacturaRequest.model_validate(first.json())
    assert row.status.value == "done" and row.done_at is not None
    assert row.done_by_name == "Marisol"
    again = _done(rid, device, session)
    assert again.status_code == 200
    assert FacturaRequest.model_validate(again.json()).done_at == row.done_at
    assert not any(x.id == rid for x in _pending())
    done_list = client.get(
        LIST, params={"status": "done", "limit": 200}, headers=_bearer("mock-manager")
    )
    assert any(x["id"] == str(rid) for x in done_list.json()["items"])


def test_an_accounts_token_is_not_a_devices_so_done_needs_the_tablet() -> None:
    rid = uuid4()
    _put(rid, _body())
    _, session, _ = _session(demo.MARISOL)
    answer = client.post(
        f"/v1/pos/factura-requests/{rid}/done",
        json={"pin_session": session.model_dump(mode="json")},
        headers=_bearer("mock-manager"),
    )
    assert answer.status_code == 403, answer.text  # not this device's session
    assert any(x.id == rid for x in _pending())


def test_an_unknown_id_is_404() -> None:
    device, session, _ = _session(demo.MARISOL)
    answer = _done(uuid4(), device, session)
    assert answer.status_code == 404
    assert answer.json()["error"]["code"] == "not_found"


def test_the_list_is_oldest_first() -> None:
    early, late = uuid4(), uuid4()
    _put(late, _body(requested_at=(NOW + dt.timedelta(minutes=2)).isoformat()))
    _put(early, _body(requested_at=(NOW - dt.timedelta(days=400)).isoformat()))
    ids = [x.id for x in _pending()]
    assert ids.index(early) < ids.index(late)


def test_a_422_never_contains_the_rfc_or_the_email_sent() -> None:
    rfc, email = "ZZZZ900101AB1" + "Q" * 20, "secreto@correo.example" + "x" * 300
    answer = _put(uuid4(), _body(rfc=rfc, email=email))
    assert answer.status_code == 422
    assert "ZZZZ9001" not in answer.text and "secreto" not in answer.text
    wrong_type = _put(uuid4(), _body(rfc=["ZZZZ900101AB1"], email={"a": "secreto@correo.example"}))
    assert wrong_type.status_code == 422
    assert "ZZZZ9001" not in wrong_type.text and "secreto" not in wrong_type.text
    extra = _put(uuid4(), _body(nombre="Ana Secreta"))
    assert extra.status_code == 422
    assert "Secreta" not in extra.text


def test_a_request_that_came_before_its_order_shows_the_table_once_the_order_is_there() -> None:
    """The facts are looked up when the list is read, as the real API does."""
    known = next(o for _, o in STATE.orders.values() if o.location_id == demo.LOC)
    later = known.model_copy(update={"id": uuid4(), "folio": "Z-0099", "table_label": "T9"})
    rid = uuid4()
    asked = _put(rid, _body(order_id=str(later.id)))
    assert asked.json()["flags"] == ["order_unknown"]
    before = next(x for x in _pending() if x.id == rid)
    assert (before.folio, before.total) == (None, None)
    assert FacturaFlag.order_unknown in before.flags
    STATE.orders[later.id] = (0, later)
    try:
        after = next(x for x in _pending() if x.id == rid)
    finally:
        del STATE.orders[later.id]
    assert (after.folio, after.table_label) == ("Z-0099", "T9")
    assert after.total == later.totals.total
    assert FacturaFlag.order_unknown not in after.flags
    assert _put(rid, _body(order_id=str(later.id))).json()["outcome"] == "unchanged"


def test_a_check_that_is_not_the_orders_shows_no_total() -> None:
    known = next(o for _, o in STATE.orders.values() if o.location_id == demo.LOC)
    rid = uuid4()
    _put(rid, _body(order_id=str(known.id), check_id=str(uuid4())))
    row = next(x for x in _pending() if x.id == rid)
    assert row.folio == known.folio and row.total is None


def test_the_list_holds_only_the_locations_the_caller_may_see() -> None:
    from tamal_mock_api import routes_factura as rf

    rid, elsewhere = uuid4(), uuid4()
    _put(rid, _body())
    mine = next(s.row for s in rf._REQUESTS.values() if s.row.id == rid)
    rf._REQUESTS[elsewhere] = rf._Stored(
        mine.model_copy(update={"id": elsewhere, "location_id": uuid4()}), []
    )
    try:
        manager = {x.id for x in _pending("mock-manager")}
        owner = {x.id for x in _pending("mock-owner")}
    finally:
        del rf._REQUESTS[elsewhere]
    assert rid in manager and elsewhere not in manager
    assert rid in owner and elsewhere in owner
