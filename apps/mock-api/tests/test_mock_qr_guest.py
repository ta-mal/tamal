"""#870: the guest's side of pay at the table on the mock (contract section 9): the bill, a
checkout, and the payment the server records."""

import secrets
from uuid import UUID, uuid4

from qr_rig import bill, client, keys, open_table, push, settle, start, stored, text

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.qr_pay import GuestBill, GuestCheckout, GuestCheckoutStarted
from tamal_mock_api import demo
from tamal_mock_api.routes_qr_pay import DEMO_TABLE_TOKEN, EMPTY_TABLE_TOKEN
from tamal_mock_api.state import QR_ACTOR, QR_DEVICE, STATE

STAFF_KEYS = {"by", "created_by", "assigned_to", "opened_by", "device_id", "note", "reference"}


def test_the_demo_tables_bill_shows_no_staff_notes_or_devices() -> None:
    answer = bill(DEMO_TABLE_TOKEN)
    assert answer.status_code == 200, answer.text
    shown = GuestBill.model_validate(answer.json())
    # Other tests may open later orders on the demo's table: the bill is the latest opened.
    here = [o for o in STATE.open_orders() if o.table_id == demo.OPEN_ORDER.table_id]
    order = max(here, key=lambda o: (o.opened_at, o.id))
    assert shown.state.value == "open" and shown.total == order.totals.total
    assert shown.due == order.totals.due and len(shown.checks) == len(order.checks)
    assert [line.name for line in shown.lines] == [x.name for x in order.lines if x.void is None]
    assert keys(answer.json()) & STAFF_KEYS == set()
    for person in demo.POS_STAFF:
        assert person.display_name not in answer.text
        assert str(person.id) not in answer.text
    assert str(demo.DEVICE) not in answer.text and str(demo.DEVICE_2) not in answer.text


def test_a_table_with_nothing_open_says_so() -> None:
    shown = GuestBill.model_validate(bill(EMPTY_TABLE_TOKEN).json())
    assert shown.state.value == "none" and shown.checks == [] and shown.lines == []


def test_an_unknown_and_a_malformed_token_get_the_same_answer() -> None:
    unknown = bill(secrets.token_urlsafe(16))
    malformed = bill("not a token")
    missing = client.get("/v1/guest/bill")
    for answer in (unknown, malformed, missing):
        assert answer.status_code == 401
        assert answer.json()["error"]["code"] == "table_token_invalid"
        assert answer.json()["error"]["message_es"] == "Este código ya no es válido."
    assert unknown.json() == malformed.json() == missing.json()


def test_a_note_and_a_voided_line_never_reach_the_guest() -> None:
    order, token = open_table()
    voided = order.lines[0].model_copy(
        update={
            "void": p.LineVoid(
                at=order.opened_at, by=demo.BETO, reason_code="error", was_prepared=False
            ),
        }
    )
    extra = order.lines[0].model_copy(update={"id": uuid4(), "note": "alergia"})
    push(compute_order(order.model_copy(update={"lines": [voided, extra]})))
    answer = bill(token)
    assert "alergia" not in answer.text and "para Ana" not in answer.text
    assert len(answer.json()["lines"]) == 1


def test_the_guest_pays_the_due_and_picks_only_the_tip() -> None:
    order, token = open_table()
    check = GuestBill.model_validate(bill(token).json()).checks[0]
    assert check.can_pay and check.max_tip == order.totals.total * 30 // 100
    assert all(option.amount <= check.max_tip for option in check.tip_options)
    started = start(token, order.checks[0].id, tip=check.max_tip + 1)
    assert started.status_code == 422, started.text
    key = str(uuid4())
    started = start(token, order.checks[0].id, tip=1000, key=key)
    assert started.status_code == 201, started.text
    assert started.headers["cache-control"] == "no-store"
    answer = GuestCheckoutStarted.model_validate(started.json())
    assert answer.checkout.amount == order.totals.due and answer.checkout.tip == 1000
    assert answer.checkout.state.value == "open" and answer.checkout.checkout_url
    assert start(token, order.checks[0].id, tip=1000, key=key).json() == started.json()
    again = start(token, order.checks[0].id)
    assert (again.status_code, again.json()["error"]["code"]) == (409, "checkout_active")
    blocked = GuestBill.model_validate(bill(token).json()).checks[0]
    assert (blocked.can_pay, blocked.cannot_pay) == (False, "checkout_active")
    (event,) = [e for e in stored(order.id).events if e.kind.value == "qr_checkout_started"]
    assert (event.by, event.device_id) == (QR_ACTOR, QR_DEVICE)
    assert event.data["checkout_id"] == str(answer.checkout.id)
    assert event.data["amount"] == order.totals.due and event.data["tip"] == 1000


def test_a_check_of_another_table_or_order_is_not_found() -> None:
    order, token = open_table()
    _, other = open_table()
    for check_id in (order.checks[0].id, uuid4()):
        answer = start(other, check_id)
        assert (answer.status_code, answer.json()["error"]["code"]) == (404, "not_found")
    assert start(token, order.checks[0].id).status_code == 201


def test_only_the_payer_reads_the_receipt() -> None:
    order, token = open_table()
    _, other = open_table()
    answer = GuestCheckoutStarted.model_validate(start(token, order.checks[0].id).json())
    path = f"/v1/guest/checkouts/{answer.checkout.id}"
    own = {"Tamal-Table-Token": token, "Tamal-Receipt-Key": answer.receipt_key}
    assert client.get(path, headers=own).status_code == 200
    wrong_key = {**own, "Tamal-Receipt-Key": secrets.token_urlsafe(16)}
    wrong_table = {**own, "Tamal-Table-Token": other}
    for headers in (wrong_key, wrong_table):
        refused = client.get(path, headers=headers)
        assert (refused.status_code, refused.json()["error"]["code"]) == (404, "not_found")


def test_a_captured_checkout_is_one_payment_however_often_it_is_told() -> None:
    order, token = open_table()
    answer = GuestCheckoutStarted.model_validate(start(token, order.checks[0].id, tip=500).json())
    for _ in range(3):  # a repeated webhook unions to the same fact
        assert settle(str(answer.checkout.id), "captured").status_code == 200
    merged = stored(order.id)
    (payment,) = merged.payments
    assert payment.method is p.PaymentMethod.qr and payment.amount == order.totals.due
    assert (payment.tip, payment.created_by, payment.device_id) == (500, QR_ACTOR, QR_DEVICE)
    assert payment.shift_id in {s.id for s in STATE.open_shifts()}
    assert merged.checks[0].status is p.CheckStatus.paid and merged.flags == []
    ended = [e for e in merged.events if e.kind.value == "qr_checkout_ended"]
    assert len(ended) == 1 and ended[0].data["outcome"] == "captured"
    own = {"Tamal-Table-Token": token, "Tamal-Receipt-Key": answer.receipt_key}
    read = GuestCheckout.model_validate(
        client.get(f"/v1/guest/checkouts/{answer.checkout.id}", headers=own).json()
    )
    assert read.state.value == "captured" and read.receipt is not None
    assert read.receipt.amount == order.totals.due
    paid = GuestBill.model_validate(bill(token).json()).checks[0]
    assert (paid.can_pay, paid.cannot_pay, paid.due) == (False, "nothing_due", 0)
    assert "qr" not in text(bill(token).json())  # other payers show only as paid


def test_a_tablet_that_had_not_seen_the_payment_does_not_drop_it() -> None:
    order, token = open_table()
    answer = GuestCheckoutStarted.model_validate(start(token, order.checks[0].id).json())
    settle(str(answer.checkout.id), "captured")
    later = order.lines[0].model_copy(update={"id": uuid4()})
    push(compute_order(order.model_copy(update={"lines": [*order.lines, later]})))
    merged = stored(order.id)
    assert [x.method for x in merged.payments] == [p.PaymentMethod.qr]
    assert merged.totals.due == later.amounts.net > 0  # the waiter charges the rest


def test_a_tablet_pushing_back_what_it_pulled_raises_no_flag() -> None:
    """A device pushes whole documents, so the server's QR facts come back with its own."""
    order, token = open_table()
    answer = GuestCheckoutStarted.model_validate(start(token, order.checks[0].id).json())
    for step in ("started", "captured"):
        if step == "captured":
            settle(str(answer.checkout.id), "captured")
        pulled = stored(order.id)
        later = order.lines[0].model_copy(update={"id": uuid4()})
        pushed = push(compute_order(pulled.model_copy(update={"lines": [*pulled.lines, later]})))
        assert [r.flags for r in pushed.results] == [[]], step
        assert stored(order.id).flags == [], step


def test_a_cashier_and_a_guest_both_charging_is_flagged_never_refused() -> None:
    order, token = open_table()
    answer = GuestCheckoutStarted.model_validate(start(token, order.checks[0].id).json())
    cash = p.Payment(
        id=uuid4(),
        check_id=order.checks[0].id,
        shift_id=demo.SHIFT,
        method=p.PaymentMethod.card,
        amount=order.totals.total,
        created_at=order.updated_at,
        created_by=demo.BETO,
        device_id=demo.DEVICE_2,
    )
    push(compute_order(order.model_copy(update={"payments": [cash]})))
    settle(str(answer.checkout.id), "captured")
    merged = stored(order.id)
    assert len(merged.payments) == 2 and merged.totals.due == -order.totals.total
    assert p.SyncFlag.sync_conflict in merged.flags


def test_an_expired_checkout_frees_the_check() -> None:
    order, token = open_table()
    answer = GuestCheckoutStarted.model_validate(start(token, order.checks[0].id).json())
    assert settle(str(answer.checkout.id), "expired").status_code == 200
    ended = [e for e in stored(order.id).events if e.kind.value == "qr_checkout_ended"]
    assert [e.data["outcome"] for e in ended] == ["expired"]
    assert GuestBill.model_validate(bill(token).json()).checks[0].can_pay


def test_a_check_takes_three_starts_in_half_an_hour() -> None:
    order, token = open_table()
    for _ in range(3):
        started = GuestCheckoutStarted.model_validate(start(token, order.checks[0].id).json())
        settle(str(started.checkout.id), "cancelled")
    refused = start(token, order.checks[0].id)
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "too_many_checkouts")
    shown = GuestBill.model_validate(bill(token).json()).checks[0]
    assert shown.cannot_pay is not None and shown.cannot_pay.value == "too_many_checkouts"


def test_a_split_check_is_paid_on_its_own() -> None:
    order, token = open_table(checks=2)
    shown = GuestBill.model_validate(bill(token).json())
    assert {line.check_id for line in shown.lines} == {c.id for c in order.checks}
    first = GuestCheckoutStarted.model_validate(start(token, order.checks[0].id).json())
    assert start(token, order.checks[1].id).status_code == 201
    settle(str(first.checkout.id), "captured")
    checks = {c.id: c for c in GuestBill.model_validate(bill(token).json()).checks}
    assert checks[order.checks[0].id].due == 0 and checks[order.checks[1].id].due > 0


def test_pay_at_table_off_blocks_every_check() -> None:
    order, token = open_table()
    off = client.patch(f"/v1/locations/{demo.LOC}/payment-account", json={"qr_pay_enabled": False})
    try:
        assert off.status_code == 200, off.text
        shown = GuestBill.model_validate(bill(token).json()).checks[0]
        assert shown.cannot_pay is not None and shown.cannot_pay.value == "disabled"
        refused = start(token, order.checks[0].id)
        assert (refused.status_code, refused.json()["error"]["code"]) == (409, "qr_pay_disabled")
    finally:
        client.patch(f"/v1/locations/{demo.LOC}/payment-account", json={"qr_pay_enabled": True})


def test_a_device_with_unsent_changes_closes_the_gate() -> None:
    order, token = open_table()
    pull = {"location_id": str(demo.LOC), "cursor": "0"}
    dirty = {**pull, "outbox_count": "2", "outbox_oldest_at": "2026-12-14T14:00:00-06:00"}
    assert client.get("/v1/pos/sync/pull", params=dirty).status_code == 200
    try:
        shown = GuestBill.model_validate(bill(token).json())
        assert not shown.fresh and shown.checks[0].cannot_pay is not None
        assert shown.checks[0].cannot_pay.value == "stale"
        refused = start(token, order.checks[0].id)
        assert (refused.status_code, refused.json()["error"]["code"]) == (409, "bill_stale")
    finally:
        client.get("/v1/pos/sync/pull", params={**pull, "outbox_count": "0"})
    assert GuestBill.model_validate(bill(token).json()).fresh
    bad = client.get("/v1/pos/sync/pull", params={**pull, "outbox_count": "-1"})
    assert bad.status_code == 422


def test_the_snapshot_names_the_system_actor_and_device() -> None:
    settings = client.get("/v1/pos/snapshot", params={"location_id": str(demo.LOC)}).json()
    assert settings["settings"]["qr_pay_enabled"] is True
    assert UUID(settings["settings"]["qr_system_actor_id"]) == QR_ACTOR
    assert UUID(settings["settings"]["qr_system_device_id"]) == QR_DEVICE
