"""TM-905: the one-time pay link of a check on the mock (contract section 9; decided by ERMO
2026-12-17): the tablet asks for it when it prints the pre-check, the guest pays with it."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

import pytest
from qr_rig import client, new_order, open_table, push, settle

from tamal_contracts.qr_pay import (
    PAY_LINK_HEADER,
    PAY_LINK_TTL,
    CheckPayLink,
    GuestBill,
    GuestCheckoutStarted,
    pay_link_token,
)
from tamal_mock_api import routes_qr_pay
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE


def issue(order_id: UUID, check_id: UUID) -> Any:
    return client.post(f"/v1/pos/orders/{order_id}/checks/{check_id}/pay-link")


def made(order_id: UUID, check_id: UUID) -> tuple[CheckPayLink, str]:
    answer = issue(order_id, check_id)
    assert answer.status_code == 201, answer.text
    link = CheckPayLink.model_validate(answer.json())
    token = pay_link_token(link.url)
    assert token is not None
    return link, token


def by_link(token: str) -> dict[str, str]:
    return {PAY_LINK_HEADER: token}


def link_bill(token: str) -> Any:
    return client.get("/v1/guest/bill", headers=by_link(token))


def link_start(token: str, check_id: UUID, key: str | None = None) -> Any:
    return client.post(
        "/v1/guest/checkouts",
        json={"check_id": str(check_id), "tip": 0},
        headers={**by_link(token), "Idempotency-Key": key or str(uuid4())},
    )


def test_the_server_makes_a_link_for_a_check_from_its_own_net_due() -> None:
    order, _ = open_table()
    check = order.checks[0]
    answer = issue(order.id, check.id)
    assert answer.status_code == 201, answer.text
    assert answer.headers["cache-control"] == "no-store"
    link = CheckPayLink.model_validate(answer.json())
    assert link.url.startswith("https://tamal.app/p#") and "?" not in link.url
    assert link.order_id == order.id and link.check_id == check.id
    assert link.amount == order.totals.due  # the server's number: the tablet sent none
    assert link.expires_at - link.created_at == PAY_LINK_TTL


def test_the_link_reads_only_its_check_and_no_table_secret_is_involved() -> None:
    order, table_token = open_table(checks=2)
    first, second = order.checks
    _, token = made(order.id, first.id)
    shown = GuestBill.model_validate(link_bill(token).json())
    assert [c.id for c in shown.checks] == [first.id]
    assert shown.total == first.totals.total
    assert all(line.check_id == first.id for line in shown.lines)
    # A link is not a table token and a table token is not a link.
    assert client.get("/v1/guest/bill", headers={"Tamal-Table-Token": token}).status_code == 401
    assert link_bill(table_token).status_code == 401
    # It cannot pay another check of the table.
    assert link_start(token, second.id).status_code == 404


def test_a_link_pays_once_and_a_retry_of_the_same_ask_gets_the_same_answer() -> None:
    order, _ = open_table()
    check = order.checks[0]
    link, token = made(order.id, check.id)
    key = str(uuid4())
    first = link_start(token, check.id, key)
    assert first.status_code == 201, first.text
    started = GuestCheckoutStarted.model_validate(first.json())
    assert started.checkout.amount == link.amount
    assert link_start(token, check.id, key).json() == first.json()  # a retry
    spent = link_start(token, check.id)  # a second ask
    assert spent.status_code == 401
    assert spent.json()["error"]["code"] == "table_token_invalid"
    assert link_bill(token).status_code == 200  # the page still follows its checkout
    settle(str(started.checkout.id), "captured")
    assert link_start(token, check.id).status_code == 401


def test_a_new_link_for_the_check_ends_the_earlier_one() -> None:
    order, _ = open_table()
    check = order.checks[0]
    _, old = made(order.id, check.id)
    _, new = made(order.id, check.id)
    assert old != new
    assert link_bill(old).status_code == 401 and link_start(old, check.id).status_code == 401
    assert link_bill(new).status_code == 200 and link_start(new, check.id).status_code == 201


def test_an_unknown_expired_or_malformed_link_gets_one_same_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    order, _ = open_table()
    check = order.checks[0]
    _, token = made(order.id, check.id)
    later = dt.datetime.now(dt.UTC) + PAY_LINK_TTL + dt.timedelta(seconds=1)
    monkeypatch.setattr(routes_qr_pay, "_now", lambda: later)
    expired = link_bill(token)
    unknown = link_bill("q2sVb0mEYp9xK3TzA1cHfQ")
    malformed = link_bill("not a token")
    for answer in (expired, unknown, malformed):
        assert answer.status_code == 401
        assert answer.json()["error"]["code"] == "table_token_invalid"
    assert expired.json() == unknown.json() == malformed.json()
    assert link_start(token, check.id).status_code == 401


def test_a_link_is_refused_where_nothing_can_be_paid(monkeypatch: pytest.MonkeyPatch) -> None:
    order, table_token = open_table()
    check = order.checks[0]
    assert issue(uuid4(), check.id).status_code == 404  # an order the server does not have
    assert issue(order.id, uuid4()).status_code == 404  # a check that is not on it
    monkeypatch.setattr(STATE, "qr_pay_enabled", False)
    off = issue(order.id, check.id)
    assert off.status_code == 409 and off.json()["error"]["code"] == "qr_pay_disabled"
    monkeypatch.setattr(STATE, "qr_pay_enabled", True)
    paid = client.post(
        "/v1/guest/checkouts",
        json={"check_id": str(check.id), "tip": 0},
        headers={"Tamal-Table-Token": table_token, "Idempotency-Key": str(uuid4())},
    ).json()
    settle(paid["checkout"]["id"], "captured")
    owed = issue(order.id, check.id)
    assert owed.status_code == 409 and owed.json()["error"]["code"] == "nothing_due"


def test_a_reprint_keeps_the_started_checkout_readable_through_its_old_link() -> None:
    order, _ = open_table()
    check = order.checks[0]
    _, first = made(order.id, check.id)
    started = GuestCheckoutStarted.model_validate(link_start(first, check.id).json())
    _, second = made(order.id, check.id)  # the waiter prints the pre-check again
    read = client.get(
        f"/v1/guest/checkouts/{started.checkout.id}",
        headers={**by_link(first), "Tamal-Receipt-Key": started.receipt_key},
    )
    assert read.status_code == 200, read.text  # the guest's page and receipt do not vanish
    assert link_start(first, check.id).status_code == 401  # and it starts nothing else
    # The older link, spent and replaced, is not given back when its checkout ends unpaid.
    settle(str(started.checkout.id), "cancelled")
    assert link_start(first, check.id).status_code == 401
    assert link_start(second, check.id).status_code == 201


def test_a_checkout_that_ends_unpaid_gives_the_link_back_and_a_payment_keeps_it_spent() -> None:
    order, _ = open_table()
    check = order.checks[0]
    _, token = made(order.id, check.id)
    for outcome in ("cancelled", "failed"):  # a check takes three starts in 30 minutes
        started = GuestCheckoutStarted.model_validate(link_start(token, check.id).json())
        assert link_start(token, check.id).status_code == 401  # in use
        settle(str(started.checkout.id), outcome)
        assert link_bill(token).status_code == 200
    last = link_start(token, check.id)
    assert last.status_code == 201, last.text  # two unpaid tries and it still works
    settle(str(GuestCheckoutStarted.model_validate(last.json()).checkout.id), "captured")
    assert link_start(token, check.id).status_code == 401  # paid: spent for good


def test_a_hold_that_ran_out_gives_the_link_back_at_the_very_next_start(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    order, _ = open_table()
    check = order.checks[0]
    _, token = made(order.id, check.id)
    assert link_start(token, check.id).status_code == 201
    assert link_start(token, check.id).status_code == 401  # held by its checkout
    later = dt.datetime.now(dt.UTC) + dt.timedelta(hours=1)  # past the 10-minute hold
    monkeypatch.setattr(routes_qr_pay, "_now", lambda: later)
    again = link_start(token, check.id)  # no bill read in between
    assert again.status_code == 201, again.text


def test_a_payment_that_lands_after_the_link_was_given_back_spends_it_again() -> None:
    order, _ = open_table()
    check = order.checks[0]
    _, token = made(order.id, check.id)
    first = GuestCheckoutStarted.model_validate(link_start(token, check.id).json())
    settle(str(first.checkout.id), "cancelled")  # the link comes back
    settle(str(first.checkout.id), "captured")  # then the provider says it was paid after all
    assert link_start(token, check.id).status_code == 401


def test_a_late_payment_keeps_the_link_spent_when_a_newer_checkout_ends_unpaid(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    order, _ = open_table()
    check = order.checks[0]
    _, token = made(order.id, check.id)
    a = GuestCheckoutStarted.model_validate(link_start(token, check.id).json())
    later = dt.datetime.now(dt.UTC) + dt.timedelta(hours=1)  # A's hold runs out
    monkeypatch.setattr(routes_qr_pay, "_now", lambda: later)
    b = GuestCheckoutStarted.model_validate(link_start(token, check.id).json())
    settle(str(a.checkout.id), "captured")  # A is paid after all, late
    settle(str(b.checkout.id), "failed")  # B ends unpaid: it must not give a paid link back
    assert link_start(token, check.id).status_code == 401  # one payment: spent for good


def test_a_late_payment_after_a_cancel_keeps_the_link_spent_when_the_retry_is_cancelled() -> None:
    order, _ = open_table()
    check = order.checks[0]
    _, token = made(order.id, check.id)
    a = GuestCheckoutStarted.model_validate(link_start(token, check.id).json())
    settle(str(a.checkout.id), "cancelled")  # the link comes back
    b = GuestCheckoutStarted.model_validate(link_start(token, check.id).json())
    settle(str(a.checkout.id), "captured")  # A is paid after all
    settle(str(b.checkout.id), "cancelled")
    assert link_start(token, check.id).status_code == 401


def test_both_credentials_at_once_get_the_one_same_401() -> None:
    order, table_token = open_table()
    _, token = made(order.id, order.checks[0].id)
    both = client.get(
        "/v1/guest/bill", headers={"Tamal-Table-Token": table_token, PAY_LINK_HEADER: token}
    )
    assert both.status_code == 401
    assert both.json()["error"]["code"] == "table_token_invalid"


def test_a_link_reads_its_own_order_even_when_a_newer_one_opens_on_the_table() -> None:
    order, _ = open_table()
    assert order.table_id is not None
    link, token = made(order.id, order.checks[0].id)
    newer = new_order(order.table_id)
    push(newer)
    shown = GuestBill.model_validate(link_bill(token).json())
    assert [c.id for c in shown.checks] == [order.checks[0].id] and shown.due == link.amount
    assert link_start(token, newer.checks[0].id).status_code == 404  # the other order's check
    assert link_start(token, order.checks[0].id).status_code == 201


def test_the_route_is_in_the_contract_for_devices_only() -> None:
    op = app.openapi()["paths"]["/v1/pos/orders/{order_id}/checks/{check_id}/pay-link"]["post"]
    assert op["operationId"] == "create_check_pay_link" and "requestBody" not in op
    assert {"201", "404", "409"} <= set(op["responses"])
    guest = app.openapi()["paths"]["/v1/guest/bill"]["get"]
    assert "parameters" not in guest  # credentials are security schemes, never parameters
    assert {"tableToken", "payLink"} <= {k for alt in guest.get("security", []) for k in alt}
    assert "payLink" in app.openapi()["components"]["securitySchemes"]
