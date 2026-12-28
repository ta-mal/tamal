"""#1904 (proposed, "nota-factura", contract v0.240.0) against the database.

A tablet saves a guest's request for a factura (`PUT /v1/pos/factura-requests/{id}`): added by id,
the first write wins, a bad RFC, email or postal code or an order the server does not know is
stored and flagged, never refused. A manager (`pos.reopen`), by PIN session or account, reads the
pending ones with the folio, table and total (`GET /v1/factura-requests`) and marks each done once
(`POST /v1/pos/factura-requests/{id}/done`, the device's token and the manager's PIN session).
A waiter or support gets `403`. The RFC and the email are never in the logs, in a `422`, or
anywhere the agent can reach.
"""

import datetime as dt
import logging
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pin_session_rig import Pins, account, pin_rig
from push_rig import Rig
from route_rig import auth, give_token, seal_pins, session

from tamal_contracts.factura import FacturaRequest, FacturaRequestAck

pytestmark = pytest.mark.db

RFC = "TACO900101AB1"
EMAIL = "privado.zorro@example.com"
ROOT = Path(__file__).parents[4]


def now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        try:
            yield p
        finally:
            with psycopg.connect(db_url, autocommit=True) as admin:
                admin.execute("set session_replication_role = replica")  # audit_log: append-only
                admin.execute(
                    "delete from public.audit_log where entity_type = 'pos_factura_request'"
                    " and entity_id in (select id from public.pos_factura_request"
                    "                   where tenant_id = %s)",
                    (rig.tenant,),
                )
                admin.execute(
                    "delete from public.pos_factura_request where tenant_id = %s", (rig.tenant,)
                )


def an_order(pins: Pins) -> tuple[UUID, UUID]:
    """An order of the tablet's location, T1, folio A-0012, $369.75; its one check is $200.00."""
    order, check = uuid4(), uuid4()
    rig = pins.rig
    rig.conn.execute(
        """insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel,
             table_label, opened_at, opened_by, assigned_to, device_id, client_updated_at,
             change_seq, total)
           values (%s, %s, %s, '2026-12-28', 'A-0012', 'dine_in', 'T1', now(), %s, %s, %s, now(),
                   1, 36975)""",
        (order, rig.tenant, rig.here, pins.manager, pins.manager, pins.tablet),
    )
    rig.conn.execute(
        """insert into public.pos_check (id, tenant_id, location_id, order_id, seq, total)
           values (%s, %s, %s, %s, 1, 20000)""",
        (check, rig.tenant, rig.here, order),
    )
    rig.conn.commit()
    return order, check


def body(order: UUID, by: UUID, **over: Any) -> dict[str, Any]:
    return {
        "order_id": str(order),
        "rfc": RFC,
        "email": EMAIL,
        "name": "Taquería Ejemplo",
        "postal_code": "06600",
        "tax_regime": "601",
        "requested_at": now().isoformat(),
        "requested_by": str(by),
    } | over


def put(pins: Pins, id: UUID, payload: dict[str, Any], token: str | None = None) -> Any:
    return pins.api.put(
        f"/v1/pos/factura-requests/{id}", json=payload, headers=auth(token or pins.token)
    )


def done(pins: Pins, id: UUID, s: Any, token: str | None = None) -> Any:
    return pins.api.post(
        f"/v1/pos/factura-requests/{id}/done",
        json={"pin_session": s.model_dump(mode="json", exclude={"flags"})},
        headers=auth(token or pins.token),
    )


def person_token(pins: Pins, role: str) -> tuple[Any, str]:
    """A person of this role at the tablet: their PIN session and its back-office token."""
    who = pins.rig.person(role)
    seal_pins(pins.rig)
    s = session(pins.rig, pins.tablet, who, now() - dt.timedelta(seconds=5))
    return s, pins.staff_token(s)


def listed(pins: Pins, token: str, **params: str) -> Any:
    return pins.api.get("/v1/factura-requests", params=params, headers=auth(token))


def row(pins: Pins, id: UUID) -> tuple[Any, ...] | None:
    got = pins.rig.conn.execute(
        "select rfc, email, location_id, flags, done_at, done_by from public.pos_factura_request"
        " where id = %s",
        (id,),
    ).fetchone()
    pins.rig.conn.commit()
    return got


def test_a_request_is_stored_once_and_the_same_id_again_rewrites_nothing(pins: Pins) -> None:
    order, _ = an_order(pins)
    id = uuid4()
    first = put(pins, id, body(order, pins.manager))
    assert first.status_code == 200, first.text
    ack = FacturaRequestAck.model_validate(first.json())
    assert (ack.id, ack.outcome, ack.flags) == (id, "applied", [])
    assert RFC not in first.text and EMAIL not in first.text
    again = put(pins, id, body(order, pins.manager, rfc="OTRO900101AB1", email="otro@example.com"))
    assert again.status_code == 200, again.text
    assert FacturaRequestAck.model_validate(again.json()).outcome == "unchanged"
    held = row(pins, id)
    assert held is not None and held[:2] == (RFC, EMAIL)


@pytest.mark.parametrize(
    ("over", "flags"),
    [
        ({"rfc": "ABC"}, ["rfc_invalid"]),
        ({"email": "no-es-un-correo"}, ["email_invalid"]),
        ({"postal_code": "123"}, ["postal_code_invalid"]),
        ({"rfc": "   ", "email": "\u0000"}, ["rfc_invalid", "email_invalid"]),
        ({"rfc": "taco900101ab1"}, []),  # the server upper-cases and trims, as the tablet does
    ],
)
def test_a_bad_value_is_stored_and_flagged_never_refused(
    pins: Pins, over: dict[str, str], flags: list[str]
) -> None:
    order, _ = an_order(pins)
    id = uuid4()
    answer = put(pins, id, body(order, pins.manager, **over))
    assert answer.status_code == 200, answer.text
    assert answer.json()["flags"] == flags and answer.json()["outcome"] == "applied"
    assert row(pins, id) is not None


def test_an_order_the_server_does_not_know_is_stored_and_flagged(pins: Pins) -> None:
    id = uuid4()
    answer = put(pins, id, body(uuid4(), pins.manager))
    assert answer.status_code == 200, answer.text
    assert answer.json()["flags"] == ["order_unknown"]
    assert row(pins, id) is not None


def test_another_places_order_is_an_order_the_server_does_not_know(pins: Pins) -> None:
    other = pins.rig.device(pins.rig.there)
    order, _ = an_order(pins)
    token = give_token(pins.rig, other)
    answer = put(pins, uuid4(), body(order, pins.manager), token)
    assert answer.status_code == 200, answer.text
    assert answer.json()["flags"] == ["order_unknown"]


def test_the_location_is_the_devices_own_whatever_the_body_says(pins: Pins) -> None:
    other = pins.rig.device(pins.rig.there)
    token = give_token(pins.rig, other)
    id = uuid4()
    answer = put(pins, id, body(uuid4(), pins.manager), token)
    assert answer.status_code == 200, answer.text
    held = row(pins, id)
    assert held is not None and held[2] == pins.rig.there


def test_an_id_held_for_another_place_is_unchanged_with_no_flags_and_nothing_of_it(
    pins: Pins, caplog: pytest.LogCaptureFixture
) -> None:
    other = pins.rig.device(pins.rig.there)
    token = give_token(pins.rig, other)
    id = uuid4()
    theirs = put(pins, id, body(uuid4(), pins.manager), token)  # unknown order: flagged
    assert theirs.status_code == 200 and theirs.json()["flags"] == ["order_unknown"]
    with caplog.at_level(logging.DEBUG):
        mine = put(pins, id, body(uuid4(), pins.manager, rfc="OTRO900101AB1"))
    assert mine.status_code == 200, mine.text
    ack = FacturaRequestAck.model_validate(mine.json())
    assert (ack.id, ack.outcome, ack.flags) == (id, "unchanged", [])
    held = row(pins, id)
    assert held is not None and held[0] == RFC and held[2] == pins.rig.there  # untouched
    assert "OTRO900101AB1" not in caplog.text and str(pins.rig.there) not in caplog.text


def test_a_token_that_is_not_a_tablets_is_refused(pins: Pins) -> None:
    order, _ = an_order(pins)
    answer = put(pins, uuid4(), body(order, pins.manager), "tamal_device_" + "x" * 43)
    assert answer.status_code == 401


def test_a_waiter_and_support_read_nothing_and_mark_nothing(pins: Pins) -> None:
    order, _ = an_order(pins)
    id = uuid4()
    assert put(pins, id, body(order, pins.manager)).status_code == 200
    for role in ("waiter", "cashier", "kitchen", "support"):
        s, token = person_token(pins, role)
        assert listed(pins, token).status_code == 403, role
        refused = done(pins, id, s)
        assert refused.status_code == 403, (role, refused.text)
    for role in ("waiter", "support"):
        with account(pins, role) as bearer:
            assert pins.api.get("/v1/factura-requests", headers=bearer).status_code == 403
    held = row(pins, id)
    assert held is not None and held[4] is None  # nobody marked it


def test_a_manager_by_pin_session_reads_the_list_and_marks_one_done_once(pins: Pins) -> None:
    order, check = an_order(pins)
    waiter = pins.rig.person("waiter")
    early, late = uuid4(), uuid4()
    assert put(pins, late, body(order, waiter, requested_at=now().isoformat())).status_code == 200
    older = (now() - dt.timedelta(minutes=30)).isoformat()
    asked = put(pins, early, body(order, waiter, check_id=str(check), requested_at=older))
    assert asked.status_code == 200, asked.text
    s = pins.session()
    token = pins.staff_token(s)
    got = listed(pins, token)
    assert got.status_code == 200, got.text
    items = [FacturaRequest.model_validate(i) for i in got.json()["items"]]
    assert [i.id for i in items] == [early, late]  # oldest first
    first = items[0]
    assert (first.folio, first.table_label, first.total) == ("A-0012", "T1", 20000)
    assert items[1].total == 36975 and first.check_id == check
    assert (first.rfc, first.email, first.status.value) == (RFC, EMAIL, "pending")
    assert first.requested_by_name == "Prueba" and first.flags == []
    page = listed(pins, token, limit="1")
    assert len(page.json()["items"]) == 1 and page.json()["next_cursor"]
    rest = listed(pins, token, limit="1", cursor=page.json()["next_cursor"])
    assert [i["id"] for i in rest.json()["items"]] == [str(late)]
    assert rest.json()["next_cursor"] is None

    marked = done(pins, early, s)
    assert marked.status_code == 200, marked.text
    out = FacturaRequest.model_validate(marked.json())
    assert out.status.value == "done" and out.done_at is not None and out.done_by_name == "Prueba"
    again = done(pins, early, s)
    assert again.status_code == 200 and again.json()["done_at"] == marked.json()["done_at"]
    audits = pins.one(
        "select count(*) from public.audit_log where entity_id = %s"
        " and action = 'factura_request.done'",
        (early,),
    )
    assert audits == 1
    pending = listed(pins, token).json()["items"]
    assert [i["id"] for i in pending] == [str(late)]
    finished = listed(pins, token, status="done").json()["items"]
    assert [i["id"] for i in finished] == [str(early)]


def test_a_manager_by_account_reads_too_and_another_locations_request_is_a_404(
    pins: Pins,
) -> None:
    order, _ = an_order(pins)
    id = uuid4()
    assert put(pins, id, body(order, pins.manager)).status_code == 200
    with account(pins, "manager") as bearer:
        got = pins.api.get("/v1/factura-requests", headers=bearer)
        assert got.status_code == 200 and [i["id"] for i in got.json()["items"]] == [str(id)]
    assert done(pins, uuid4(), pins.session()).status_code == 404
    held = row(pins, id)
    assert held is not None and held[4] is None


def at_the_other_place(pins: Pins, *, works_there: bool) -> tuple[Any, str]:
    """A manager's PIN session on a tablet of the other location, and that tablet's token."""
    other = pins.rig.device(pins.rig.there)
    token = give_token(pins.rig, other)
    who = pins.rig.person("manager", linked=False)
    if works_there:
        pins.rig.conn.execute(
            "insert into public.staff_location (tenant_id, staff_id, location_id)"
            " values (%s, %s, %s)",
            (pins.rig.tenant, who, pins.rig.there),
        )
        pins.rig.conn.commit()
    seal_pins(pins.rig)
    return session(pins.rig, other, who, now() - dt.timedelta(minutes=1)), token


def test_a_request_of_another_location_is_a_404_for_a_manager_who_works_there(pins: Pins) -> None:
    order, _ = an_order(pins)
    id = uuid4()
    assert put(pins, id, body(order, pins.manager)).status_code == 200
    theirs, token = at_the_other_place(pins, works_there=True)
    refused = done(pins, id, theirs, token)
    assert refused.status_code == 404, refused.text
    held = row(pins, id)
    assert held is not None and held[4] is None


def test_a_session_of_a_person_who_does_not_work_at_the_place_is_a_403(pins: Pins) -> None:
    order, _ = an_order(pins)
    id = uuid4()
    assert put(pins, id, body(order, pins.manager)).status_code == 200
    theirs, token = at_the_other_place(pins, works_there=False)
    refused = done(pins, id, theirs, token)
    assert refused.status_code == 403, refused.text
    held = row(pins, id)
    assert held is not None and held[4] is None


def test_a_check_that_is_not_the_orders_shows_no_total(pins: Pins) -> None:
    """A `check_id` the server cannot match to this order must not fall back to the order's total
    (the manager would read a number that is not the bill the guest asked about)."""
    order, check = an_order(pins)
    _, foreign = an_order(pins)  # a check of another order
    missing = uuid4()
    ids = {name: uuid4() for name in ("missing", "foreign", "right", "none")}
    for name, check_id in (("missing", missing), ("foreign", foreign), ("right", check)):
        assert (
            put(pins, ids[name], body(order, pins.manager, check_id=str(check_id))).status_code
            == 200
        )
    assert put(pins, ids["none"], body(order, pins.manager)).status_code == 200
    got = listed(pins, pins.staff_token(pins.session()), limit="10")
    by_id = {UUID(i["id"]): FacturaRequest.model_validate(i) for i in got.json()["items"]}
    assert by_id[ids["missing"]].total is None and by_id[ids["foreign"]].total is None
    assert by_id[ids["missing"]].folio == "A-0012" and by_id[ids["missing"]].table_label == "T1"
    assert by_id[ids["right"]].total == 20000 and by_id[ids["none"]].total == 36975


def test_a_session_of_another_tablet_does_not_mark_one_done(pins: Pins) -> None:
    order, _ = an_order(pins)
    id = uuid4()
    assert put(pins, id, body(order, pins.manager)).status_code == 200
    other = pins.rig.device()
    foreign = session(pins.rig, other, pins.manager, now() - dt.timedelta(minutes=1))
    assert done(pins, id, foreign).status_code == 403
    held = row(pins, id)
    assert held is not None and held[4] is None


def test_the_personal_data_is_never_in_the_logs_or_an_error(
    pins: Pins, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.NOTSET)
    logging.getLogger().setLevel(logging.NOTSET)
    order, _ = an_order(pins)
    id = uuid4()
    s = pins.session()
    token = pins.staff_token(s)
    assert put(pins, id, body(order, pins.manager)).status_code == 200
    assert (
        put(pins, uuid4(), body(uuid4(), pins.manager, rfc="mal", email="mal")).status_code == 200
    )
    assert listed(pins, token).status_code == 200
    assert done(pins, id, s).status_code == 200
    too_long = put(pins, uuid4(), body(order, pins.manager, rfc="TACO900101AB1" + "X" * 20))
    assert too_long.status_code == 422, too_long.text
    for text in (too_long.text, caplog.text):
        assert RFC not in text and EMAIL not in text and "TACO" not in text
        assert "privado.zorro" not in text
    longer = put(pins, uuid4(), body(order, pins.manager, email="a" * 300 + "@" + EMAIL))
    assert longer.status_code == 422 and EMAIL not in longer.text and "aaaa" not in longer.text
    assert RFC not in caplog.text and EMAIL not in caplog.text


def test_a_tablet_flushing_requests_does_not_use_up_the_managers_hecha(
    pins: Pins, monkeypatch: pytest.MonkeyPatch
) -> None:
    from mermia_api.v1 import pos_limits

    order, _ = an_order(pins)
    first = uuid4()
    assert put(pins, first, body(order, pins.manager)).status_code == 200
    s = pins.session()
    small = pos_limits.Limit("factura", most=2, window_s=600)
    monkeypatch.setitem(pos_limits._LIMITERS, "factura", pos_limits.DeviceLimiter(small))
    try:
        assert put(pins, uuid4(), body(order, pins.manager)).status_code == 200
        assert put(pins, uuid4(), body(order, pins.manager)).status_code == 200
        assert put(pins, uuid4(), body(order, pins.manager)).status_code == 429
        assert done(pins, first, s).status_code == 200  # its own budget
    finally:
        pos_limits.reset()


def test_a_database_error_is_logged_by_its_code_alone(
    pins: Pins, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A forced check violation: its message reads "Failing row contains (...)" with the RFC."""
    from mermia_api.v1 import factura_requests

    real = factura_requests._text
    monkeypatch.setattr(
        factura_requests, "_text", lambda v: "x" * 300 if v == "Taquería Ejemplo" else real(v)
    )
    caplog.set_level(logging.NOTSET)
    order, _ = an_order(pins)
    answered = put(pins, uuid4(), body(order, pins.manager))  # no exception reaches the server
    assert answered.status_code == 500, answered.text
    for text in (caplog.text, answered.text):
        assert RFC not in text and EMAIL not in text and "privado.zorro" not in text
        assert "Failing row" not in text and "Traceback" not in text
    assert "database error 23514" in caplog.text


@pytest.mark.parametrize("root", ["apps/api/src/mermia_api/agent", "packages/contracts/src"])
def test_nothing_the_agent_can_reach_names_a_factura_request(root: str) -> None:
    # `db/models.py` is generated from the schema (every table has its row model there) and no
    # agent tool, RPC or batch reads `PosFacturaRequestRow`: that is checked just below.
    generated = ROOT / "packages/contracts/src/mermia_contracts/db/models.py"
    seen = [
        str(p.relative_to(ROOT))
        for p in (ROOT / root).rglob("*")
        if p.is_file()
        and p != generated
        and p.suffix in {".py", ".json", ".md", ".txt", ".sql"}
        and any(
            word in p.read_text(errors="ignore").lower()
            for word in ("pos_factura_request", "factura")
        )
    ]
    assert seen == []
