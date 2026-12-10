"""TM-152: the CLI with a fake Supabase Auth, and the real client against a local fake server.
No database, no network beyond 127.0.0.1."""

import json
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread
from typing import ClassVar
from uuid import UUID, uuid4

import pytest

from mermia_api.admin import cli
from mermia_api.admin.invite import InviteError, SupabaseInviter
from mermia_api.admin.onboard import Change, Summary

OPERATOR = "test-operator"
SPEC = {
    "tenant": {"name": "Taquería La Prueba"},
    "locations": [{"name": "Centro", "closed_days": []}],
    "users": [{"name": "Ana", "email": "ana@example.com", "role": "owner"}],
}
ARGV = ["--operator", OPERATOR, "--db-url", "postgresql:///x"]


class FakeInviter:
    def invite(self, email: str) -> UUID:
        return uuid4()


@pytest.fixture
def spec_path(tmp_path: Path) -> str:
    path = tmp_path / "spec.json"
    path.write_text(json.dumps(SPEC))
    return str(path)


def test_the_cli_hands_its_inviter_to_the_run(
    spec_path: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    seen: list[object] = []

    def run(args: object, spec: object, inviter: object) -> Summary:
        seen.append(inviter)
        change = Change("tenant", "Taquería La Prueba", "created", uuid4())
        return Summary(uuid4(), uuid4(), "Taquería La Prueba", (change,), ("Ana: invitado",), 1)

    monkeypatch.setattr(cli, "run", run)
    fake = FakeInviter()
    assert cli.main([spec_path, *ARGV], inviter=fake) == 0
    assert seen == [fake]
    assert "Ana: invitado" in capsys.readouterr().out


def test_a_failed_invitation_exits_1_saying_nothing_was_saved(
    spec_path: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def run(args: object, spec: object, inviter: object) -> Summary:
        raise InviteError("Supabase Auth refused the invitation (HTTP 422, email_exists)")

    monkeypatch.setattr(cli, "run", run)
    assert cli.main([spec_path, *ARGV], inviter=FakeInviter()) == 1
    err = capsys.readouterr().err
    assert "nothing saved" in err and "HTTP 422" in err and "ana@example.com" not in err


def test_the_real_inviter_names_the_missing_variables(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TAMAL_SUPABASE_URL", raising=False)
    monkeypatch.delenv("TAMAL_SUPABASE_SERVICE_ROLE_KEY", raising=False)
    with pytest.raises(InviteError, match="TAMAL_SUPABASE_SERVICE_ROLE_KEY"):
        SupabaseInviter().invite("a@example.com")


USER_ID = "3f2c7c1e-5a3b-4c53-9a43-0c1d2e3f4a5b"
KEY = "fake-key-for-the-test"


class _Auth(BaseHTTPRequestHandler):
    seen: ClassVar[list[tuple[str, dict[str, str], bytes]]] = []
    status: ClassVar[int] = 200

    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers["Content-Length"]))
        _Auth.seen.append((self.path, {k.lower(): v for k, v in self.headers.items()}, body))
        self.send_response(_Auth.status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        ok = _Auth.status == 200
        answer = {"id": USER_ID} if ok else {"error_code": "email_exists", "msg": KEY}
        self.wfile.write(json.dumps(answer).encode())

    def log_message(self, format: str, *args: object) -> None:
        pass


@pytest.fixture
def auth(monkeypatch: pytest.MonkeyPatch) -> Iterator[type[_Auth]]:
    server = HTTPServer(("127.0.0.1", 0), _Auth)
    Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("TAMAL_SUPABASE_URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setenv("TAMAL_SUPABASE_SERVICE_ROLE_KEY", KEY)
    _Auth.seen, _Auth.status = [], 200
    yield _Auth
    server.shutdown()


def test_the_real_inviter_posts_the_invite_and_returns_the_user_id(auth: type[_Auth]) -> None:
    assert SupabaseInviter().invite("a@example.com") == UUID(USER_ID)
    ((path, headers, body),) = auth.seen
    assert path == "/auth/v1/invite" and json.loads(body) == {"email": "a@example.com"}
    assert headers["apikey"] == KEY and headers["authorization"] == f"Bearer {KEY}"


def test_a_refused_invitation_says_the_status_and_code_only(auth: type[_Auth]) -> None:
    auth.status = 422
    with pytest.raises(InviteError) as refused:
        SupabaseInviter().invite("a@example.com")
    assert str(refused.value) == "Supabase Auth refused the invitation (HTTP 422, email_exists)"
