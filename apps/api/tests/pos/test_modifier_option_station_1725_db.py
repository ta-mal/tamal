"""#1725 (proposed, recommended default "combo-por-estacion", waiter loop r31): a combo's option
names its own station ("Sale por: Barra"), on the real API, against the database.

The owner gives a drink option a station; the menu read returns it, a change to it is one audit
row (the same station again writes none), a station of another tenant is `422 options`, and the
POS snapshot sends it only to the devices of that station's location (null to the others, where
the option goes with its item).
"""

import secrets
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from menu_rig import Menu, menu_rig
from pairing_rig import CENTRO, OWNER, POLANCO, TENANT
from test_modifier_groups_route_db import URL, Groups

from mermia_api.pos.documents import Reader
from mermia_api.server_secret import ServerSecrets

pytestmark = pytest.mark.db


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


@pytest.fixture
def g(m: Menu) -> Iterator[Groups]:
    made = Groups(m)
    try:
        yield made
    finally:
        made.cleanup()


def _drinks(g: Groups, station: object) -> dict[str, Any]:
    body = g.body(min_select=1, max_select=1)
    body["options"][0]["station_id"] = station
    return body


def _snapshot_stations(m: Menu, group: UUID, location: UUID) -> list[str | None]:
    reader = Reader(
        m.qr.admin, TENANT, location, secrets.token_bytes(32), ServerSecrets({1: b"k" * 32})
    )
    (found,) = reader.modifier_groups([group])
    return [None if o.station_id is None else str(o.station_id) for o in found.options]


def test_an_option_keeps_its_station_and_only_its_location_gets_it(g: Groups) -> None:
    m = g.m
    got = g.made_ok(_drinks(g, str(m.bar_polanco)))
    group = UUID(got["id"])
    assert [o["station_id"] for o in got["options"]] == [str(m.bar_polanco), None]
    assert m.call("GET", f"{URL}/{group}", OWNER).json() == got
    stored = m.qr.one(
        "select station_id from public.modifier_option where group_id = %s and station_id"
        " is not null",
        (group,),
    )
    assert stored == m.bar_polanco
    assert _snapshot_stations(m, group, POLANCO) == [str(m.bar_polanco), None]
    assert _snapshot_stations(m, group, CENTRO) == [None, None], "Barra is Polanco's"
    (audit,) = g.audits(group)
    assert {o["station_id"] for o in audit[2]["options"]} == {str(m.bar_polanco), None}


def test_an_archived_station_reaches_no_tablet(g: Groups) -> None:
    # Security review round 1: a tablet would copy it onto the sale and wait for a "Listo" from
    # a station nobody shows, so the combo would never read ready. Its option goes with the dish.
    m = g.m
    group = UUID(g.made_ok(_drinks(g, str(m.bar_polanco)))["id"])
    a = m.qr.admin
    a.execute("update public.prep_station set is_active = false where id = %s", (m.bar_polanco,))
    try:
        assert _snapshot_stations(m, group, POLANCO) == [None, None]
    finally:
        a.execute("update public.prep_station set is_active = true where id = %s", (m.bar_polanco,))


def test_a_station_change_is_audited_and_the_same_again_writes_nothing(g: Groups) -> None:
    m = g.m
    got = g.made_ok(_drinks(g, None))
    group = got["id"]
    drink, other = got["options"]
    moved = {**drink, "station_id": str(m.grill)}
    r = m.call("PATCH", f"{URL}/{group}", OWNER, json={"options": [moved, other]})
    assert r.status_code == 200, r.text
    assert r.json()["version"] == 2
    assert [o["station_id"] for o in r.json()["options"]] == [str(m.grill), None]
    same = m.call("PATCH", f"{URL}/{group}", OWNER, json={"options": r.json()["options"]})
    assert same.status_code == 200 and same.json()["version"] == 2
    assert [a[0] for a in g.audits(UUID(group))] == [
        "modifier_group.created",
        "modifier_group.updated",
    ]
    back = {**drink, "station_id": None}
    r = m.call("PATCH", f"{URL}/{group}", OWNER, json={"options": [back, other]})
    assert r.status_code == 200 and r.json()["options"][0]["station_id"] is None


def test_a_station_that_is_not_the_tenants_is_refused(g: Groups) -> None:
    m = g.m
    theirs = uuid4()
    a = m.qr.admin
    a.execute("set session_replication_role = replica")
    a.execute(
        "insert into public.location (id, tenant_id, name, timezone)"
        " values (%s, %s, 'Otra', 'America/Mexico_City')",
        (theirs, g.tenant2),
    )
    a.execute(
        "insert into public.prep_station (id, tenant_id, location_id, name, kind)"
        " values (%s, %s, %s, 'Barra ajena', 'bar')",
        (theirs, g.tenant2, theirs),
    )
    a.execute("set session_replication_role = origin")
    try:
        for station in (str(theirs), str(uuid4())):
            r = g.create(OWNER, _drinks(g, station))
            assert r.status_code == 422, r.text
            assert r.json()["error"]["details"] == [{"field": "options", "message": "refused"}]
        assert g.made == []
    finally:
        a.execute("set session_replication_role = replica")
        a.execute("delete from public.prep_station where id = %s", (theirs,))
        a.execute("delete from public.location where id = %s", (theirs,))
        a.execute("set session_replication_role = origin")
