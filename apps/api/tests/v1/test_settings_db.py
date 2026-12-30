"""TM-305 against the local database: `GET/PATCH /v1/settings` and the pairing gate.

Two tenants of their own that never saved settings (`settings = {}`), removed afterwards (the audit
rows go too, with triggers off, as test_locations_db does).
"""

import json
import os
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb
from v1_rig import VERIFIER, token

from mermia_api import v1
from mermia_api.admin.onboard import DEFAULT_SETTINGS
from mermia_api.v1 import errors
from mermia_api.v1.devices import (
    SETTINGS_NOT_SAVED_ASK_ES,
    SETTINGS_NOT_SAVED_EN,
    SETTINGS_NOT_SAVED_ES,
)
from mermia_api.v1.session import token_verifier
from tamal_contracts.identity import TenantSettings
from tamal_mock_api.devices import SETTINGS_NOT_SAVED, SETTINGS_NOT_SAVED_ASK

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]
FORM = {"default_tax_rate": "0.16"}
"""What a settings screen sends to confirm the starters."""
KEYS = ("default_tax_rate", "tip_presets_pct", "void_reasons", "discount_reasons")


class Rig:
    def __init__(self, admin: Conn) -> None:
        self.admin = admin
        self.tenant, self.other, self.base = uuid4(), uuid4(), uuid4()
        self.users: list[UUID] = []
        self.auth = {role: uuid4() for role in ("owner", "manager")}
        for t in (self.tenant, self.other):
            admin.execute(
                "insert into public.tenant (id, name) values (%s, %s)", (t, f"TM-305 {t}")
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
            scope = (None, True) if role == "owner" else ([self.base], False)
            admin.execute(
                "insert into public.membership (tenant_id, user_id, role, location_ids,"
                " all_locations) values (%s, %s, %s, %s, %s)",
                (self.tenant, user, role, *scope),
            )

    def cleanup(self) -> None:
        a, tenants = self.admin, [self.tenant, self.other]
        a.execute("set session_replication_role = replica")
        for table in (
            "audit_log", "sync_change", "device_pairing_code", "membership", "location"
        ):  # fmt: skip
            a.execute(f"delete from public.{table} where tenant_id = any(%s)", (tenants,))
        a.execute("delete from public.app_user where id = any(%s)", (self.users,))
        a.execute("delete from public.tenant where id = any(%s)", (tenants,))
        a.execute("set session_replication_role = origin")

    def as_(self, role: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token(self.auth[role])}"}

    def saved(self, tenant: UUID | None = None) -> dict[str, Any]:
        row = self.admin.execute(
            "select settings from public.tenant where id = %s", (tenant or self.tenant,)
        ).fetchone()
        assert row is not None
        saved: dict[str, Any] = row[0]
        return saved

    def qr(self, client: TestClient, role: str = "owner") -> Any:
        body = {"location_id": str(self.base), "device_name": "Caja 2"}
        return client.post("/v1/devices/pairing-codes", json=body, headers=self.as_(role))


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


def _audit(admin: Conn, tenant: UUID) -> list[tuple[Any, ...]]:
    return admin.execute(
        "select action, before::text, after::text from public.audit_log"
        " where entity_id = %s order by ts, id",
        (tenant,),
    ).fetchall()


def test_the_databases_starter_is_the_onboarding_document(admin: Conn) -> None:
    row = admin.execute("select app.starter_settings()").fetchone()
    assert row is not None and row[0] == DEFAULT_SETTINGS


def test_unsaved_settings_read_as_the_starter_in_spanish(client: TestClient, rig: Rig) -> None:
    for role in ("owner", "manager"):
        r = client.get("/v1/settings", headers=rig.as_(role))
        assert r.status_code == 200, r.text
        got = TenantSettings.model_validate(r.json())
        assert str(got.default_tax_rate) == "0.16" and got.version == 1
        assert got.void_reasons[0].label_es == "El cliente cambió de opinión"
    assert rig.saved() == {}, "reading saves nothing"


def test_a_pairing_qr_is_refused_until_the_settings_are_saved(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    r = rig.qr(client)
    assert r.status_code == 422, r.text
    err = r.json()["error"]
    assert (err["code"], err["message"], err["message_es"]) == (
        "settings_not_saved",
        SETTINGS_NOT_SAVED_EN,
        SETTINGS_NOT_SAVED_ES,
    )
    assert (err["message"], err["message_es"]) == SETTINGS_NOT_SAVED, "the mock says the same"
    count = admin.execute(
        "select count(*) from public.device_pairing_code where tenant_id = %s", (rig.tenant,)
    ).fetchone()
    assert count == (0,)
    assert not [a for a in _audit(admin, rig.tenant) if a[0].startswith("device.")]


def test_a_manager_is_told_who_can_save_the_settings(client: TestClient, rig: Rig) -> None:
    """TM-600: a manager may create a QR but not save settings, so the message names who can."""
    r = rig.qr(client, "manager")
    assert r.status_code == 422, r.text
    err = r.json()["error"]
    assert err["code"] == "settings_not_saved"
    assert err["message_es"] == SETTINGS_NOT_SAVED_ASK_ES == SETTINGS_NOT_SAVED_ASK[1]
    assert "el dueño o un administrador debe guardar" in err["message_es"]
    assert rig.qr(client, "owner").json()["error"]["message_es"] == SETTINGS_NOT_SAVED_ES


def test_an_empty_body_is_422_and_saves_nothing(client: TestClient, rig: Rig) -> None:
    for body in ({}, {"version": 1}, {"card_fee_pct": None}):
        r = client.patch("/v1/settings", json=body, headers=rig.as_("owner"))
        assert (r.status_code, r.json()["error"]["code"]) == (422, "validation_error"), body
        assert r.json()["error"]["message_es"] == "No hay ajustes que guardar."
    assert rig.saved() == {}


def test_the_first_save_writes_everything_even_with_the_starters_values(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    r = client.patch("/v1/settings", json=FORM, headers=rig.as_("owner"))
    assert r.status_code == 200, r.text
    assert r.json()["version"] == 2
    saved = rig.saved()
    assert {k: saved[k] for k in KEYS} == {k: DEFAULT_SETTINGS[k] for k in KEYS}
    assert set(saved) == set(DEFAULT_SETTINGS)
    ((action, before, after),) = _audit(admin, rig.tenant)
    assert action == "settings.saved" and before is None and "Cortesía de la casa" in after
    assert rig.qr(client).status_code == 201, "saved: a QR can be made"


def test_a_change_audits_only_what_changed_and_the_same_values_write_nothing(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    client.patch("/v1/settings", json=FORM, headers=rig.as_("owner"))
    body = {"tip_presets_pct": ["12", "18"], "default_tax_rate": "0.08", "version": 2}
    r = client.patch("/v1/settings", json=body, headers=rig.as_("owner"))
    assert r.status_code == 200, r.text
    assert (r.json()["tip_presets_pct"], r.json()["default_tax_rate"]) == (["12", "18"], "0.08")
    assert r.json()["version"] == 3
    assert r.json()["void_reasons"] == DEFAULT_SETTINGS["void_reasons"], "the rest stays"
    audit = _audit(admin, rig.tenant)
    assert [a[0] for a in audit] == ["settings.saved", "settings.updated"]
    assert "void_reasons" not in audit[1][2] and "0.08" in audit[1][2]
    again = client.patch(
        "/v1/settings", json={"tip_presets_pct": ["12", "18"]}, headers=rig.as_("owner")
    )
    assert (again.status_code, again.json()["version"]) == (200, 3)
    assert len(_audit(admin, rig.tenant)) == 2
    got = client.get("/v1/settings", headers=rig.as_("manager")).json()
    assert got == r.json()


def test_a_null_leaves_a_field_alone(client: TestClient, rig: Rig) -> None:
    body = {"card_fee_pct": None, "default_tax_rate": "0.16"}
    r = client.patch("/v1/settings", json=body, headers=rig.as_("owner"))
    assert r.status_code == 200 and r.json()["card_fee_pct"] == "3.5"


def test_a_stale_version_answers_409_and_changes_nothing(client: TestClient, rig: Rig) -> None:
    client.patch("/v1/settings", json={"tip_presets_pct": ["5"]}, headers=rig.as_("owner"))
    r = client.patch(
        "/v1/settings", json={"tip_presets_pct": ["7"], "version": 1}, headers=rig.as_("owner")
    )
    assert (r.status_code, r.json()["error"]["code"]) == (409, "version_conflict")
    assert rig.saved()["tip_presets_pct"] == ["5"]


def test_a_manager_reads_but_may_not_save(client: TestClient, rig: Rig) -> None:
    r = client.patch("/v1/settings", json={}, headers=rig.as_("manager"))
    assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden")
    assert rig.saved() == {}


def test_chart_colors_are_read_saved_and_never_shared(
    client: TestClient, rig: Rig, admin: Conn
) -> None:
    """TM-2056. Settings saved before the colors existed read the starters, and stay as they are."""
    starter = DEFAULT_SETTINGS["chart_colors"]
    old = {k: v for k, v in DEFAULT_SETTINGS.items() if k != "chart_colors"}
    for t in (rig.tenant, rig.other):
        admin.execute("update public.tenant set settings = %s where id = %s", (Jsonb(old), t))
    first = client.get("/v1/settings", headers=rig.as_("manager")).json()
    assert first["chart_colors"] == starter and rig.saved() == old
    mine = {**starter, "payroll": "gris"}
    body = {"chart_colors": mine, "version": first["version"]}
    r = client.patch("/v1/settings", json=body, headers=rig.as_("owner"))
    assert r.status_code == 200 and r.json()["chart_colors"] == mine
    assert client.get("/v1/settings", headers=rig.as_("manager")).json() == r.json()
    ((action, before, after),) = _audit(admin, rig.tenant)
    assert action == "settings.updated" and set(json.loads(after)) == {"chart_colors"}
    assert json.loads(before)["chart_colors"] == starter
    # the second person, with the version they had read
    body["chart_colors"] = {**starter, "payroll": "azul"}
    late = client.patch("/v1/settings", json=body, headers=rig.as_("owner"))
    assert (late.status_code, late.json()["error"]["code"]) == (409, "version_conflict")
    assert rig.saved()["chart_colors"] == mine
    assert rig.saved(rig.other) == old, "the other restaurant's are untouched"


@pytest.mark.parametrize(
    "change", [{"payroll": "#C6B8F3"}, {"payroll": "verde"}, {"profit": "gris"}]
)
def test_a_chart_color_outside_the_list_is_422(
    client: TestClient, rig: Rig, change: dict[str, str]
) -> None:
    body = {"chart_colors": {**DEFAULT_SETTINGS["chart_colors"], **change}}
    r = client.patch("/v1/settings", json=body, headers=rig.as_("owner"))
    assert (r.status_code, r.json()["error"]["code"]) == (422, "validation_error")
    one = client.patch(
        "/v1/settings", json={"chart_colors": {"payroll": "gris"}}, headers=rig.as_("owner")
    )
    assert one.status_code == 422, "all six concepts"
    assert rig.saved() == {}


def test_no_token_and_another_tenant_change_nothing(client: TestClient, rig: Rig) -> None:
    assert client.patch("/v1/settings", json={}).status_code == 401
    client.patch("/v1/settings", json=FORM, headers=rig.as_("owner"))
    assert rig.saved(rig.other) == {}, "the other restaurant's settings are untouched"


@pytest.mark.parametrize("rate", ["0.5", "0", "0.161", "16"])
def test_only_iva_16_or_8_can_be_saved(client: TestClient, rig: Rig, rate: str) -> None:
    r = client.patch("/v1/settings", json={"default_tax_rate": rate}, headers=rig.as_("owner"))
    assert (r.status_code, r.json()["error"]["code"]) == (422, "validation_error")
    assert rig.saved() == {}


def test_the_permission_and_the_place_are_answered_before_the_settings(
    client: TestClient, rig: Rig
) -> None:
    elsewhere = {"location_id": str(uuid4()), "device_name": "Caja"}
    r = client.post("/v1/devices/pairing-codes", json=elsewhere, headers=rig.as_("owner"))
    assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found"), "the place first"
    assert rig.qr(client, "manager").status_code == 422, "a manager of the place hears the gate"
    assert client.post("/v1/devices/pairing-codes", json=elsewhere).status_code == 401
