"""TM-618: the manager's password sign-in goes through the API to Supabase Auth, with the public
key added on the way, so the hosted page never holds it and needs no CORS."""

import io
import json
import urllib.error
import urllib.request
from collections.abc import Iterator
from email.message import Message
from typing import Any

import pytest
from fastapi.testclient import TestClient

from mermia_api import auth_proxy
from mermia_api.main import app

URL = "https://proj.supabase.co"
KEY = "anon-public-key"
CREDS = {"email": "a@b.mx", "password": "hunter2"}
PATH = "/auth/v1/token?grant_type=password"


class Upstream:
    def __init__(self) -> None:
        self.sent: list[urllib.request.Request] = []
        self.status = 200
        self.body: dict[str, Any] = {"access_token": "t", "expires_in": 3600, "refresh_token": "r"}
        self.fail: Exception | None = None

    def __call__(self, request: urllib.request.Request, timeout: float) -> Any:
        self.sent.append(request)
        assert timeout <= 15
        if self.fail:
            raise self.fail
        if self.status >= 400:
            raise urllib.error.HTTPError(
                request.full_url,
                self.status,
                "x",
                Message(),
                io.BytesIO(b'{"secret":"leak"}'),
            )
        return io.BytesIO(json.dumps(self.body).encode())


@pytest.fixture
def upstream(monkeypatch: pytest.MonkeyPatch) -> Iterator[Upstream]:
    fake = Upstream()
    monkeypatch.setattr(auth_proxy, "_open", fake)
    monkeypatch.setenv("TAMAL_SUPABASE_URL", URL)
    monkeypatch.setenv("TAMAL_SUPABASE_ANON_KEY", KEY)
    auth_proxy.reset()
    yield fake
    auth_proxy.reset()


def test_a_sign_in_reaches_supabase_with_the_public_key_and_returns_the_session(
    upstream: Upstream,
) -> None:
    response = TestClient(app).post(PATH, json=CREDS, headers={"apikey": "forged", "cookie": "c"})

    assert response.status_code == 200
    assert response.json()["access_token"] == "t"
    (sent,) = upstream.sent
    assert sent.full_url == f"{URL}/auth/v1/token?grant_type=password"
    assert sent.get_header("Apikey") == KEY
    assert sent.get_header("Authorization") is None and sent.get_header("Cookie") is None
    assert json.loads(sent.data) == CREDS  # type: ignore[arg-type]


def test_only_the_password_grant_goes_through(upstream: Upstream) -> None:
    client = TestClient(app)
    for path in (
        "/auth/v1/token?grant_type=refresh_token",
        "/auth/v1/token",
        "/auth/v1/token?grant_type=password&x=1",
    ):
        assert client.post(path, json=CREDS).status_code in (400, 404, 422), path
    for path in ("/auth/v1/admin/users", "/auth/v1/signup", "/auth/v1/invite"):
        # 404, or 405 when a local build makes the app's GET catch-all match the path
        assert client.post(path, json=CREDS).status_code in (404, 405), path
    assert client.get(PATH).status_code in (404, 405)  # 404 when a local build is beside the API
    assert upstream.sent == []


def test_a_wrong_password_is_400_or_401_without_supabases_words(upstream: Upstream) -> None:
    for status in (400, 401):
        upstream.status = status
        response = TestClient(app).post(PATH, json=CREDS)
        assert response.status_code == status
        assert "leak" not in response.text


def test_any_other_upstream_failure_is_502_and_the_page_can_tell(upstream: Upstream) -> None:
    for status in (500, 403, 404, 422):
        upstream.status = status
        assert TestClient(app).post(PATH, json=CREDS).status_code == 502, status
    upstream.status = 200
    upstream.fail = TimeoutError()
    assert TestClient(app).post(PATH, json=CREDS).status_code == 502
    upstream.fail = None
    upstream.body = {"nope": 1}
    assert TestClient(app).post(PATH, json=CREDS).status_code == 502


def test_without_the_key_the_route_says_so_and_calls_nobody(
    upstream: Upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("TAMAL_SUPABASE_ANON_KEY")

    response = TestClient(app).post(PATH, json=CREDS)

    assert response.status_code == 503
    assert upstream.sent == []


def test_the_body_is_only_an_email_and_a_password(upstream: Upstream) -> None:
    client = TestClient(app)
    for body in (
        {"email": "a@b.mx"},
        {**CREDS, "extra": "x"},
        {"email": "a" * 400, "password": "p"},
        {"email": "a@b.mx", "password": "p" * 300},
        {"email": 1, "password": "p"},
    ):
        assert client.post(PATH, json=body).status_code == 422, body
    assert upstream.sent == []


def test_one_address_cannot_hammer_the_sign_in(upstream: Upstream) -> None:
    client = TestClient(app)
    answers = [client.post(PATH, json=CREDS).status_code for _ in range(auth_proxy.MOST + 3)]

    assert answers[: auth_proxy.MOST] == [200] * auth_proxy.MOST
    assert set(answers[auth_proxy.MOST :]) == {429}
    refused = client.post(PATH, json=CREDS)
    assert int(refused.headers["retry-after"]) >= 1
    assert len(upstream.sent) == auth_proxy.MOST


def test_each_address_has_its_own_count(upstream: Upstream) -> None:
    for _ in range(auth_proxy.MOST):
        assert auth_proxy._count("203.0.113.1") is None
    assert auth_proxy._count("203.0.113.1") is not None
    assert auth_proxy._count("203.0.113.2") is None
    # an IPv6 subscriber counts as one /64
    for _ in range(auth_proxy.MOST):
        assert auth_proxy._count("2001:db8:1:2::1") is None
    assert auth_proxy._count("2001:db8:1:2:ffff::9") is not None
