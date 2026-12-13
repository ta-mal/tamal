"""TM-152: one command creates a restaurant (tenant, settings, location, invitation) on the
local database, with a fake Supabase Auth. Each test runs in one transaction that is rolled
back, as test_onboard.py does. Needs MERMIA_DB_URL."""

import json
import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg.types.json import Jsonb

from mermia_api.admin import cli
from mermia_api.admin.invite import InviteError
from mermia_api.admin.onboard import Summary, onboard
from mermia_api.admin.spec import OnboardingSpec
from tamal_contracts.identity import TenantSettings

pytestmark = pytest.mark.db

OPERATOR = "test-operator"
TAG = uuid4().hex[:12]  # names and emails of this run: nothing here can meet another test's
ROSA, BETO = f"rosa-{TAG}@example.com", f"beto-{TAG}@example.com"
SPEC: dict[str, Any] = {
    "tenant": {"name": f"Taquería TM-152 {TAG}"},
    "locations": [{"name": "Centro", "closed_days": []}],
    "users": [
        {"name": "Rosa", "email": ROSA, "role": "owner"},
        {"name": "Beto", "email": BETO, "role": "manager", "locations": "all"},
        {"name": "Ana", "phone": "+5255" + str(int(TAG, 16))[:8].zfill(8), "role": "admin"},
    ],
}


class FakeAuth:
    def __init__(self, fail_on: str | None = None) -> None:
        self.invited: list[str] = []
        self.ids: dict[str, UUID] = {}
        self.fail_on = fail_on

    def invite(self, email: str) -> UUID:
        if email == self.fail_on:
            raise InviteError("Supabase Auth refused the invitation (HTTP 422)")
        self.invited.append(email)
        return self.ids.setdefault(email, uuid4())


@pytest.fixture
def conn() -> Iterator[psycopg.Connection[Any]]:
    url = os.environ.get("MERMIA_DB_URL")
    if not url:
        pytest.skip("MERMIA_DB_URL is not set")
    with psycopg.connect(url) as c, c.transaction(force_rollback=True):
        yield c


def make(**over: Any) -> OnboardingSpec:
    return OnboardingSpec.model_validate({**SPEC, **over})


def one(conn: psycopg.Connection[Any], sql: str, *args: Any) -> Any:
    row = conn.execute(sql, args).fetchone()
    assert row is not None
    return row[0]


def rerun(first: Summary, **over: Any) -> OnboardingSpec:
    tenant = {**SPEC["tenant"], "id": str(first.tenant_id), **over.pop("tenant", {})}
    return make(tenant=tenant, **over)


def test_one_command_makes_the_tenant_its_settings_and_the_invitations(
    conn: psycopg.Connection[Any],
) -> None:
    auth = FakeAuth()
    s = onboard(conn, make(), operator=OPERATOR, inviter=auth)
    assert auth.invited == [ROSA, BETO], "owner and manager only"
    settings = one(conn, "select settings from public.tenant where id = %s", s.tenant_id)
    parsed = TenantSettings.model_validate({**settings, "version": 1})
    assert str(parsed.default_tax_rate) == "0.16" and str(parsed.card_fee_pct) == "3.5"
    assert [str(t) for t in parsed.tip_presets_pct] == ["10", "15", "20"]
    assert "version" not in settings and len(parsed.void_reasons) == 4
    saved = dict(
        conn.execute(
            "select name, auth_user_id from public.app_user where id in"
            " (select user_id from public.membership where tenant_id = %s)",
            (s.tenant_id,),
        ).fetchall()
    )
    assert saved == {
        "Rosa": auth.ids[ROSA],
        "Beto": auth.ids[BETO],
        "Ana": None,
    }
    assert one(conn, "select count(*) from public.location where tenant_id = %s", s.tenant_id) == 1


def test_a_border_tax_zone_sets_the_iva_to_8_percent(conn: psycopg.Connection[Any]) -> None:
    s = onboard(
        conn,
        make(tenant={"name": f"Frontera TM-152 {TAG}", "tax_zone": "border"}),
        operator=OPERATOR,
    )
    q = "select settings ->> 'default_tax_rate' from public.tenant where id = %s"
    assert one(conn, q, s.tenant_id) == "0.08"
    # An account belongs to one tenant: the second restaurant has its own owner.
    owner = [{"name": "Eva", "email": f"eva-{TAG}@example.com", "role": "owner"}]
    general = onboard(
        conn, make(tenant={"name": f"General TM-152 {TAG}"}, users=owner), operator=OPERATOR
    )
    assert one(conn, q, general.tenant_id) == "0.16"


def test_a_rerun_creates_updates_and_invites_nothing_and_keeps_the_settings(
    conn: psycopg.Connection[Any],
) -> None:
    auth = FakeAuth()
    first = onboard(conn, make(), operator=OPERATOR, inviter=auth)
    conn.execute(
        "update public.tenant set settings = settings || %s where id = %s",
        (Jsonb({"card_fee_pct": "2.9"}), first.tenant_id),
    )
    second = onboard(
        conn, rerun(first, tenant={"tax_zone": "border"}), operator=OPERATOR, inviter=auth
    )
    assert {c.action for c in second.changes} == {"unchanged"}, "0 created, 0 updated"
    assert len(auth.invited) == 2, "no new invitation"
    assert second.audit_rows == 0
    assert any("Rosa" in n and "already invited" in n for n in second.notes)
    q = (
        "select settings ->> 'card_fee_pct', settings ->> 'default_tax_rate'"
        " from public.tenant where id = %s"
    )
    assert conn.execute(q, (first.tenant_id,)).fetchone() == ("2.9", "0.16"), "settings untouched"


def test_a_user_without_a_phone_has_no_whatsapp_and_is_found_by_email_on_a_rerun(
    conn: psycopg.Connection[Any],
) -> None:
    first = onboard(conn, make(), operator=OPERATOR, inviter=FakeAuth())
    whatsapp = (
        "select count(*) from public.channel_identity c join public.app_user u on u.id = c.user_id"
        " where u.name = %s"
    )
    assert one(conn, whatsapp, "Rosa") == 0 and one(conn, whatsapp, "Ana") == 1
    count = "select count(*) from public.app_user where email = any(%s)"
    users = one(conn, count, [ROSA, BETO])
    again = onboard(conn, rerun(first), operator=OPERATOR, inviter=FakeAuth())
    assert {c.action for c in again.changes} == {"unchanged"}
    assert one(conn, count, [ROSA, BETO]) == users == 2


def test_a_dry_run_invites_nobody_and_a_member_with_an_account_is_not_invited_again(
    conn: psycopg.Connection[Any],
) -> None:
    first = onboard(conn, make(), operator=OPERATOR)  # no inviter: a dry run
    assert any("would be invited" in n for n in first.notes)
    assert one(conn, "select count(*) from public.app_user where email = %s", ROSA) == 1
    assert one(conn, "select auth_user_id from public.app_user where email = %s", ROSA) is None
    known = uuid4()  # an account the member already has: set by an earlier invitation, not by email
    conn.execute("update public.app_user set auth_user_id = %s where name = 'Rosa'", (known,))
    auth = FakeAuth()
    onboard(conn, rerun(first), operator=OPERATOR, inviter=auth)
    assert auth.invited == [BETO], "Rosa already has her account"
    q = "select auth_user_id from public.app_user where name = 'Rosa'"
    assert one(conn, q) == known


def test_a_failed_invitation_raises_and_the_cli_saves_nothing(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    url = os.environ.get("MERMIA_DB_URL")
    if not url:
        pytest.skip("MERMIA_DB_URL is not set")
    name = f"Taquería Fallida {uuid4()}"
    path = tmp_path / "spec.json"
    path.write_text(json.dumps({**SPEC, "tenant": {"name": name}}))
    auth = FakeAuth(fail_on=BETO)
    assert cli.main([str(path), "--operator", OPERATOR, "--db-url", url], inviter=auth) == 1
    assert "rolled back" in capsys.readouterr().err
    with psycopg.connect(url) as c:
        assert one(c, "select count(*) from public.tenant where name = %s", name) == 0


def test_the_audit_holds_no_email(conn: psycopg.Connection[Any]) -> None:
    s = onboard(conn, make(), operator=OPERATOR, inviter=FakeAuth())
    rows = conn.execute(
        "select action, coalesce(before::text, '') || coalesce(after::text, '')"
        " from public.audit_log where tenant_id = %s",
        (s.tenant_id,),
    ).fetchall()
    assert any(a == "admin.invite.update" for a, _ in rows)
    assert not any("@" in text for _, text in rows)
