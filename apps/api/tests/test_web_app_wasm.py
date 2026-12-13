"""TM-142: the hosted app can run its local database (SQLite compiled to WebAssembly)."""

from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from mermia_api import web_app


def _client(tmp_path: Path) -> TestClient:
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "sqlite3-abc123.wasm").write_bytes(b"\0asm\1\0\0\0")
    (tmp_path / "index.html").write_text("<!doctype html>")
    app = FastAPI()
    web_app.install(app, tmp_path)
    return TestClient(app)


def test_the_page_may_compile_webassembly_and_nothing_else_is_loosened(tmp_path: Path) -> None:
    csp = _client(tmp_path).get("/").headers["content-security-policy"]
    directives = dict(d.strip().split(" ", 1) for d in csp.split(";"))
    # 'wasm-unsafe-eval' lets the page compile WebAssembly; it allows no eval() of JavaScript.
    assert directives["script-src"] == "'self' 'wasm-unsafe-eval'"
    assert directives["worker-src"] == "'self' blob:"
    assert "unsafe-eval'" not in csp.replace("'wasm-unsafe-eval'", "")


def test_a_wasm_file_is_served_as_webassembly(tmp_path: Path) -> None:
    """Browsers compile a streamed module only with this type, whatever the host's own table."""
    answer = _client(tmp_path).get("/assets/sqlite3-abc123.wasm")
    assert answer.status_code == 200
    assert answer.headers["content-type"] == "application/wasm"
    assert answer.content == b"\0asm\1\0\0\0"
