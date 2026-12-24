"""TM-152 done-when, against the local database: `GET/POST/PATCH /v1/locations`.

Runs in two tenants of its own (an owner, an admin and a manager in one), removed afterwards:
the audit rows go too, with triggers off (`session_replication_role = replica`, as menu_rig does).
"""

import os
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from v1_rig import VERIFIER, token

from mermia_api import v1
from mermia_api.v1 import errors
from mermia_api.v1.session import token_verifier

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]
NEW = {"name": "Sucursal Nueva", "timezone": "America/Mexico_City", "address": "Calle 1"}


class Rig:
    def __init__(self, admin: Conn) -> None:
        self.admin = admin
        self.tenant, self.base, self.theirs, self.other = uuid4(), uuid4(), uuid4(), uuid4()
        self.users: list[UUID] = []
        self.auth = {role: uuid4() for role in ("owner", "admin", "manager")}
        admin.execute(
            "insert into public.tenant (id, name) values (%s, %s)",
            (self.tenant, f"TM-152 {self.tenant}"),
        )
        admin.execute(
            "insert into public.location (id, tenant_id, name, timezone)"
            " values (%s, %s, 'Base', %s)",
            (self.base, self.tenant, "America/Mexico_City"),
        )
        for role, auth_id in self.auth.items():
            user = uuid4()
            self.users.append(user)
            admin.execute(
                "insert into public.app_user (id, name, auth_user_id) values (%s, %s, %s)",
                (user, f"Prueba {role}", auth_id),
            )
            scope = (None, True) if role != "manager" else ([self.base], False)
            admin.execute(
                "insert into public.membership (tenant_id, user_id, role, location_ids,"
                " all_locations) values (%s, %s, %s, %s, %s)",
                (self.tenant, user, role, *scope),
            )
        other = self.other  # another tenant's location
        admin.execute(
            "insert into public.tenant (id, name) values (%s, %s)", (other, f"TM-152 {other}")
        )
        admin.execute(
            "insert into public.location (id, tenant_id, name, timezone)"
            " values (%s, %s, 'Lejos', %s)",
            (self.theirs, other, "America/Mexico_City"),
        )

    def cleanup(self) -> None:
        a, tenants = self.admin, [self.tenant, self.other]
        a.execute("set session_replication_role = replica")
        for table in ("audit_log", "sync_change", "api_idempotency_key", "membership", "location"):
            a.execute(f"delete from public.{table} where tenant_id = any(%s)", (tenants,))
        a.execute("delete from public.app_user where id = any(%s)", (self.users,))
        a.execute("delete from public.tenant where id = any(%s)", (tenants,))
        a.execute("set session_replication_role = origin")

    def as_(self, role: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token(self.auth[role])}"}


@pytest.fixture
def admin() -> Iterator[Conn]:
    url = os.environ.get("MERMIA_DB_URL")
    if not url:
        pytest.skip("MERMIA_DB_URL is not set")
    with psycopg.connect(url, autocommit=True) as c:
        yield c


@pytest.fixture
def rig(admin: Conn) -> Iterator[Rig]:
    made = Rig(admin)
    try:
        yield made
    finally:
        made.cleanup()


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    errors.install(app)
    app.include_router(v1.router)
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    return TestClient(app)


def _audit(admin: Conn, entity_id: str) -> list[tuple[Any, ...]]:
    return admin.execute(
        "select action, before::text, after::text, request_id from public.audit_log"
        " where entity_id = %s order by ts, id",
        (entity_id,),
    ).fetchall()


def test_an_owner_creates_a_location_and_it_is_audited(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    r = client.post("/v1/locations", json=NEW, headers=rig.as_("owner"))
    assert r.status_code == 201, r.text
    made = r.json()
    assert (made["name"], made["address"], made["version"]) == ("Sucursal Nueva", "Calle 1", 1)
    assert (made["business_day_cutoff"], made["closed_weekdays"]) == ("05:00:00", [])
    assert client.get(f"/v1/locations/{made['id']}", headers=rig.as_("owner")).json() == made
    (row,) = _audit(admin, made["id"])
    assert row[0] == "location.created" and row[3]
    tenant = admin.execute("select tenant_id from public.location where id = %s", (made["id"],))
    assert tenant.fetchone() == (rig.tenant,)


def test_the_list_shows_the_tenants_locations_only(client: TestClient, rig: Rig) -> None:
    client.post("/v1/locations", json=NEW, headers=rig.as_("owner"))
    r = client.get("/v1/locations", headers=rig.as_("owner"))
    assert r.status_code == 200, r.text
    assert sorted(loc["name"] for loc in r.json()["items"]) == ["Base", "Sucursal Nueva"]
    assert r.json()["next_cursor"] is None
    manager = client.get("/v1/locations", headers=rig.as_("manager")).json()["items"]
    assert [loc["name"] for loc in manager] == ["Base"], "a manager sees their own"


def test_an_admin_may_write_but_a_manager_may_not(client: TestClient, rig: Rig) -> None:
    assert client.post("/v1/locations", json=NEW, headers=rig.as_("admin")).status_code == 201
    headers = rig.as_("manager")
    refused = [
        client.post("/v1/locations", json=NEW, headers=headers),
        client.patch(f"/v1/locations/{rig.base}", json={"name": "Otro"}, headers=headers),
    ]
    for r in refused:
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden")


def test_a_patch_changes_what_was_sent_bumps_the_version_and_audits_it(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    r = client.patch(
        f"/v1/locations/{rig.base}",
        json={"name": "Base Renombrada", "closed_weekdays": [1], "version": 1},
        headers=rig.as_("owner"),
    )
    assert r.status_code == 200, r.text
    assert (r.json()["name"], r.json()["closed_weekdays"], r.json()["version"]) == (
        "Base Renombrada",
        [1],
        2,
    )
    assert r.json()["timezone"] == "America/Mexico_City", "what was not sent stays"
    (row,) = _audit(admin, str(rig.base))
    assert row[0] == "location.updated"
    assert "Base Renombrada" in row[2] and "timezone" not in row[2], "only what changed"


def test_waiters_collect_is_off_then_set_by_a_patch_and_pulled(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    """#1250: off to begin with; a patch turns it on and the devices pull the location again."""
    own = rig.as_("owner")
    made = client.post("/v1/locations", json=NEW, headers=own).json()
    assert made["waiters_collect"] is False
    url = f"/v1/locations/{made['id']}"
    before = admin.execute(
        "select count(*) from public.sync_change where entity_type = 'location' and entity_id = %s",
        (made["id"],),
    ).fetchone()
    r = client.patch(url, json={"waiters_collect": True}, headers=own)
    assert (r.status_code, r.json()["waiters_collect"], r.json()["version"]) == (200, True, 2)
    assert client.get(url, headers=own).json()["waiters_collect"] is True
    after = admin.execute(
        "select count(*) from public.sync_change where entity_type = 'location' and entity_id = %s",
        (made["id"],),
    ).fetchone()
    assert before is not None and after is not None and after[0] == before[0] + 1
    same = client.patch(url, json={"waiters_collect": True}, headers=own)
    assert same.json()["version"] == 2, "the same value again changes nothing"
    off = client.post("/v1/locations", json={**NEW, "waiters_collect": True}, headers=own).json()
    assert off["waiters_collect"] is True


def test_quick_notes_and_seats_are_made_changed_and_read_back(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    """#1201: off and empty to begin with; a patch sets them, `[]` goes back to the starter list."""
    own = rig.as_("owner")
    made = client.post("/v1/locations", json=NEW, headers=own).json()
    assert (made["quick_notes"], made["seats_enabled"]) == ([], False)
    url = f"/v1/locations/{made['id']}"
    r = client.patch(
        url,
        json={"quick_notes": ["Sin cebolla", "Bien dorado"], "seats_enabled": True},
        headers=own,
    )
    assert r.status_code == 200, r.text
    assert (r.json()["quick_notes"], r.json()["seats_enabled"], r.json()["version"]) == (
        ["Sin cebolla", "Bien dorado"],
        True,
        2,
    )
    assert client.get(url, headers=own).json() == r.json()
    made_with = client.post(
        "/v1/locations",
        json={**NEW, "quick_notes": ["Sin sal"], "seats_enabled": True},
        headers=own,
    ).json()
    assert (made_with["quick_notes"], made_with["seats_enabled"]) == (["Sin sal"], True)
    back = client.patch(url, json={"quick_notes": [], "seats_enabled": False}, headers=own)
    assert (back.json()["quick_notes"], back.json()["seats_enabled"]) == ([], False)
    bad = client.patch(url, json={"quick_notes": ["a, b"]}, headers=own)
    assert bad.status_code == 422


def test_the_same_values_again_change_nothing(client: TestClient, rig: Rig, admin: Conn) -> None:
    body = {"name": "Base"}
    r = client.patch(f"/v1/locations/{rig.base}", json=body, headers=rig.as_("owner"))
    assert (r.status_code, r.json()["version"]) == (200, 1)
    assert _audit(admin, str(rig.base)) == []


def test_a_stale_version_answers_409(client: TestClient, rig: Rig) -> None:
    client.patch(f"/v1/locations/{rig.base}", json={"name": "Uno"}, headers=rig.as_("owner"))
    r = client.patch(
        f"/v1/locations/{rig.base}", json={"name": "Dos", "version": 1}, headers=rig.as_("owner")
    )
    assert (r.status_code, r.json()["error"]["code"]) == (409, "version_conflict")
    now = client.get(f"/v1/locations/{rig.base}", headers=rig.as_("owner")).json()
    assert now["name"] == "Uno", "the stale write changed nothing"


def test_another_tenants_location_answers_404(client: TestClient, rig: Rig, admin: Conn) -> None:
    r = client.patch(f"/v1/locations/{rig.theirs}", json={"name": "Mía"}, headers=rig.as_("owner"))
    assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found")
    name = admin.execute("select name from public.location where id = %s", (rig.theirs,))
    assert name.fetchone() == ("Lejos",)


def test_a_bad_time_zone_answers_422_and_leaves_no_audit_row(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    before = admin.execute(
        "select count(*) from public.audit_log where tenant_id = %s", (rig.tenant,)
    )
    count = before.fetchone()
    r = client.post(
        "/v1/locations", json={**NEW, "timezone": "Not/AZone"}, headers=rig.as_("owner")
    )
    assert (r.status_code, r.json()["error"]["code"]) == (422, "validation_error")
    after = admin.execute(
        "select count(*) from public.audit_log where tenant_id = %s", (rig.tenant,)
    )
    assert after.fetchone() == count


def test_the_same_idempotency_key_creates_one_location(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    headers = rig.as_("owner") | {"Idempotency-Key": f"k-{uuid4()}"}
    a = client.post("/v1/locations", json=NEW, headers=headers)
    b = client.post("/v1/locations", json=NEW, headers=headers)
    assert (a.status_code, b.status_code, a.json() == b.json()) == (201, 201, True)
    count = admin.execute(
        "select count(*) from public.location where tenant_id = %s and name = 'Sucursal Nueva'",
        (rig.tenant,),
    ).fetchone()
    assert count == (1,)


def test_a_location_made_by_the_api_is_a_member_of_its_tenant_for_the_cli_too(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    """`app.insert_location` is the one function both use: the script's call makes the same row."""
    made = client.post("/v1/locations", json=NEW, headers=rig.as_("owner")).json()
    via_cli = admin.execute(
        "select app.insert_location(%s, %s::jsonb)",
        (rig.tenant, '{"name": "Por Script", "timezone": "America/Mexico_City"}'),
    ).fetchone()
    assert via_cli is not None
    cols = "tenant_id, business_day_cutoff, closed_weekdays"
    q = f"select {cols} from public.location where id = %s"
    assert admin.execute(q, (via_cli[0],)).fetchone() == admin.execute(q, (made["id"],)).fetchone()
    assert UUID(made["id"]) != via_cli[0]
