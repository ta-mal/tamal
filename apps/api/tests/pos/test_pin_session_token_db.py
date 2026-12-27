"""#590: a PIN session's token where `userAuth` is asked (contract 03 sections 2 and 5.7).

`GET /v1/me` answers `session: "pin"`, the person (their staff id), the tablet and its location
alone, and the role's permissions less those that need an account; the database gets the same
(`app.has_permission`), so what needs an excluded permission is `403`. A PIN session reads: a
write is `403` before the database. Every call checks again: a token past its minutes or of a
session over 12 hours is `401 session_expired`, as is one whose person left; un-pairing the tablet
deletes its tokens, and one older than its latest pairing is unknown: `401 unauthenticated`.
Unknown PIN tokens from one address are limited like unknown device tokens (#335): `429` with
`Retry-After`, while a token the server gave (in this process or before it started) still works,
and tokens that ran out are not counted.
"""

import datetime as dt
import re
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID, uuid4

import pytest
from pin_session_rig import ME, Pins, error, manager_account, owner, pin_rig
from push_rig import Rig
from route_rig import auth

from mermia_api.main import app
from mermia_api.v1 import pin_tokens, pos_strangers
from tamal_contracts.identity import Me, SessionKind
from tamal_contracts.permissions import (
    PIN_SESSION_EXCLUDED_PERMISSIONS,
    Permission,
    Role,
    pin_session_permissions,
)
from tamal_contracts.sync import PosSnapshot

pytestmark = pytest.mark.db

MINUTE = dt.timedelta(minutes=1)
EXCLUDED = {p.value for p in PIN_SESSION_EXCLUDED_PERMISSIONS}


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        yield p


def stranger() -> str:
    return "tamal_pin_" + secrets.token_urlsafe(32)


def test_me_says_pin_the_person_the_tablet_and_its_location_alone(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    answer = pins.api.get(ME, headers=auth(token))
    assert answer.status_code == 200, answer.text
    me = Me.model_validate(answer.json())
    assert me.session is SessionKind.pin
    assert (me.user.id, me.user.name, me.user.email) == (pins.manager, "Prueba", None)
    assert (me.staff_id, me.device_id, me.role) == (pins.manager, pins.tablet, Role.manager)
    assert me.tenant.id == pins.rig.tenant
    assert me.permissions == pin_session_permissions(Role.manager)
    assert not me.all_locations
    assert [loc.id for loc in me.locations] == [pins.rig.here]


def test_every_back_office_read_answers_a_pin_session_within_the_contract(pins: Pins) -> None:
    """Every built `GET` outside `/v1/pos/*` takes a PIN token: it reads (`200`), is refused by
    permission (`403`), or finds nothing at a made-up id (`404`); never a `500` from a database
    reader that wants an account (`app.api_caller`). A route with an id in its path is reached
    only at a made-up id, so only its not-found branch runs here. `GET /v1/settings`, whose
    reader once wanted an account, must read (`200`)."""
    token = pins.staff_token(pins.session())
    paths = app.openapi()["paths"]
    reads = sorted(
        path
        for path, ops in paths.items()
        if "get" in ops and path.startswith("/v1/") and not path.startswith("/v1/pos/")
    )
    needs_place = {  # reads with a required `location_id` (stock, the ledger) get the session's own
        p
        for p in reads
        if any(
            q["name"] == "location_id" and q.get("required")
            for q in paths[p]["get"].get("parameters", [])
        )
    }
    assert "/v1/settings" in reads and "/v1/orders" in reads
    for path in reads:
        url = re.sub(r"\{[^}]+\}", str(uuid4()), path)
        params = {"location_id": str(pins.rig.here)} if path in needs_place else {}
        if path in (  # a range is required
            "/v1/finance/income-statement",
            "/v1/reports/dashboard",
            "/v1/reports/losses",
        ):
            params = {"start": "2026-12-01", "end": "2026-12-07"}
        if path == "/v1/reports/sales":  # #1757: a grouping is required; the day is the server's
            params = {"group_by": "staff"}
        answer = pins.api.get(url, params=params, headers=auth(token))
        assert answer.status_code in (200, 403, 404), (path, answer.status_code, answer.text)
        if paths[path]["get"].get("x-permission") in EXCLUDED:  # needs an account: never read
            assert error(answer) == (403, "forbidden"), (path, answer.status_code, answer.text)
    assert pins.api.get("/v1/settings", headers=auth(token)).status_code == 200


def test_the_tablet_lists_its_people_with_what_a_pin_session_holds(pins: Pins) -> None:
    """#648 (proposed): the people in a tablet's snapshot are in by PIN, so an offline tablet
    holds what a PIN session of their role holds: no `costing.read` or `purchasing.read` for the
    manager, and every POS permission."""
    answer = pins.api.get(
        "/v1/pos/snapshot", params={"location_id": str(pins.rig.here)}, headers=auth(pins.token)
    )
    assert answer.status_code == 200, answer.text
    snap = PosSnapshot.model_validate(answer.json())
    manager = next(s for s in snap.staff if s.id == pins.manager)
    assert manager.permissions == pin_session_permissions(Role.manager)
    assert not {Permission.costing_read, Permission.purchasing_read} & set(manager.permissions)
    assert {p for p in Permission if p.value.startswith("pos.")} <= set(manager.permissions)


def test_a_pin_session_reads_no_dish_cost_or_margin(pins: Pins) -> None:
    """#643 (proposed): every read that needs `costing.read` answers `403` to a manager's PIN
    session (dish costs and margins, recipes, prices, the stock ledger); the manager's own account
    still reads them. The walk above holds the same for every excluded permission."""
    token = pins.staff_token(pins.session())
    me = Me.model_validate(pins.api.get(ME, headers=auth(token)).json())
    assert Permission.costing_read not in me.permissions
    paths = app.openapi()["paths"]
    costing = sorted(
        p for p, ops in paths.items() if ops.get("get", {}).get("x-permission") == "costing.read"
    )
    assert {"/v1/costing/dishes", "/v1/costing/dishes/{menu_item_id}", "/v1/recipes"} <= set(
        costing
    ), costing
    assert {"/v1/inventory/movements", "/v1/ingredients/{id}/price-history"} <= set(costing)
    here = {"location_id": str(pins.rig.here)}
    with manager_account(pins) as bearer, priced_ingredient(pins) as ingredient:
        for path in costing:
            url = re.sub(r"\{[^}]+\}", str(uuid4()), path)
            refused = pins.api.get(url, params=here, headers=auth(token))
            assert error(refused) == (403, "forbidden"), (path, refused.text)
            if "{" not in path:  # the same manager with their account reads it
                read = pins.api.get(url, params=here, headers=bearer)
                assert read.status_code == 200, (path, read.text)
        # a read that only blanks its cost (the database's row-level security): null by PIN
        url = f"/v1/ingredients/{ingredient}"
        by_pin = pins.api.get(url, headers=auth(token))
        assert by_pin.status_code == 200, by_pin.text
        assert by_pin.json()["current_cost"] is None
        assert pins.api.get(url, headers=bearer).json()["current_cost"] == "0.02"


@contextmanager
def priced_ingredient(pins: Pins) -> Iterator[UUID]:
    """An ingredient of the rig's restaurant priced at $0.02 a gram, removed after."""
    ingredient, conn = uuid4(), pins.rig.conn
    conn.execute(
        "insert into public.ingredient (id, tenant_id, name, base_unit) values (%s, %s, %s, 'g')",
        (ingredient, pins.rig.tenant, f"Harina {ingredient}"),
    )
    conn.execute(
        """insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net,
                                                effective_from, source)
           values (%s, %s, '0.02', current_date - 1, 'manual')""",
        (pins.rig.tenant, ingredient),
    )
    conn.commit()
    try:
        yield ingredient
    finally:
        conn.execute("delete from public.ingredient_price where ingredient_id = %s", (ingredient,))
        conn.execute("delete from public.ingredient where id = %s", (ingredient,))
        conn.commit()


def test_a_pin_session_reads_the_back_office(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    assert pins.api.get("/v1/orders", headers=auth(token)).status_code == 200


def test_what_needs_an_account_is_forbidden(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    assert error(pins.api.get("/v1/devices", headers=auth(token))) == (403, "forbidden")
    here = f"/v1/locations/{pins.rig.here}"
    assert error(pins.api.patch(here, json={}, headers=auth(token))) == (403, "forbidden")
    item = {"name": "Agua", "category_id": None, "price": "20"}
    created = pins.api.post(
        "/v1/menu/items", json=item, headers=auth(token, **{"Idempotency-Key": "k"})
    )
    assert error(created) == (403, "forbidden")


def test_a_token_ends_with_its_minutes_and_with_its_session(pins: Pins) -> None:
    fresh = pins.session()
    pins.store(fresh)
    assert pins.api.get(ME, headers=auth(pins.given(fresh, MINUTE))).status_code == 200
    ran_out = pins.given(fresh, -MINUTE / 2)
    assert error(pins.api.get(ME, headers=auth(ran_out))) == (401, "session_expired")
    old = pins.session(12 * 60 * MINUTE + MINUTE)
    pins.store(old)
    over = pins.given(old, 5 * MINUTE)
    assert error(pins.api.get(ME, headers=auth(over))) == (401, "session_expired")


def test_a_person_who_left_the_location_or_was_archived_loses_the_token(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    conn = pins.rig.conn
    conn.execute("delete from public.staff_location where staff_id = %s", (pins.manager,))
    conn.commit()
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "session_expired")
    conn.execute(
        "insert into public.staff_location (tenant_id, staff_id, location_id) values (%s, %s, %s)",
        (pins.rig.tenant, pins.manager, pins.rig.here),
    )
    conn.execute("update public.staff set is_active = false where id = %s", (pins.manager,))
    conn.commit()
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "session_expired")


def test_unpairing_the_tablet_through_the_api_ends_its_tokens(pins: Pins) -> None:
    """`DELETE /v1/devices/{id}` deletes the tablet's tokens: `401 unauthenticated` after it."""
    token = pins.staff_token(pins.session())
    with owner(pins) as bearer:
        revoked = pins.api.delete(f"/v1/devices/{pins.tablet}", headers=bearer)
        assert revoked.status_code == 204, revoked.text
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "unauthenticated")


def test_a_token_from_before_the_tablet_was_paired_again_is_unknown(pins: Pins) -> None:
    fresh = pins.session()
    pins.store(fresh)
    token = pins.given(fresh, 5 * MINUTE)  # written a minute ago
    pins.rig.conn.execute(
        "update public.pos_device set paired_at = now() where id = %s", (pins.tablet,)
    )
    pins.rig.conn.commit()
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "unauthenticated")


def test_an_unpaired_tablet_whose_token_raced_the_unpairing_is_revoked(pins: Pins) -> None:
    """Only a token written while the un-pairing ran could be left; it answers `device_revoked`."""
    token = pins.staff_token(pins.session())
    pins.rig.conn.execute(
        "update public.pos_device set revoked_at = now() where id = %s", (pins.tablet,)
    )
    pins.rig.conn.commit()
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "device_revoked")


def test_unknown_or_malformed_pin_tokens_are_unauthenticated(pins: Pins) -> None:
    for bad in (stranger(), "tamal_pin_short", "tamal_pin_" + "!" * 43):
        assert error(pins.api.get(ME, headers=auth(bad))) == (401, "unauthenticated")


def test_unknown_pin_tokens_from_one_address_wait_but_a_given_one_goes_through(
    pins: Pins,
) -> None:
    token = pins.staff_token(pins.session())
    fresh = pins.session()
    pins.store(fresh)
    before_a_restart = pins.given(fresh, 5 * MINUTE)  # never minted by this process
    for _ in range(pos_strangers.MOST):
        assert error(pins.api.get(ME, headers=auth(stranger()))) == (401, "unauthenticated")
    held = pins.api.get(ME, headers=auth(stranger()))
    assert error(held) == (429, "rate_limited")
    assert 1 <= int(held.headers["Retry-After"]) <= pos_strangers.WINDOW_S
    assert pins.api.get(ME, headers=auth(token)).status_code == 200
    assert pins.api.get(ME, headers=auth(before_a_restart)).status_code == 200  # loaded


def test_unknown_pin_tokens_from_many_addresses_leave_the_rest_to_given_ones(pins: Pins) -> None:
    """#583's share: with every slot kept for unknown tokens taken, an unknown one is `503` before
    a connection; one this process gave, or one the database holds (given before a restart),
    still goes through."""
    token = pins.staff_token(pins.session())
    fresh = pins.session()
    pins.store(fresh)
    before_a_restart = pins.given(fresh, 5 * MINUTE)
    pin_tokens.stranger_slots.cache_clear()
    share = pin_tokens.stranger_slots()
    held = 0
    while share.acquire(blocking=False):
        held += 1
    try:
        busy = pins.api.get(ME, headers=auth(stranger()))
        assert error(busy) == (503, "unavailable")
        assert busy.headers["Retry-After"] == str(pin_tokens.RETRY_AFTER)
        assert pins.api.get(ME, headers=auth(token)).status_code == 200
        assert pins.api.get(ME, headers=auth(before_a_restart)).status_code == 200
    finally:
        for _ in range(held):
            share.release()
        pin_tokens.stranger_slots.cache_clear()


def test_tokens_that_ran_out_are_no_flood(pins: Pins) -> None:
    """Tablets behind one address renewing at once: their `session_expired` is not counted."""
    fresh = pins.session()
    pins.store(fresh)
    for _ in range(pos_strangers.MOST + 5):
        ran_out = pins.given(fresh, -MINUTE / 2)
        assert error(pins.api.get(ME, headers=auth(ran_out))) == (401, "session_expired")
    assert error(pins.api.get(ME, headers=auth(stranger()))) == (401, "unauthenticated")
