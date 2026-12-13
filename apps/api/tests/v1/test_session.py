"""TM-148: the token check, the error body and the page cursor, without a database."""

import datetime as dt
from collections.abc import Iterator
from uuid import UUID, uuid4

import jwt
import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from v1_rig import ISSUER, KEY, VERIFIER, token

from mermia_api.main import app
from mermia_api.v1 import pin_tokens
from mermia_api.v1.errors import ApiError
from mermia_api.v1.pages import after, page
from mermia_api.v1.session import Caller, TokenVerifier, token_verifier
from tamal_contracts.identity import SessionKind
from tamal_contracts.permissions import Permission, Role, pin_session_permissions

SUB = uuid4()


def test_a_supabase_token_gives_its_subject() -> None:
    assert VERIFIER.subject(token(SUB)) == SUB


@pytest.mark.parametrize(
    "bad",
    [
        {"exp": dt.datetime.now(dt.UTC) - dt.timedelta(minutes=1)},
        {"aud": "anon"},
        {"iss": "http://elsewhere/auth/v1"},
        {"sub": None},
        {"sub": "not-a-uuid"},
        {"exp": None},
    ],
    ids=["expired", "audience", "issuer", "no-sub", "bad-sub", "no-exp"],
)
def test_a_token_that_does_not_check_is_unauthenticated(bad: dict[str, object]) -> None:
    with pytest.raises(ApiError) as e:
        VERIFIER.subject(token(SUB, **bad))
    assert (e.value.status, e.value.body.code) == (401, "unauthenticated")


def test_another_key_is_unauthenticated() -> None:
    other = TokenVerifier(lambda _t: ec.generate_private_key(ec.SECP256R1()).public_key(), ISSUER)
    with pytest.raises(ApiError):
        other.subject(token(SUB))


def test_a_symmetric_token_is_refused() -> None:
    """HS256 signed with anything: never accepted, whatever the key lookup returns."""
    hs = jwt.encode(
        {"sub": str(SUB), "aud": "authenticated", "iss": ISSUER, "exp": 4102444800},
        "secret-of-at-least-thirty-two-bytes!!",
        algorithm="HS256",
    )
    lax = TokenVerifier(lambda _t: "secret-of-at-least-thirty-two-bytes!!", ISSUER)
    with pytest.raises(ApiError):
        lax.subject(hs)
    assert KEY  # the ES256 rig is not what refused it


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_no_token_answers_401_with_the_error_body(client: TestClient) -> None:
    r = client.get("/v1/me")
    assert r.status_code == 401
    error = r.json()["error"]
    assert error["code"] == "unauthenticated"
    assert error["message_es"]
    assert len(error["request_id"]) == 32


def test_a_bad_token_answers_401(client: TestClient) -> None:
    r = client.get("/v1/me", headers={"Authorization": "Bearer nonsense"})
    assert (r.status_code, r.json()["error"]["code"]) == (401, "unauthenticated")


def test_an_unknown_route_answers_the_error_body(client: TestClient) -> None:
    r = client.get("/v1/nothing-here")
    assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found")


def test_a_page_cursor_goes_round_trip() -> None:
    ids = sorted(uuid4() for _ in range(3))
    first = page(ids, 2, lambda x: x)
    assert first.items == ids[:2]
    assert first.next_cursor is not None
    assert after(first.next_cursor) == ids[1]
    assert page(ids, 3, lambda x: x).next_cursor is None
    assert after(None) == UUID(int=0)


def test_a_cursor_the_api_did_not_write_answers_422() -> None:
    with pytest.raises(ApiError) as e:
        after("!!")
    assert e.value.status == 422


def test_a_pin_session_writes_nothing_and_never_reaches_the_database(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#590: a PIN session reads; any write is `403` before a connection is opened."""
    monkeypatch.setenv("MERMIA_DB_URL", "postgresql://nobody@127.0.0.1:1/none")
    pin = {"Authorization": "Bearer tamal_pin_" + "a" * 43}
    for method, path in (("POST", "/v1/menu/items"), ("PATCH", f"/v1/locations/{uuid4()}")):
        r = client.request(method, path, json={}, headers=pin)
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), path


def test_a_pin_token_of_another_shape_or_past_the_lookup_cap_opens_no_connection(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#590: a malformed PIN token is `401`, and with every lookup connection in use a
    well-formed one is `503` with `Retry-After`, both before any connection is opened."""
    monkeypatch.setenv("MERMIA_DB_URL", "postgresql://nobody@127.0.0.1:1/none")
    monkeypatch.setenv("TAMAL_POS_DB_CONNECTIONS", "1")
    malformed = client.get("/v1/me", headers={"Authorization": "Bearer tamal_pin_short"})
    assert (malformed.status_code, malformed.json()["error"]["code"]) == (401, "unauthenticated")
    pin_tokens.lookup_slots.cache_clear()
    slots = pin_tokens.lookup_slots()
    assert slots.acquire(blocking=False)
    try:
        busy = client.get("/v1/me", headers={"Authorization": "Bearer tamal_pin_" + "b" * 43})
        assert (busy.status_code, busy.json()["error"]["code"]) == (503, "unavailable")
        assert busy.headers["Retry-After"] == "2"
    finally:
        slots.release()
        pin_tokens.lookup_slots.cache_clear()


def test_a_pin_token_lookup_the_database_cannot_answer_is_503(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#590: a lookup past its statement timeout, or a connect refused for a while, is `503`
    with `Retry-After`, as on the POS routes; never a bare `500`."""
    monkeypatch.setenv("MERMIA_DB_URL", "postgresql://nobody@127.0.0.1:1/none")
    pin = {"Authorization": "Bearer tamal_pin_" + "c" * 43}

    def canceled(_url: str) -> None:
        raise psycopg.errors.QueryCanceled("canceling statement due to statement timeout")

    for connect in (pin_tokens._connect, canceled):  # port 1 refuses the connection
        monkeypatch.setattr(pin_tokens, "_connect", connect)
        r = client.get("/v1/me", headers=pin)
        assert (r.status_code, r.json()["error"]["code"]) == (503, "unavailable")
        assert r.headers["Retry-After"] == str(pin_tokens.RETRY_AFTER)


def test_a_pin_callers_claims_name_no_account_and_hold_the_fewer_permissions() -> None:
    """#590: no `sub` and no `app_user_id` (no database writer takes it), the device's location
    alone, and `session: pin` (`app.has_permission` withholds the excluded permissions)."""
    staff, place = uuid4(), uuid4()
    caller = Caller(
        user_id=staff,
        user_name="Lupita",
        user_email=None,
        tenant_id=uuid4(),
        tenant_name="Taquería",
        role=Role.manager,
        all_locations=False,
        location_ids=(place,),
        session=SessionKind.pin,
        staff_id=staff,
        device_id=uuid4(),
    )
    claims = caller.claims(None)
    assert "sub" not in claims and "app_user_id" not in claims
    assert (claims["session"], claims["location_ids"]) == ("pin", [str(place)])
    assert caller.permissions == pin_session_permissions(Role.manager)
    assert Permission.staff_manage not in caller.permissions
