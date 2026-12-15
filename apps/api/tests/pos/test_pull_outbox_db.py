"""#879: a pull reports the device's outbox (contract section 9) and the server keeps the latest
per device, for the guest checkout's freshness gate. A pull that does not say leaves the device
without a count, so an older app is never fresh."""

from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from push_rig import Rig
from route_rig import Clock, auth, client, give_token

pytestmark = pytest.mark.db

OLDEST = "2026-12-03T09:00:00-06:00"


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def api(db_url: str, clock: Clock) -> Iterator[TestClient]:
    with client(db_url, clock) as c:
        yield c


def _cursor(api: TestClient, token: str, location: UUID) -> str:
    answer = api.get("/v1/pos/snapshot", params={"location_id": str(location)}, headers=auth(token))
    assert answer.status_code == 200, answer.text
    return str(answer.json()["cursor"])


def _pull(api: TestClient, token: str, location: UUID, cursor: str, **extra: str) -> int:
    query = {"location_id": str(location), "cursor": cursor, **extra}
    return api.get("/v1/pos/sync/pull", params=query, headers=auth(token)).status_code


def test_the_latest_outbox_of_each_device_is_kept(rig: Rig, api: TestClient, db_url: str) -> None:
    a, b = rig.device(), rig.device()
    token_a, token_b = give_token(rig, a), give_token(rig, b)
    cursor = _cursor(api, token_a, rig.here)

    def kept(device: UUID) -> tuple[Any, ...]:
        with psycopg.connect(db_url) as c:
            c.execute("set role service_role")
            row = c.execute(
                """select outbox_count, outbox_oldest_at is not null, outbox_reported_at is not null
                   from public.pos_device where id = %s""",
                (device,),
            ).fetchone()
        assert row is not None
        return tuple(row)

    assert kept(a) == (None, False, False)  # never pulled
    assert _pull(api, token_a, rig.here, cursor, outbox_count="3", outbox_oldest_at=OLDEST) == 200
    assert kept(a) == (3, True, True)
    assert kept(b) == (None, False, False)  # another device's own
    assert _pull(api, token_a, rig.here, cursor, outbox_count="0") == 200
    assert kept(a) == (0, False, True)  # the latest replaces it, the oldest goes with it
    assert _pull(api, token_a, rig.here, cursor) == 200
    assert kept(a) == (None, False, True)  # an app that does not say is never fresh
    assert _pull(api, token_b, rig.here, cursor, outbox_count="1", outbox_oldest_at=OLDEST) == 200
    assert kept(b) == (1, True, True) and kept(a) == (None, False, True)
