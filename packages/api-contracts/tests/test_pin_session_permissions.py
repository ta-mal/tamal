"""#593: a PIN session's permission list says only what the session can do.

A PIN session token reads (contract section 5.7): outside `/v1/pos/*` any write answers `403`. So
the list `GET /v1/me` and `StaffSession` give a PIN session holds no permission whose only use
there is a write, and an app that shows buttons by permission shows no edit button that answers
`403`. The POS permissions stay: the person sells, takes payments and runs the shift through the
device's own `/v1/pos/*` calls, which do not use this token.
"""

import json
from pathlib import Path

from tamal_contracts.permissions import (
    PIN_SESSION_EXCLUDED_PERMISSIONS,
    PIN_SESSION_HELD_WRITES,
    PIN_SESSION_WRITES,
    ROLE_PERMISSIONS,
    Permission,
    Role,
    permissions_of,
    pin_session_permissions,
)

OPENAPI = Path(__file__).parents[1] / "openapi" / "tamal.v1.json"

READS_TOO = {Permission.alerts_read, Permission.inventory_count}
"""Write operations whose permission also opens reads, kept for those: `alerts.read` (seeing the
alerts; `POST /v1/alerts/{id}/ack` needs an account) and `inventory.count` (`GET` the counts;
entering one needs an account)."""


def _operations(*, reads: bool) -> dict[str, Permission]:
    """Every operation outside `/v1/pos/*` that names a permission: the `GET`s, or the rest."""
    paths = json.loads(OPENAPI.read_text())["paths"]
    return {
        f"{method.upper()} {path}": Permission(op["x-permission"])
        for path, ops in paths.items()
        if not path.startswith("/v1/pos/")
        for method, op in ops.items()
        if (method == "get") == reads and "x-permission" in op
    }


def test_no_pin_session_lists_a_permission_that_only_writes() -> None:
    writes = _operations(reads=False)
    assert "PATCH /v1/menu/items/{id}" in writes  # the walk sees the menu writes
    # TM-2105: the writes a PIN session makes all the same (`PIN_SESSION_WRITES`)
    taken = {f"{method} {path}" for method, path in PIN_SESSION_WRITES}
    assert taken <= set(writes)
    for role in Role:
        listed = set(pin_session_permissions(role))
        offered = {
            op: p
            for op, p in writes.items()
            if p in listed and p not in READS_TOO and op not in taken
        }
        assert offered == {}, role


def test_every_read_needs_a_permission_the_list_still_names() -> None:
    """Holding back a write never hides a read: no `GET` needs a held write."""
    reads = _operations(reads=True)
    assert "GET /v1/inventory/counts" in reads
    hidden = {op: p for op, p in reads.items() if p in PIN_SESSION_HELD_WRITES}
    assert hidden == {}
    for p in READS_TOO:
        assert p in reads.values() and p not in PIN_SESSION_HELD_WRITES


def test_a_pin_session_keeps_the_pos_and_what_it_reads() -> None:
    pos = {p for p in Permission if p.value.startswith("pos.")}
    for role in Role:
        listed = set(pin_session_permissions(role))
        assert listed >= ROLE_PERMISSIONS[role] & pos, role
        reads = {p for p in ROLE_PERMISSIONS[role] if p.value.endswith(".read")}
        assert listed >= reads - PIN_SESSION_EXCLUDED_PERMISSIONS, role


def test_the_kitchen_and_the_manager_lose_their_back_office_writes() -> None:
    kitchen = set(pin_session_permissions(Role.kitchen))
    assert kitchen == {
        Permission.pos_kitchen,  # TM-1441: a cook's PIN opens Cocina and nothing that sells
        Permission.pos_sold_out,  # #1664: and marks a dish agotado, or back, from Cocina
        Permission.catalog_read,
        Permission.inventory_read,
        Permission.inventory_count,
    }
    manager = set(pin_session_permissions(Role.manager))
    assert Permission.catalog_write not in manager
    assert Permission.inventory_waste not in manager
    assert Permission.pos_void in manager and Permission.reports_read in manager
    assert pin_session_permissions(Role.waiter) == permissions_of(Role.waiter)
