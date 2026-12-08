"""TM-141: `app.pair_device` under parallel requests, on real connections (pgTAP runs in one
transaction and cannot show it).

- Two devices redeeming one code at once: exactly one pairs, the other is told the code is
  used. The two calls are made to contend for certain (the second is seen waiting on a lock
  before the first commits), so the test fails without the code row's lock.
- One address sending unknown codes in parallel: exactly five are counted (`invalid`), the rest
  wait, because the address is locked until each request commits (#272).
"""

import threading
import time
from collections.abc import Callable, Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import CENTRO, OWNER, TENANT, sha256

from mermia_api.v1.pos_device import new_device_token, new_pairing_token

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]


def in_parallel(n: int, db_url: str, run: Callable[[Conn, int], str]) -> list[str]:
    """`run` on n connections at once: each connects first, then all start together."""
    start = threading.Barrier(n)
    results: list[str] = []
    lock = threading.Lock()

    def one(i: int) -> None:
        with psycopg.connect(db_url) as conn:
            conn.execute("set role service_role")
            start.wait()
            outcome = run(conn, i)
            conn.commit()
        with lock:
            results.append(outcome)

    threads = [threading.Thread(target=one, args=(i,)) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    return sorted(results)


@pytest.fixture
def made(db_url: str) -> Iterator[dict[str, list[Any]]]:
    """What a test made: codes, devices and addresses, removed after it."""
    things: dict[str, list[Any]] = {"codes": [], "devices": [], "addresses": []}
    yield things
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute(
            "delete from public.device_pairing_code where code_hash = any(%s)", (things["codes"],)
        )
        admin.execute(
            "delete from public.audit_log where entity_id = any(%s)", (things["devices"],)
        )
        admin.execute("delete from public.pos_device where id = any(%s)", (things["devices"],))
        admin.execute(
            "delete from public.device_pairing_failure where address = any(%s)",
            (things["addresses"],),
        )


def _call_pair(conn: Conn, code: str, address: str, device: UUID) -> str:
    row = conn.execute(
        """select outcome from app.pair_device(%s, %s, %s, 'android', '1.0.0', %s, 1::smallint,
                                               'race', %s)""",
        (sha256(code), address, device, sha256(new_device_token()), sha256(str(device))),
    ).fetchone()
    assert row is not None
    return str(row[0])


def _waiting_on_a_lock(admin: Conn, pid: int) -> bool:
    """Polls until the backend `pid` waits on a lock (10 s at most)."""
    for _ in range(200):
        row = admin.execute(
            "select wait_event_type from pg_stat_activity where pid = %s", (pid,)
        ).fetchone()
        if row is not None and row[0] == "Lock":
            return True
        time.sleep(0.05)
    return False


def test_two_devices_redeeming_one_code_at_once_pair_exactly_one(
    db_url: str, made: dict[str, list[Any]]
) -> None:
    """Deterministic: the first redeem holds its transaction open until the second is seen
    waiting on a lock, then commits. With the code row locked (`for update`) the second re-reads
    it and is told `used`; without that lock it would read the code as unused and pair too."""
    code = new_pairing_token()
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute(
            """insert into public.device_pairing_code
                 (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
               values (%s, %s, %s, now() + interval '5 minutes', %s, 'Carrera')""",
            (TENANT, CENTRO, sha256(code), OWNER),
        )
        made["codes"].append(sha256(code))
        devices = [uuid4(), uuid4()]
        made["devices"].extend(devices)
        addresses = [uuid4().hex * 2 for _ in devices]
        made["addresses"].extend(addresses)

        with psycopg.connect(db_url) as first, psycopg.connect(db_url) as second:
            for conn in (first, second):
                conn.execute("set role service_role")
            second_pid = second.info.backend_pid
            assert _call_pair(first, code, addresses[0], devices[0]) == "paired"  # not committed

            outcome: list[str] = []

            def redeem_second() -> None:
                outcome.append(_call_pair(second, code, addresses[1], devices[1]))
                second.commit()

            thread = threading.Thread(target=redeem_second)
            thread.start()
            try:
                assert _waiting_on_a_lock(admin, second_pid), "the second redeem never waited"
            finally:
                first.commit()
                thread.join(timeout=30)
            assert not thread.is_alive()
    assert outcome == ["used"]


def test_one_address_counts_five_unknown_codes_in_parallel(
    db_url: str, made: dict[str, list[Any]]
) -> None:
    address = uuid4().hex * 2
    made["addresses"].append(address)
    outcomes = in_parallel(
        8, db_url, lambda conn, _: _call_pair(conn, new_pairing_token(), address, uuid4())
    )
    assert outcomes == ["invalid"] * 5 + ["wait"] * 3
