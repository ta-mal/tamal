"""TM-148 done-when, against the local database: `/v1/me` with a real token, another tenant's
row answers 404, and an Idempotency-Key replays the first answer (with one audit row)."""

import os
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi import APIRouter, FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from v1_rig import VERIFIER, token

from mermia_api import v1
from mermia_api.v1 import errors
from mermia_api.v1.errors import ApiError
from mermia_api.v1.session import UserSession, token_verifier
from mermia_api.v1.writes import IdempotencyKey, audit, idempotent
from tamal_contracts.common import ErrorCode, Model
from tamal_contracts.permissions import Role, permissions_of

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]
OWNER = UUID("eb52f6ad-4d75-5b06-9881-9f68f4fb05a0")  # Rodrigo, the seed's owner
MANAGER = UUID("240e45f0-ef48-5654-a835-8fbc70de15bc")  # Lupita, manager of Centro only
CENTRO = UUID("705e8e51-376b-5785-adbb-405eff4e2a22")


class Note(Model):
    text: str


class Noted(Model):
    id: UUID
    text: str


# A write route that exists only here: TM-152 and TM-154 bring the real creates.
probe = APIRouter(prefix="/v1")


@probe.post("/probe-notes", status_code=201)
def create_note(body: Note, s: UserSession, idempotency_key: IdempotencyKey = None) -> JSONResponse:
    def run() -> Noted:
        note = Noted(id=uuid4(), text=body.text)
        audit(s, "probe_note.create", "probe_note", note.id, after=note)
        if body.text == "fail":
            raise ApiError(409, ErrorCode.conflict, "refused after writing", "No se pudo.")
        return note

    return idempotent(s, idempotency_key, "POST /v1/probe-notes", body, run)


@pytest.fixture
def admin() -> Iterator[Conn]:
    url = os.environ.get("MERMIA_DB_URL")
    if not url:
        pytest.skip("MERMIA_DB_URL is not set")
    with psycopg.connect(url, autocommit=True) as c:
        yield c


@pytest.fixture
def accounts(admin: Conn) -> Iterator[dict[UUID, UUID]]:
    """Gives the seed's owner and manager a Supabase account: app_user id -> auth user id."""
    linked = {OWNER: uuid4(), MANAGER: uuid4()}
    for user, auth_id in linked.items():
        admin.execute("update public.app_user set auth_user_id = %s where id = %s", (auth_id, user))
    try:
        yield linked
    finally:
        for user in linked:
            admin.execute("update public.app_user set auth_user_id = null where id = %s", (user,))


@pytest.fixture
def other_location(admin: Conn) -> Iterator[UUID]:
    """A location of another tenant."""
    tenant, loc = uuid4(), uuid4()
    admin.execute("insert into public.tenant (id, name) values (%s, 'Otra Taquería')", (tenant,))
    admin.execute(
        "insert into public.location (id, tenant_id, name, timezone) "
        "values (%s, %s, 'Lejos', 'America/Mexico_City')",
        (loc, tenant),
    )
    try:
        yield loc
    finally:
        admin.execute("delete from public.location where id = %s", (loc,))
        admin.execute("delete from public.tenant where id = %s", (tenant,))


@pytest.fixture
def client(admin: Conn) -> Iterator[TestClient]:
    app = FastAPI()
    errors.install(app)
    app.include_router(v1.router)
    app.include_router(probe)
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    yield TestClient(app)


def bearer(auth_id: UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {token(auth_id)}"}


def test_me_is_the_demo_owner(client: TestClient, accounts: dict[UUID, UUID]) -> None:
    r = client.get("/v1/me", headers=bearer(accounts[OWNER]))
    assert r.status_code == 200, r.text
    me = r.json()
    assert (me["user"]["name"], me["role"], me["session"]) == ("Rodrigo", "owner", "account")
    assert me["tenant"]["name"] == "Taquería El Güero"
    assert me["all_locations"] is True
    assert {loc["name"] for loc in me["locations"]} == {"Centro", "Polanco"}
    assert me["permissions"] == [p.value for p in permissions_of(Role.owner)]


def test_a_manager_sees_only_their_locations(
    client: TestClient, accounts: dict[UUID, UUID]
) -> None:
    me = client.get("/v1/me", headers=bearer(accounts[MANAGER])).json()
    assert (me["role"], me["all_locations"]) == ("manager", False)
    assert [loc["id"] for loc in me["locations"]] == [str(CENTRO)]


def test_an_account_with_no_membership_is_unauthenticated(client: TestClient) -> None:
    r = client.get("/v1/me", headers=bearer(uuid4()))
    assert (r.status_code, r.json()["error"]["code"]) == (401, "unauthenticated")


def test_another_tenants_location_answers_404(
    client: TestClient, accounts: dict[UUID, UUID], other_location: UUID
) -> None:
    own = client.get(f"/v1/locations/{CENTRO}", headers=bearer(accounts[OWNER]))
    assert (own.status_code, own.json()["name"]) == (200, "Centro")
    theirs = client.get(f"/v1/locations/{other_location}", headers=bearer(accounts[OWNER]))
    assert (theirs.status_code, theirs.json()["error"]["code"]) == (404, "not_found")
    assert "Lejos" not in theirs.text


def _audit_rows(admin: Conn, entity_id: str) -> list[tuple[Any, ...]]:
    return admin.execute(
        "select tenant_id, actor_user_id, action, request_id from public.audit_log "
        "where entity_id = %s",
        (entity_id,),
    ).fetchall()


def test_the_same_idempotency_key_replays_the_first_answer(
    client: TestClient, accounts: dict[UUID, UUID], admin: Conn
) -> None:
    headers = bearer(accounts[OWNER]) | {"Idempotency-Key": f"k-{uuid4()}"}
    first = client.post("/v1/probe-notes", json={"text": "hola"}, headers=headers)
    again = client.post("/v1/probe-notes", json={"text": "hola"}, headers=headers)
    assert (first.status_code, again.status_code) == (201, 201)
    assert again.json() == first.json()
    rows = _audit_rows(admin, first.json()["id"])
    assert len(rows) == 1, "the replay wrote nothing"
    assert rows[0][1:3] == (OWNER, "probe_note.create")
    assert rows[0][3] and len(rows[0][3]) == 32

    other_body = client.post("/v1/probe-notes", json={"text": "adiós"}, headers=headers)
    assert (other_body.status_code, other_body.json()["error"]["code"]) == (
        409,
        "idempotency_conflict",
    )


def test_without_a_key_each_post_is_a_new_write(
    client: TestClient, accounts: dict[UUID, UUID]
) -> None:
    a = client.post("/v1/probe-notes", json={"text": "x"}, headers=bearer(accounts[OWNER]))
    b = client.post("/v1/probe-notes", json={"text": "x"}, headers=bearer(accounts[OWNER]))
    assert a.json()["id"] != b.json()["id"]


def test_a_write_that_fails_leaves_no_audit_row_and_no_key(
    client: TestClient, accounts: dict[UUID, UUID], admin: Conn
) -> None:
    before = admin.execute("select count(*) from public.audit_log").fetchone()
    headers = bearer(accounts[OWNER]) | {"Idempotency-Key": f"k-{uuid4()}"}
    r = client.post("/v1/probe-notes", json={"text": "fail"}, headers=headers)
    assert r.status_code == 409
    assert admin.execute("select count(*) from public.audit_log").fetchone() == before
    retry = client.post("/v1/probe-notes", json={"text": "fail"}, headers=headers)
    assert retry.status_code == 409, "the key was not kept, so the retry runs again"
