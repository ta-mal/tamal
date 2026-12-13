"""TM-161: `GET /v1/pos/snapshot` and `GET /v1/pos/sync/pull` against the database, with a
device token (contract 03 sections 5 and 5.5).

Issue #161 "Done when": a device that pulls from an old cursor ends with the same data as a fresh
snapshot; an order opened on device A appears in device B's next pull."""

import datetime as dt
from collections.abc import Iterator, Sequence
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb
from push_rig import Rig
from route_rig import (
    TODAY,
    Clock,
    auth,
    client,
    give_token,
    push_body,
    seal_pins,
    session,
    verifier_key,
)

from mermia_api.pos import sync_read
from tamal_contracts import pin
from tamal_contracts.sync import PosSnapshot, PullResponse

pytestmark = pytest.mark.db

CATALOG = (
    "menu_categories",
    "menu_items",
    "modifier_groups",
    "areas",
    "tables",
    "stations",
    "staff",
)
DOCUMENTS = ("orders", "shifts", "cash_movements")


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def api(db_url: str, clock: Clock) -> Iterator[TestClient]:
    with client(db_url, clock) as c:
        yield c


def snapshot(api: TestClient, token: str, location: UUID) -> PosSnapshot:
    answer = api.get("/v1/pos/snapshot", params={"location_id": str(location)}, headers=auth(token))
    assert answer.status_code == 200, answer.text
    return PosSnapshot.model_validate(answer.json())


def pull(
    api: TestClient, token: str, location: UUID, cursor: str, limit: int = 500
) -> PullResponse:
    query = {"location_id": str(location), "cursor": cursor, "limit": str(limit)}
    answer = api.get("/v1/pos/sync/pull", params=query, headers=auth(token))
    assert answer.status_code == 200, answer.text
    return PullResponse.model_validate(answer.json())


class DeviceCopy:
    """What a device holds: a snapshot, then every pull page applied as the contract says."""

    def __init__(self, snap: PosSnapshot) -> None:
        self.cursor = snap.cursor
        self.location, self.settings = snap.location, snap.settings
        self.catalog: dict[str, dict[UUID, Any]] = {
            f: {x.id: x for x in getattr(snap, f)} for f in CATALOG
        }
        self.docs: dict[str, dict[UUID, Any]] = {
            "orders": {o.id: o for o in (*snap.open_orders, *snap.shift_orders)},
            "shifts": {s.id: s for s in snap.open_shifts},
            "cash_movements": {m.id: m for m in snap.cash_movements},
        }

    def catch_up(self, api: TestClient, token: str, location: UUID, limit: int = 500) -> None:
        while True:
            page = pull(api, token, location, self.cursor, limit)
            assert not page.reset_required
            changes = page.changes
            self.location = changes.location or self.location
            self.settings = changes.settings or self.settings
            for f in CATALOG:
                part = getattr(changes, f)
                self.catalog[f].update({x.id: x for x in part.upserts})
                for gone in part.deleted_ids:
                    self.catalog[f].pop(gone, None)
            for f in DOCUMENTS:
                self.docs[f].update({x.id: x for x in getattr(changes, f)})
            self.cursor = page.cursor
            if not page.has_more:
                return

    def assert_converged(self, fresh: PosSnapshot) -> None:
        """The same catalog as a fresh snapshot, and every document of it as the device has it."""
        assert self.location == fresh.location
        assert self.settings == fresh.settings
        for f in CATALOG:
            assert self.catalog[f] == {x.id: x for x in getattr(fresh, f)}, f
        held: list[tuple[str, Sequence[Any]]] = [
            ("orders", (*fresh.open_orders, *fresh.shift_orders)),
            ("shifts", fresh.open_shifts),
            ("cash_movements", fresh.cash_movements),
        ]
        for f, documents in held:
            for doc in documents:
                assert self.docs[f].get(doc.id) == doc, (f, doc.id)


def test_a_snapshot_is_the_devices_location_with_verifiers_made_for_it(
    rig: Rig, api: TestClient
) -> None:
    tablet, other = rig.device(), rig.device()
    token = give_token(rig, tablet)
    waiter = rig.person("waiter")
    seal_pins(rig)
    snap = snapshot(api, token, rig.here)
    assert (snap.tenant.id, snap.location.id) == (rig.tenant, rig.here)
    assert rig.item in {m.id for m in snap.menu_items}
    assert snap.stations and all(s.location_id == rig.here for s in snap.stations)
    assert snap.areas and all(a.location_id == rig.here for a in snap.areas)
    mine = next(s for s in snap.staff if s.id == waiter)
    assert mine.pin is not None
    key = rig.pin_keys[waiter]
    assert pin.unb64(mine.pin.hash_b64) == pin.verifier_hash(verifier_key(rig, tablet), key)
    assert pin.unb64(mine.pin.hash_b64) != pin.verifier_hash(verifier_key(rig, other), key)
    assert all(not o.ingredient_effects for g in snap.modifier_groups for o in g.options)


def test_another_location_is_404_and_shows_nothing(rig: Rig, api: TestClient) -> None:
    token = give_token(rig, rig.device())
    for path, extra in [("/v1/pos/snapshot", {}), ("/v1/pos/sync/pull", {"cursor": "c1.0.0"})]:
        answer = api.get(path, params={"location_id": str(rig.there), **extra}, headers=auth(token))
        assert answer.status_code == 404
        assert answer.json()["error"]["code"] == "not_found"
        assert answer.json()["error"]["message"] == "location not found"  # not "Route not found"


def test_an_order_pushed_on_device_a_arrives_in_device_bs_next_pull(
    rig: Rig, api: TestClient
) -> None:
    a, b = rig.device(), rig.device()
    token_a, token_b = give_token(rig, a), give_token(rig, b)
    waiter = rig.person("waiter")
    seal_pins(rig)
    copy_a, copy_b = (
        DeviceCopy(snapshot(api, token_a, rig.here)),
        DeviceCopy(snapshot(api, token_b, rig.here)),
    )
    check = uuid4()
    order = rig.order(a, waiter, [rig.line(a, check, waiter)], check=check)
    pushed = api.post(
        "/v1/pos/sync/push",
        json=push_body(
            a, rig.here, orders=[order], sessions=[session(rig, a, waiter, order.opened_at)]
        ),
        headers=auth(token_a),
    )
    assert pushed.status_code == 200, pushed.text
    copy_b.catch_up(api, token_b, rig.here)
    copy_a.catch_up(api, token_a, rig.here)
    stored = rig.stored(order.id)
    assert copy_b.docs["orders"][order.id] == stored
    assert copy_a.docs["orders"][order.id] == stored  # a device gets its own push back, merged


def test_a_cursor_the_server_did_not_give_answers_reset_required(rig: Rig, api: TestClient) -> None:
    token = give_token(rig, rig.device())
    page = pull(api, token, rig.here, "c1.99.deadbeef")
    assert page.reset_required and not page.has_more
    assert page.cursor == "c1.99.deadbeef"


@pytest.mark.parametrize(
    "query",
    [{}, {"cursor": "c1.0.0", "limit": "0"}, {"cursor": "c1.0.0", "limit": "501"}],
    ids=["no-cursor", "limit-0", "limit-501"],
)
def test_a_pull_outside_its_bounds_is_422(rig: Rig, api: TestClient, query: dict[str, str]) -> None:
    token = give_token(rig, rig.device())
    params = {"location_id": str(rig.here), **query}
    answer = api.get("/v1/pos/sync/pull", params=params, headers=auth(token))
    assert answer.status_code == 422
    assert answer.json()["error"]["code"] == "validation_error"


READS = [("/v1/pos/snapshot", {}), ("/v1/pos/sync/pull", {"cursor": "c1.0.0"})]


@pytest.mark.parametrize(("path", "extra"), READS, ids=["snapshot", "pull"])
def test_a_busy_day_record_is_503_with_retry_after(
    rig: Rig, api: TestClient, monkeypatch: pytest.MonkeyPatch, path: str, extra: dict[str, str]
) -> None:
    token = give_token(rig, rig.device())

    def busy(*_: object) -> None:
        raise sync_read.SyncDayBusy("test")

    monkeypatch.setattr(sync_read, "_record_day", busy)
    answer = api.get(path, params={"location_id": str(rig.here), **extra}, headers=auth(token))
    assert answer.status_code == 503
    assert answer.headers["Retry-After"].isdigit()
    assert answer.json()["error"]["code"] == "unavailable"


@pytest.mark.parametrize(("path", "extra"), READS, ids=["snapshot", "pull"])
def test_an_unpaired_device_reads_nothing(
    rig: Rig, api: TestClient, path: str, extra: dict[str, str]
) -> None:
    tablet = rig.device()
    token = give_token(rig, tablet)
    rig.conn.execute("update public.pos_device set revoked_at = now() where id = %s", (tablet,))
    rig.conn.commit()
    answer = api.get(path, params={"location_id": str(rig.here), **extra}, headers=auth(token))
    assert answer.status_code == 401
    assert answer.json()["error"]["code"] == "device_revoked"


def test_after_a_push_a_first_of_day_pull_converges_with_a_fresh_snapshot(
    rig: Rig, api: TestClient, clock: Clock, db_url: str
) -> None:
    """The gap of the last review: a sale pushed, then the day turns, and the first pull of the
    new day (the one that records it) must bring the price that starts that day."""
    tablet = rig.device()
    token = give_token(rig, tablet)
    waiter = rig.person("waiter")
    seal_pins(rig)
    tomorrow = TODAY + dt.timedelta(days=1)
    price_id = uuid4()
    rig.conn.execute(
        """insert into public.menu_item_price (id, tenant_id, location_id, menu_item_id,
                                               price_gross, currency, tax_rate, effective_from)
           values (%s, %s, %s, %s, 9900, 'MXN', 0.16, %s)""",
        (price_id, rig.tenant, rig.here, rig.item, tomorrow),
    )  # dated ahead, before the snapshot: no change is recorded for it until the day turns
    rig.conn.commit()
    try:
        copy = DeviceCopy(snapshot(api, token, rig.here))
        assert copy.catalog["menu_items"][rig.item].price != 9900
        check = uuid4()
        order = rig.order(tablet, waiter, [rig.line(tablet, check, waiter)], check=check)
        pushed = api.post(
            "/v1/pos/sync/push",
            json=push_body(tablet, rig.here, orders=[order],
                           sessions=[session(rig, tablet, waiter, order.opened_at)]),
            headers=auth(token),
        )  # fmt: skip
        assert pushed.status_code == 200, pushed.text
        clock.today, clock.now = tomorrow, clock.now + dt.timedelta(days=1)
        copy.catch_up(api, token, rig.here, limit=1)  # page by page, the first records the day
        assert copy.catalog["menu_items"][rig.item].price == 9900
        assert copy.docs["orders"][order.id] == rig.stored(order.id)
        copy.assert_converged(snapshot(api, token, rig.here))
    finally:
        with psycopg.connect(db_url) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.menu_item_price where id = %s", (price_id,))


def test_a_new_default_tax_rate_reaches_the_items_in_the_next_pull(
    rig: Rig, api: TestClient, db_url: str
) -> None:
    """#470 item 4: the owner moves the restaurant to the border zone's 8 %. An item whose price
    row has no rate of its own sells at the tenant's default, so the next pull must bring it at
    0.08, or every new line of it would be held `price_changed` (#462)."""
    token = give_token(rig, rig.device())
    price_id = uuid4()
    with psycopg.connect(db_url, autocommit=True) as admin:
        saved = admin.execute(
            "select settings from public.tenant where id = %s", (rig.tenant,)
        ).fetchone()
        assert saved is not None
        start = admin.execute("select clock_timestamp()").fetchone()
        assert start is not None
        admin.execute(
            """insert into public.menu_item_price (id, tenant_id, location_id, menu_item_id,
                                                   price_gross, currency, tax_rate, effective_from)
               values (%s, %s, %s, %s, 9900, 'MXN', null, %s)""",
            (price_id, rig.tenant, rig.here, rig.item, TODAY),
        )
        try:
            copy = DeviceCopy(snapshot(api, token, rig.here))
            assert copy.catalog["menu_items"][rig.item].tax_rate == Decimal("0.16")
            admin.execute(
                """update public.tenant
                   set settings = settings || '{"default_tax_rate": "0.08"}' where id = %s""",
                (rig.tenant,),
            )
            copy.catch_up(api, token, rig.here)
            assert copy.settings.default_tax_rate == Decimal("0.08")
            assert copy.catalog["menu_items"][rig.item].tax_rate == Decimal("0.08")
            copy.assert_converged(snapshot(api, token, rig.here))
        finally:
            admin.execute(
                "update public.tenant set settings = %s where id = %s",
                (Jsonb(saved[0]), rig.tenant),
            )
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.menu_item_price where id = %s", (price_id,))
            # The two rate changes recorded settings and every item for each location: drop them,
            # so no later check of the seed's sync log sees a settings row behind its head.
            admin.execute(
                """delete from public.sync_change where tenant_id = %s
                   and entity_type in ('settings', 'menu_item') and at >= %s""",
                (rig.tenant, start[0]),
            )
            # #473: and the two changes of the rate it kept.
            admin.execute(
                """delete from public.tenant_tax_rate_change
                   where tenant_id = %s and changed_at >= %s""",
                (rig.tenant, start[0]),
            )
            admin.execute("set session_replication_role = origin")
