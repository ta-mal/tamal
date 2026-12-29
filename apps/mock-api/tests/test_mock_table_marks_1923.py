"""#1923 (contract v0.258.0, proposed, recommended default "apartar-mesa"): a free table held for a
reservation, taken off, out of service and back, from a POS device; who may; the clocks decide in
any order of arrival; and a sale on a held table is stored with no flag."""

import datetime as dt
import itertools
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.identity import PairResponse
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, PushResponse, as_json
from tamal_contracts.table_marks import TableMarks
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.devices import ALWAYS_PAIRS, proof_keys
from tamal_mock_api.state import STATE

client = TestClient(app)
# The demo's last table: no demo order sits there, and each test puts it back as it found it.
TABLE = demo.TABLES[-1]
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _tablet() -> tuple[PairResponse, dict[UUID, bytes]]:
    paired = client.post(
        "/v1/devices/pair",
        json={
            "code": ALWAYS_PAIRS,
            "device_id": str(uuid4()),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": "r" * 42 + "w",
        },
    )
    assert paired.status_code == 201, paired.text
    pairing = PairResponse.model_validate(paired.json())
    return pairing, proof_keys(pin.unb64(pairing.verifier_key_b64))


def _session(tablet: tuple[PairResponse, dict[UUID, bytes]], who: UUID) -> dict[str, Any]:
    pairing, keys = tablet
    started = dt.datetime.now(dt.UTC) - dt.timedelta(hours=1)
    session_id = uuid4()
    proof = pin.prove(keys[who], pin.session_message(session_id, who, pairing.device.id, started))
    return {
        "id": str(session_id),
        "staff_id": str(who),
        "device_id": str(pairing.device.id),
        "started_at": started.isoformat(),
        "proof": proof,
    }


def _put(
    tablet: tuple[PairResponse, dict[UUID, bytes]],
    who: UUID,
    at: dt.datetime,
    table: UUID = TABLE.id,
    **change: Any,
) -> Any:
    return client.put(
        f"/v1/pos/tables/{table}/marks",
        json={"changed_at": at.isoformat(), "pin_session": _session(tablet, who), **change},
        headers={"Authorization": f"Bearer {tablet[0].device_token}"},
    )


def _restore() -> None:
    STATE.tables_changed.pop(TABLE.id, None)


def _pulled(tablet: tuple[PairResponse, dict[UUID, bytes]], cursor: str) -> list[Any]:
    page = client.get(
        "/v1/pos/sync/pull",
        params={"location_id": str(demo.LOC), "cursor": cursor},
        headers={"Authorization": f"Bearer {tablet[0].device_token}"},
    )
    assert page.status_code == 200, page.text
    return [t for t in page.json()["changes"]["tables"]["upserts"] if t["id"] == str(TABLE.id)]


def test_a_waiter_holds_a_table_and_takes_the_hold_off_and_the_pull_carries_it() -> None:
    tablet = _tablet()
    now = dt.datetime.now(dt.UTC)
    cursor = str(STATE.seq)
    try:
        held = _put(tablet, demo.ANA, now, kind="hold", on=True, held_for="21:00", name=" García ")
        assert held.status_code == 200, held.text
        answer = TableMarks.model_validate(held.json())
        assert answer.applied and answer.hold is not None
        assert (answer.hold.held, answer.hold.held_for, answer.hold.name) == (
            True,
            "21:00",
            "García",
        )
        assert answer.hold.by == demo.ANA
        [pulled] = _pulled(tablet, cursor)
        assert pulled["hold"]["held_for"] == "21:00"
        off = _put(tablet, demo.ANA, now + dt.timedelta(seconds=5), kind="hold", on=False)
        assert TableMarks.model_validate(off.json()).hold.held is False  # type: ignore[union-attr]
        snap = client.get(
            "/v1/pos/snapshot",
            params={"location_id": str(demo.LOC)},
            headers={"Authorization": f"Bearer {tablet[0].device_token}"},
        )
        [table] = [t for t in snap.json()["tables"] if t["id"] == str(TABLE.id)]
        assert table["hold"]["held"] is False and table["hold"]["name"] is None
    finally:
        _restore()


def test_a_manager_puts_a_table_out_of_service_and_back() -> None:
    tablet = _tablet()
    now = dt.datetime.now(dt.UTC)
    try:
        out = _put(tablet, demo.MARISOL, now, kind="out_of_service", on=True)
        assert out.status_code == 200, out.text
        assert TableMarks.model_validate(out.json()).service.out_of_service  # type: ignore[union-attr]
        back = _put(
            tablet, demo.MARISOL, now + dt.timedelta(seconds=1), kind="out_of_service", on=False
        )
        assert not TableMarks.model_validate(back.json()).service.out_of_service  # type: ignore[union-attr]
    finally:
        _restore()


def test_a_waiter_may_not_put_a_table_out_of_service_or_back() -> None:
    tablet = _tablet()
    now = dt.datetime.now(dt.UTC)
    try:
        refused = _put(tablet, demo.ANA, now, kind="out_of_service", on=True)
        assert refused.status_code == 403, refused.text
        assert STATE.tables()[-1].service is None
        _put(tablet, demo.MARISOL, now, kind="out_of_service", on=True)
        again = _put(
            tablet, demo.ANA, now + dt.timedelta(seconds=1), kind="out_of_service", on=False
        )
        assert again.status_code == 403, again.text
        assert STATE.tables()[-1].service.out_of_service  # type: ignore[union-attr]
    finally:
        _restore()


def test_another_tablets_session_or_a_clock_ahead_is_refused() -> None:
    tablet, other = _tablet(), _tablet()
    now = dt.datetime.now(dt.UTC)
    try:
        foreign = client.put(
            f"/v1/pos/tables/{TABLE.id}/marks",
            json={
                "kind": "hold",
                "on": True,
                "changed_at": now.isoformat(),
                "pin_session": _session(other, demo.ANA),
            },
            headers={"Authorization": f"Bearer {tablet[0].device_token}"},
        )
        assert foreign.status_code == 403, foreign.text
        ahead = _put(tablet, demo.ANA, now + dt.timedelta(minutes=10), kind="hold", on=True)
        assert ahead.status_code in (403, 422), ahead.text
        missing = _put(tablet, demo.ANA, now, table=uuid4(), kind="hold", on=True)
        assert missing.status_code == 404, missing.text
        assert STATE.tables()[-1].hold is None
    finally:
        _restore()


def test_holds_from_several_tablets_end_the_same_in_every_order() -> None:
    tablet = _tablet()
    base = dt.datetime.now(dt.UTC) - dt.timedelta(minutes=30)
    marks: list[tuple[dt.datetime, dict[str, Any]]] = [
        (base, {"kind": "hold", "on": True, "held_for": "20:30", "name": "Ruiz"}),
        (base + dt.timedelta(minutes=1), {"kind": "hold", "on": False}),
        (
            base + dt.timedelta(minutes=2),
            {"kind": "hold", "on": True, "held_for": "21:00", "name": "García"},
        ),
    ]
    try:
        for order in itertools.permutations(marks):
            _restore()
            for at, change in order:
                assert _put(tablet, demo.ANA, at, **change).status_code == 200
            hold = STATE.tables()[-1].hold
            assert hold is not None and (hold.held, hold.name) == (True, "García"), order
    finally:
        _restore()


def test_an_older_change_answers_what_stands() -> None:
    tablet = _tablet()
    now = dt.datetime.now(dt.UTC)
    try:
        _put(tablet, demo.ANA, now, kind="hold", on=True, held_for="21:00", name="García")
        late = _put(tablet, demo.ANA, now - dt.timedelta(minutes=1), kind="hold", on=False)
        answer = TableMarks.model_validate(late.json())
        assert not answer.applied
        assert answer.hold is not None and answer.hold.name == "García"
    finally:
        _restore()


def _order_on(table_id: UUID) -> p.Order:
    """An order opened on the table with one dish not sent yet, by the demo tablet."""
    dish = demo.MENU_ITEMS[0]
    check_id = uuid4()
    opened = dt.datetime.now(dt.UTC) - dt.timedelta(minutes=1)
    line = p.OrderLine(
        id=uuid4(),
        menu_item_id=dish.id,
        name=dish.name,
        qty=Decimal("1"),
        price=dish.price,
        tax_rate=dish.tax_rate,
        check_id=check_id,
        created_at=opened,
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="M-1923",
            channel=p.OrderChannel.dine_in,
            status=p.OrderStatus.open,
            table_id=table_id,
            table_label=TABLE.label,
            opened_at=opened,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=opened,
            checks=[p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[line],
            totals=ZERO,
        )
    )


def _push(order: p.Order) -> PushResponse:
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
    return PushResponse.model_validate(answer.json())


def test_a_sale_on_a_held_or_out_of_service_table_is_stored_with_no_flag() -> None:
    """Seating a held table always works: the push of its order is never refused or flagged for
    the hold (the tablet takes the hold off with its own change)."""
    tablet = _tablet()
    now = dt.datetime.now(dt.UTC)
    order = _order_on(TABLE.id)
    try:
        _put(tablet, demo.MARISOL, now, kind="hold", on=True, held_for="21:00")
        _put(tablet, demo.MARISOL, now, kind="out_of_service", on=True)
        [result] = _push(order).results
        assert result.outcome.value in ("applied", "merged"), result
        stored = STATE.orders[order.id][1]
        assert stored.flags == [], stored.flags
        assert stored.table_id == TABLE.id
    finally:
        STATE.orders.pop(order.id, None)
        _restore()
