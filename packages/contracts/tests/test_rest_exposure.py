"""Exposure through PostgREST and GraphQL against the local Supabase stack (spec 7.2.5).

Needs MERMIA_DB_URL (to insert and remove fixtures), MERMIA_API_URL and MERMIA_API_KEY (the local
values printed by `supabase status -o env`) and MERMIA_SIGNING_KEYS_FILE (the local ES256 key file
from scripts/setup_local_signing_key.sh, which the stack signs session tokens with; TM-451). Local
stack only: the key is a throwaway test key. Nothing here touches a remote database.
"""

import json
import os
import secrets
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from functools import cache
from typing import Any

import jwt
import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

pytestmark = [pytest.mark.rest, pytest.mark.db]

TA = "aaaaaaaa-0000-7000-8000-0000000000e1"
TB = "bbbbbbbb-0000-7000-8000-0000000000e2"
A1 = "a1a1a1a1-0000-7000-8000-0000000000e1"
A2 = "a2a2a2a2-0000-7000-8000-0000000000e2"
B1 = "b1b1b1b1-0000-7000-8000-0000000000e3"
SECRET_FILE = "secret-file-do-not-leak.xlsx"
SECRET_PHONE = "+5215599990001"
SECRET_CONFIG = "secret-config-do-not-leak"
X_TABLES = [
    "app_user", "channel_identity", "consent_log", "membership", "raw_file",
    "report_run", "external_ref", "conversation", "llm_usage", "message_log",
    "dish_cost_backfill", "device_pairing_code", "sync_counter", "sync_change",
]  # fmt: skip


def env(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        pytest.skip(f"{name} is not set")
    return value


@cache
def local_key() -> tuple[Any, str]:
    """The stack's ES256 private key and its `kid`, from the file `signing_keys_path` names."""
    path = env("MERMIA_SIGNING_KEYS_FILE")
    with open(path, encoding="utf-8") as file:
        jwk = json.load(file)[0]
    if jwk.get("alg") != "ES256":
        pytest.fail(f"{path} does not hold an ES256 key first")
    return jwt.PyJWK(jwk).key, jwk["kid"]


def mint(claims: dict[str, Any], key: Any = None, algorithm: str = "ES256") -> str:
    """A token as Supabase Auth signs it; `key` or `algorithm` make a forgery (`none`: unsigned)."""
    local, kid = local_key()
    payload = {"exp": int(time.time()) + 300, **claims}
    signing = local if key is None and algorithm == "ES256" else key
    return jwt.encode(payload, signing, algorithm=algorithm, headers={"kid": kid})


def token(
    tenant: str = TA, locations: list[str] | str | None = "all", app_role: str | None = "owner"
) -> str:
    claims: dict[str, Any] = {"role": "authenticated", "tenant_id": tenant}
    if app_role is not None:
        claims["app_role"] = app_role
    if locations != "absent":
        claims["location_ids"] = None if locations == "all" else locations
    return mint(claims)


def call(
    path: str,
    bearer: str,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    base: str = "/rest/v1/",
) -> tuple[int, str]:
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(
        env("MERMIA_API_URL") + base + path,
        data=data,
        method=method,
        headers={
            "apikey": env("MERMIA_API_KEY"),
            "Authorization": f"Bearer {bearer}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()


USER = "0e5e0000-0000-7000-8000-0000000000e1"
SRC = "5c5c0000-0000-7000-8000-0000000000e1"
FILE = "f11e0000-0000-7000-8000-0000000000e1"
B_CENTRO = "ba7c0000-0000-7000-8000-0000000000e1"
B_POLANCO = "ba7c0000-0000-7000-8000-0000000000e2"


@pytest.fixture(scope="module")
def fixtures() -> Iterator[None]:
    url = env("MERMIA_DB_URL")
    env("MERMIA_API_URL")
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute("set session_replication_role = replica")
        statements = [
            (
                "insert into public.tenant (id, name) values (%s, 'REST A'), (%s, 'REST B')",
                (TA, TB),
            ),
            (
                (
                    "insert into public.location (tenant_id, id, name, timezone) values "
                    "(%s, %s, 'Centro', 'America/Mexico_City'), "
                    "(%s, %s, 'Polanco', 'America/Mexico_City'), "
                    "(%s, %s, 'B uno', 'America/Mexico_City')"
                ),
                (TA, A1, TA, A2, TB, B1),
            ),
            (
                "insert into public.app_user (id, name, phone_e164) values (%s, 'Laura', %s)",
                (USER, SECRET_PHONE),
            ),
            (
                (
                    "insert into public.source (id, tenant_id, location_id, kind, config) "
                    "values (%s, %s, %s, 'sr_report', %s::jsonb)"
                ),
                (SRC, TA, A1, json.dumps({"k": SECRET_CONFIG})),
            ),
            (
                (
                    "insert into public.raw_file (id, tenant_id, storage_path, sha256, filename) "
                    "values (%s, %s, 'raw/x', repeat('c', 64), %s)"
                ),
                (FILE, TA, SECRET_FILE),
            ),
            (
                (
                    "insert into public.import_batch "
                    "(id, tenant_id, source_id, raw_file_id, location_id, parser, slice_key, "
                    "applied_by) values "
                    "(%s, %s, %s, %s, %s, 'sr.x@v1', 'rest-centro', %s), "
                    "(%s, %s, %s, null, %s, 'sr.x@v1', 'rest-polanco', null)"
                ),
                (B_CENTRO, TA, SRC, FILE, A1, USER, B_POLANCO, TA, SRC, A2),
            ),
            (
                (
                    "insert into public.import_issue "
                    "(tenant_id, batch_id, severity, code, message_es) values "
                    "(%s, %s, 'info', 'centro_issue', 'Centro'), "
                    "(%s, %s, 'info', 'polanco_issue', 'Polanco')"
                ),
                (TA, B_CENTRO, TA, B_POLANCO),
            ),
            (
                (
                    "insert into public.menu_category (id, tenant_id, name, parent_id) values "
                    "('ca7e0000-0000-7000-8000-0000000000e1', %s, 'Bebidas', null), "
                    "('ca7e0000-0000-7000-8000-0000000000e2', %s, 'Aguas',"
                    " 'ca7e0000-0000-7000-8000-0000000000e1')"
                ),
                (TA, TA),
            ),
        ]
        for sql, params in statements:
            conn.execute(sql, params)
        yield
        for table in (
            "import_issue",
            "import_batch",
            "raw_file",
            "source",
            "menu_category",
            "location",
        ):
            conn.execute(f"delete from public.{table} where tenant_id in (%s, %s)", (TA, TB))
        conn.execute("delete from public.app_user where id = %s", (USER,))
        conn.execute("delete from public.tenant where id in (%s, %s)", (TA, TB))


def test_forged_and_expired_tokens_are_rejected(fixtures: None) -> None:
    claims = {"role": "authenticated", "tenant_id": TA, "location_ids": None}
    # positive control: the stack accepts a token signed with its own ES256 key
    assert call("location?select=name", mint(claims))[0] == 200
    other_key = ec.generate_private_key(ec.SECP256R1())  # same kid, another key
    assert call("location?select=name", mint(claims, other_key))[0] == 401
    assert call("location?select=name", mint(claims, "x" * 40, "HS256"))[0] == 401
    assert call("location?select=name", mint(claims, None, "none"))[0] == 401
    assert call("location?select=name", mint({**claims, "exp": 1}))[0] == 401


def test_a_real_login_is_signed_with_the_local_es256_key(fixtures: None) -> None:
    # TM-451: Auth itself signs with the key file, not only PostgREST trusting it.
    email = f"tm451-{secrets.token_hex(6)}@example.com"
    login = {"email": email, "password": secrets.token_urlsafe(24)}
    anon = env("MERMIA_API_KEY")
    try:
        assert call("signup", anon, "POST", login, base="/auth/v1/")[0] == 200
        status, body = call("token?grant_type=password", anon, "POST", login, base="/auth/v1/")
        assert status == 200, body[:200]
        session = json.loads(body)["access_token"]
        header = jwt.get_unverified_header(session)
        assert (header["alg"], header["kid"]) == ("ES256", local_key()[1])
        assert call("location?select=name", session)[0] == 200
    finally:
        with psycopg.connect(env("MERMIA_DB_URL"), autocommit=True) as conn:
            conn.execute("delete from auth.users where email = %s", (email,))


@pytest.mark.parametrize("table", X_TABLES)
def test_backend_only_tables_are_refused(fixtures: None, table: str) -> None:
    status, body = call(f"{table}?select=*", token())
    assert status == 403, (table, status, body[:200])
    assert SECRET_PHONE not in body and SECRET_FILE not in body


def test_source_hides_its_secret_columns(fixtures: None) -> None:
    status, body = call("source?select=*", token())
    assert status == 403 and SECRET_CONFIG not in body
    status, body = call("source?select=config", token())
    assert status == 403 and SECRET_CONFIG not in body
    status, body = call("source?select=id,kind", token())
    assert status == 200 and json.loads(body)[0]["kind"] == "sr_report"


@pytest.mark.parametrize(
    "embed",
    [
        "raw_file(*)",
        "applied_by(*)",
        "applied_by:app_user!import_batch_applied_by_fkey(*)",
        "raw_file:raw_file!import_batch_tenant_id_raw_file_id_fkey(*)",
        "source(*)",
    ],
)
def test_embedding_backend_only_or_hidden_data_is_refused(fixtures: None, embed: str) -> None:
    status, body = call(f"import_batch?select=slice_key,{embed}", token())
    assert status == 403 and json.loads(body)["code"] == "42501", (
        embed,
        status,
        body[:200],
    )
    assert SECRET_PHONE not in body and SECRET_FILE not in body and SECRET_CONFIG not in body


def test_embedding_the_readable_columns_of_source_works(fixtures: None) -> None:
    # positive control: the refusals above are about privileges, not about a broken request
    status, body = call("import_batch?select=slice_key,source(id,kind)&order=slice_key", token())
    assert status == 200, body[:200]
    kinds = {r["slice_key"]: r["source"]["kind"] for r in json.loads(body)}
    assert kinds == {"rest-centro": "sr_report", "rest-polanco": "sr_report"}
    assert SECRET_CONFIG not in body


def test_embedding_cannot_reach_a_hidden_table_from_the_other_side(fixtures: None) -> None:
    # An ambiguous relationship is reported (300) before any permission check; a hinted one
    # reaches the privilege layer (403). Either way no data comes back.
    paths = {
        "raw_file?select=*,import_batch(*)": {403},
        "app_user?select=*,import_batch(*)": {300, 403},
        "app_user?select=*,import_batch!import_batch_applied_by_fkey(*)": {403},
    }
    for path, allowed in paths.items():
        status, body = call(path, token())
        assert status in allowed, (path, status, body[:200])
        assert SECRET_PHONE not in body and SECRET_FILE not in body, path


def test_import_issue_follows_its_batch_directly_and_embedded(fixtures: None) -> None:
    centro = token(locations=[A1])
    status, body = call("import_issue?select=code", centro)
    assert status == 200 and [r["code"] for r in json.loads(body)] == ["centro_issue"]
    status, body = call("import_batch?select=slice_key,import_issue(code)", centro)
    assert status == 200
    rows = json.loads(body)
    assert [r["slice_key"] for r in rows] == ["rest-centro"]
    assert [i["code"] for i in rows[0]["import_issue"]] == ["centro_issue"]
    assert "polanco" not in body
    status, body = call("import_issue?select=code,import_batch(slice_key)", centro)
    assert status == 200 and "polanco" not in body
    status, body = call("import_issue?select=code", token(locations="absent"))
    assert status == 200 and json.loads(body) == []
    status, body = call("import_issue?select=code", token(locations=[]))
    assert status == 200 and json.loads(body) == []
    status, body = call("import_issue?select=code", token())
    assert sorted(r["code"] for r in json.loads(body)) == [
        "centro_issue",
        "polanco_issue",
    ]


def test_pos_roles_read_no_imports_over_rest(fixtures: None) -> None:
    # TM-265 security review: main's tables check the role's permission (reports.read here), so a
    # cashier, waiter or kitchen token reads none of the owner's import batches or their issues.
    status, body = call("import_batch?select=slice_key", token())
    assert status == 200 and len(json.loads(body)) == 2
    for role in ("cashier", "waiter", "kitchen", None):
        for path in ("import_batch?select=slice_key", "import_issue?select=code"):
            status, body = call(path, token(app_role=role))
            assert status == 200 and json.loads(body) == [], (role, path, body[:200])


def test_other_tenants_see_nothing(fixtures: None) -> None:
    status, body = call("import_issue?select=code", token(tenant=TB))
    assert status == 200 and json.loads(body) == []
    status, body = call("location?select=name", token(tenant=TB))
    assert [r["name"] for r in json.loads(body)] == ["B uno"]


def test_writes_are_refused(fixtures: None) -> None:
    row = {"tenant_id": TA, "name": "Injected", "timezone": "America/Mexico_City"}
    assert call("location", token(), "POST", row)[0] == 403
    assert call(f"location?id=eq.{A1}", token(), "PATCH", {"name": "Hacked"})[0] == 403
    assert call(f"location?id=eq.{A1}", token(), "DELETE")[0] == 403
    assert (
        call(
            "audit_log",
            token(),
            "POST",
            {"tenant_id": TA, "actor_kind": "user", "action": "x"},
        )[0]
        == 403
    )


def test_helper_schema_is_not_exposed(fixtures: None) -> None:
    status, body = call("rpc/current_tenant_id", token(), "POST", {})
    assert status in (404, 406), (status, body[:200])
    status, body = call(
        "rpc/set_config",
        token(),
        "POST",
        {"setting_name": "request.jwt.claims", "new_value": "{}", "is_local": False},
    )
    assert status == 404


def test_openapi_lists_no_backend_only_table(fixtures: None) -> None:
    status, body = call("", token())
    if status != 200:
        pytest.skip(f"OpenAPI document not served ({status})")
    paths = set(json.loads(body).get("paths", {}))
    assert {f"/{t}" for t in X_TABLES}.isdisjoint(paths), sorted(paths)
    assert "/location" in paths


def test_graphql_does_not_expose_backend_only_tables_or_secrets(fixtures: None) -> None:
    def graphql(query: str) -> tuple[int, str]:
        return call("", token(), "POST", {"query": query}, base="/graphql/v1")

    # Positive control first: if GraphQL cannot even read a readable table, nothing below
    # proves anything, so the test is reported as skipped (not run), never as passed.
    status, body = graphql("{ locationCollection { edges { node { name } } } }")
    if status != 200 or "Centro" not in body:
        pytest.skip(f"GraphQL does not serve data on this stack ({status}: {body[:120]})")
    _, body = graphql("{ rawFileCollection { edges { node { filename } } } }")
    assert SECRET_FILE not in body
    _, body = graphql("{ sourceCollection { edges { node { config } } } }")
    assert SECRET_CONFIG not in body


def test_a_self_referencing_composite_foreign_key_embeds(fixtures: None) -> None:
    status, body = call("menu_category?select=name,menu_category(name)&order=name", token())
    assert status == 200, body[:200]
    rows = {r["name"]: [c["name"] for c in r["menu_category"]] for r in json.loads(body)}
    assert rows == {"Aguas": [], "Bebidas": ["Aguas"]}
    status, body = call("menu_category?select=name,menu_category(name)", token(tenant=TB))
    assert status == 200 and json.loads(body) == []
