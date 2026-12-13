"""TM-452: time a maximum-size push and over-cap pushes against a running API.

Run from the repo root (the Load test workflow runs it against staging):
  LOAD_DB_URL=... uv run python scripts/push_load.py <api base url> [orders per push ...]
With no sizes it times the maximum (200 orders, as many lines as fit under 1 MiB); with sizes,
one push of each (5 lines an order). Then 15 pushes of 10 orders at once, past the cap.
It creates (once) a tenant "Prueba de carga" with two locations and one open-price item, devices
with fresh tokens, and pushes documents built the way the POS tests build them. Nothing is cleaned
up: the tenant stays for the next measurement.
"""

import concurrent.futures as cf
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from typing import Any

sys.path[:0] = ["apps/api/tests/pos", "apps/api/tests", "packages/pos-core/tests"]

import psycopg  # noqa: E402
from push_rig import Rig  # noqa: E402
from route_rig import auth, give_token, push_body  # noqa: E402

from mermia_api.admin.onboard import onboard  # noqa: E402
from mermia_api.admin.spec import OnboardingSpec  # noqa: E402

MIB = 1024 * 1024
NAME = "Prueba de carga"


def setup(conn: psycopg.Connection[Any]) -> tuple[Any, Any, Any, Any]:
    row = conn.execute("select id from public.tenant where name = %s", (NAME,)).fetchone()
    if row is None:
        spec = OnboardingSpec.model_validate(
            {
                "tenant": {"name": NAME},
                "locations": [
                    {"name": "Carga A", "closed_days": []},
                    {"name": "Carga B", "closed_days": []},
                ],
                "users": [{"name": "Carga", "phone": "+52 55 0000 0452", "role": "owner"}],
            }
        )
        onboard(conn, spec, operator="tm452")
        conn.commit()
        row = conn.execute("select id from public.tenant where name = %s", (NAME,)).fetchone()
    assert row is not None
    tenant = row[0]
    here, there = [
        r[0]
        for r in conn.execute(
            "select id from public.location where tenant_id = %s order by name", (tenant,)
        )
    ]
    item = conn.execute(
        "select id from public.menu_item where tenant_id = %s", (tenant,)
    ).fetchone()
    if item is None:
        cat = conn.execute(
            "insert into public.menu_category (tenant_id, name, sort_order) values (%s, 'Carga', 1)"
            " returning id",
            (tenant,),
        ).fetchone()
        assert cat is not None
        item = conn.execute(
            """insert into public.menu_item (tenant_id, external_id, name, normalized_name,
                   category_id, kind, sort_order, open_price)
               values (%s, 'L001', 'Taco carga', 'taco carga', %s, 'dish', 1, true) returning id""",
            (tenant, cat[0]),
        ).fetchone()
        conn.commit()
    assert item is not None
    return tenant, here, there, item[0]


def biggest_body(rig: Rig, device: Any, waiter: Any) -> tuple[dict[str, Any], int, int]:
    """200 orders (the list limit) with as many lines each as keep the body under 1 MiB."""
    for lines in range(40, 0, -1):
        orders = []
        for _ in range(200):
            check = uuid.uuid4()
            orders.append(
                rig.order(
                    device,
                    waiter,
                    [rig.line(device, check, waiter) for _ in range(lines)],
                    check=check,
                )
            )
        body = push_body(device, rig.here, orders=orders)
        size = len(json.dumps(body).encode())
        if size <= MIB:
            return body, size, lines
    raise SystemExit("no body fits")


def small_body(rig: Rig, device: Any, waiter: Any, orders: int) -> dict[str, Any]:
    made = []
    for _ in range(orders):
        check = uuid.uuid4()
        lines = [rig.line(device, check, waiter) for _ in range(5)]
        made.append(rig.order(device, waiter, lines, check=check))
    return push_body(device, rig.here, orders=made)


def push(api: str, token: str, body: dict[str, Any]) -> tuple[int, float, str]:
    request = urllib.request.Request(
        f"{api}/v1/pos/sync/push",
        data=json.dumps(body).encode(),
        headers={**auth(token), "Content-Type": "application/json"},
    )
    started = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=60) as r:
            status, code = r.status, ""
    except urllib.error.HTTPError as e:
        status, code = e.code, json.loads(e.read() or b"{}").get("code", "")
    return status, time.monotonic() - started, code


def main() -> None:
    api = sys.argv[1].rstrip("/")
    db = os.environ["LOAD_DB_URL"]
    conn = psycopg.connect(db)
    tenant, here, there, item = setup(conn)
    rig = Rig(conn=conn, db_url=db, tenant=tenant, here=here, there=there, item=item)
    waiter = rig.person("waiter")
    print(f"tenant ready; api {api}")

    sizes = [int(a) for a in sys.argv[2:]]
    for i in range(len(sizes) or 3):
        device = rig.device()
        token = give_token(rig, device)
        if sizes:
            body = small_body(rig, device, waiter, sizes[i])
            size, lines = len(json.dumps(body).encode()), 5
        else:
            body, size, lines = biggest_body(rig, device, waiter)
        status, took, code = push(api, token, body)
        print(
            f"push {i + 1}: {status} {code} in {took:.2f}s"
            f" ({size} bytes, {len(body['orders'])} orders x {lines} lines)"
        )

    # Over the cap: 15 pushes at once from 15 devices of one location; past 10 connections, 503.
    jobs = []
    for _ in range(15):
        device = rig.device()
        token = give_token(rig, device)
        jobs.append((token, small_body(rig, device, waiter, 10)))
    with cf.ThreadPoolExecutor(15) as pool:
        results = list(pool.map(lambda j: push(api, *j), jobs))
    for status, took, code in sorted(results, key=lambda r: r[1]):
        print(f"concurrent: {status} {code} in {took:.2f}s")
    print(
        "statuses:",
        sorted({r[0] for r in results}),
        "any 500:",
        any(r[0] >= 500 and r[0] != 503 for r in results),
    )


if __name__ == "__main__":
    main()
