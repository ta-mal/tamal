"""TM-162: `POST /v1/pos/sync/push` against the database, with a device token and the server
secret (contract 03 sections 2, 5 and 5.7)."""

import time
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient
from push_rig import Rig, at
from route_rig import Clock, auth, client, give_token, push_body, seal_pins, session

from mermia_api.pos import push_apply, push_store

pytestmark = pytest.mark.db

PUSH = "/v1/pos/sync/push"


@pytest.fixture
def api(db_url: str) -> Iterator[TestClient]:
    with client(db_url, Clock()) as c:
        yield c


def results(response: object) -> list[tuple[str, str, list[str]]]:
    assert response.status_code == 200, response.text  # type: ignore[attr-defined]
    return [
        (r["entity"], r["outcome"], r["flags"])
        for r in response.json()["results"]  # type: ignore[attr-defined]
    ]


def test_who_did_it_is_checked_with_the_server_secret(rig: Rig, api: TestClient) -> None:
    tablet = rig.device()
    token = give_token(rig, tablet)
    waiter, other = rig.person("waiter"), rig.person("waiter")
    seal_pins(rig)
    check_a, check_b = uuid4(), uuid4()
    proven = rig.order(tablet, waiter, [rig.line(tablet, check_a, waiter)], check=check_a)
    unproven = rig.order(tablet, other, [rig.line(tablet, check_b, other)], check=check_b)
    body = push_body(
        tablet, rig.here, orders=[proven, unproven], sessions=[session(rig, tablet, waiter, at(-1))]
    )
    answer = results(api.post(PUSH, json=body, headers=auth(token)))
    assert answer == [
        ("pin_session", "applied", []),
        ("order", "applied", []),
        ("order", "applied", ["identity_unverified"]),
    ]
    assert rig.stored(proven.id) is not None


def test_a_session_signed_with_another_devices_key_proves_nothing(
    rig: Rig, api: TestClient
) -> None:
    tablet, elsewhere = rig.device(), rig.device()
    token = give_token(rig, tablet)
    waiter = rig.person("waiter")
    seal_pins(rig)
    copied = session(rig, elsewhere, waiter, at(-1)).model_copy(update={"device_id": tablet})
    check = uuid4()
    order = rig.order(tablet, waiter, [rig.line(tablet, check, waiter)], check=check)
    answer = results(
        api.post(PUSH, json=push_body(tablet, rig.here, orders=[order], sessions=[copied]),
                 headers=auth(token))
    )  # fmt: skip
    assert answer[0] == ("pin_session", "applied", ["identity_unverified"])
    assert answer[1] == ("order", "applied", ["identity_unverified"])


def test_the_same_key_replays_and_other_documents_are_409(rig: Rig, api: TestClient) -> None:
    tablet = rig.device()
    token = give_token(rig, tablet)
    waiter = rig.person("waiter")
    seal_pins(rig)
    order = rig.order(tablet, waiter)
    first = api.post(
        PUSH, json=push_body(tablet, rig.here, orders=[order]), headers=auth(token, **KEY)
    )
    again = api.post(
        PUSH,
        json=push_body(tablet, rig.here, orders=[order], sent=at(9)),  # a new attempt
        headers=auth(token, **KEY),
    )
    assert again.status_code == 200
    assert again.json() == first.json()
    assert rig.count("select count(*) from public.pos_order where id = %s", order.id) == 1
    other = api.post(
        PUSH,
        json=push_body(tablet, rig.here, orders=[rig.order(tablet, waiter)]),
        headers=auth(token, **KEY),
    )
    assert other.status_code == 409
    assert other.json()["error"]["code"] == "idempotency_conflict"


KEY = {"Idempotency-Key": "push-route-test-key"}


def test_an_unpaired_device_is_401_device_revoked_and_nothing_is_stored(
    rig: Rig, api: TestClient
) -> None:
    tablet = rig.device()
    token = give_token(rig, tablet)
    waiter = rig.person("waiter")
    rig.conn.execute("update public.pos_device set revoked_at = now() where id = %s", (tablet,))
    rig.conn.commit()
    order = rig.order(tablet, waiter)
    answer = api.post(PUSH, json=push_body(tablet, rig.here, orders=[order]), headers=auth(token))
    assert answer.status_code == 401
    assert answer.json()["error"]["code"] == "device_revoked"
    assert rig.stored(order.id) is None


def test_an_old_app_still_pushes(rig: Rig, api: TestClient) -> None:
    tablet = rig.device()
    token = give_token(rig, tablet)
    order = rig.order(tablet, rig.person("waiter"))
    old = auth(token, **{"X-Tamal-App-Version": "0.0.1"})
    answer = api.post(PUSH, json=push_body(tablet, rig.here, orders=[order]), headers=old)
    assert [outcome for _, outcome, _ in results(answer)] == ["applied"]


def test_the_location_and_device_come_from_the_token_not_the_body(
    rig: Rig, api: TestClient
) -> None:
    there = rig.device(rig.there)
    token = give_token(rig, there)
    waiter = rig.person("waiter")
    order = rig.order(there, waiter)  # its location_id is here, the device's is there
    answer = api.post(PUSH, json=push_body(there, rig.here, orders=[order]), headers=auth(token))
    assert [(e, o) for e, o, _ in results(answer)] == [("order", "rejected")]
    assert answer.json()["results"][0]["code"] == "wrong_location"
    other_device = api.post(
        PUSH, json=push_body(rig.device(rig.there), rig.there, orders=[order]), headers=auth(token)
    )
    assert other_device.json()["results"][0]["code"] == "wrong_device"
    assert rig.stored(order.id) is None


def test_a_location_busy_past_the_lock_limit_is_503_with_retry_after(
    rig: Rig, api: TestClient, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    tablet = rig.device()
    token = give_token(rig, tablet)
    order = rig.order(tablet, rig.person("waiter"))
    monkeypatch.setattr(push_apply, "LOCK_TIMEOUT", "200ms")
    with psycopg.connect(db_url) as holder:
        holder.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))
        answer = api.post(
            PUSH, json=push_body(tablet, rig.here, orders=[order]), headers=auth(token)
        )
        holder.rollback()
    assert answer.status_code == 503
    assert answer.headers["Retry-After"].isdigit()
    assert answer.json()["error"]["code"] == "unavailable"
    assert rig.stored(order.id) is None


def test_a_push_past_its_time_cap_is_503_with_retry_after_and_stores_nothing(
    rig: Rig, api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """TM-294: the server ends a push that holds its location past `PUSH_TIMEOUT` (and its
    connection with it); the device gets the retryable answer, never a 500."""
    tablet = rig.device()
    token = give_token(rig, tablet)
    waiter = rig.person("waiter")
    orders = [rig.order(tablet, waiter) for _ in range(2)]
    monkeypatch.setattr(push_apply, "PUSH_TIMEOUT", "300ms")
    write_all = push_store.write_all

    def slow(
        conn: push_store.Conn, device_id: UUID, tenant_id: UUID, items: Any
    ) -> list[push_store.Written]:
        time.sleep(0.4 * len(items))  # TM-523: one call writes them all
        return write_all(conn, device_id, tenant_id, items)

    monkeypatch.setattr(push_store, "write_all", slow)
    answer = api.post(PUSH, json=push_body(tablet, rig.here, orders=orders), headers=auth(token))
    assert answer.status_code == 503, answer.text
    assert answer.headers["Retry-After"].isdigit()
    assert answer.json()["error"]["code"] == "unavailable"
    assert all(rig.stored(order.id) is None for order in orders)


def test_a_second_push_of_a_device_while_its_first_runs_is_503_at_once(
    rig: Rig, api: TestClient, db_url: str
) -> None:
    """TM-327: one push at a time per device."""
    tablet = rig.device()
    token = give_token(rig, tablet)
    order = rig.order(tablet, rig.person("waiter"))
    body = push_body(tablet, rig.here, orders=[order])
    with psycopg.connect(db_url) as first:
        push_store.begin(first, tablet, rig.token_hashes[tablet])  # still running
        started = time.monotonic()
        answer = api.post(PUSH, json=body, headers=auth(token))
        waited = time.monotonic() - started
        first.rollback()
    assert answer.status_code == 503, answer.text
    assert answer.headers["Retry-After"].isdigit()
    assert waited < 2, "not after the location's lock limit"
    assert rig.stored(order.id) is None
    assert api.post(PUSH, json=body, headers=auth(token)).status_code == 200
