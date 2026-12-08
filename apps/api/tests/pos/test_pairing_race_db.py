"""TM-141: `app.pair_device` under parallel requests, on real connections (pgTAP runs in one
transaction and cannot show it).

- Two devices racing one code: exactly one pairs, the other is told the code is used.
- One address sending unknown codes in parallel: exactly five are counted (`invalid`), the rest
  wait, because the address is locked until each request commits (#272).
"""

import threading
from collections.abc import Callable, Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import CENTRO, OWNER, TENANT, sha256

from mermia_api.v1.pos_device import new_device_token, new_pairing_token

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]


def pair(db_url: str, code: str, address: str, device: UUID) -> str:
    with psycopg.connect(db_url) as conn:
        conn.execute("set role service_role")
        row = conn.execute(
            """select outcome from app.pair_device(%s, %s, %s, 'android', '1.0.0', %s, 1::smallint,
                                                   'race')""",
            (sha256(code), address, device, sha256(new_device_token())),
        ).fetchone()
        conn.commit()
    assert row is not None
    return str(row[0])


def in_parallel(n: int, run: Callable[[int], str]) -> list[str]:
    start = threading.Barrier(n)
    results: list[str] = []
    lock = threading.Lock()

    def one(i: int) -> None:
        start.wait()
        outcome = run(i)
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


def test_two_devices_racing_one_code_pair_exactly_one(
    db_url: str, made: dict[str, list[Any]]
) -> None:
    code = new_pairing_token()
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute(
            """insert into public.device_pairing_code
                 (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
               values (%s, %s, %s, now() + interval '5 minutes', %s, 'Carrera')""",
            (TENANT, CENTRO, sha256(code), OWNER),
        )
    made["codes"].append(sha256(code))
    devices = [uuid4() for _ in range(4)]
    made["devices"].extend(devices)
    addresses = [uuid4().hex * 2 for _ in devices]
    made["addresses"].extend(addresses)

    outcomes = in_parallel(4, lambda i: pair(db_url, code, addresses[i], devices[i]))
    assert outcomes == ["paired", "used", "used", "used"]


def test_one_address_counts_five_unknown_codes_in_parallel(
    db_url: str, made: dict[str, list[Any]]
) -> None:
    address = uuid4().hex * 2
    made["addresses"].append(address)
    outcomes = in_parallel(8, lambda _: pair(db_url, new_pairing_token(), address, uuid4()))
    assert outcomes == ["invalid"] * 5 + ["wait"] * 3
