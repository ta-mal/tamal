"""TM-618: the API serves the tablet's built web app on its own origin."""

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from mermia_api import web_app
from mermia_api.main import app as real_app
from mermia_api.v1 import errors

INDEX = "<!doctype html><div id=root></div>"
LONG = "public, max-age=31536000, immutable"


@pytest.fixture
def dist(tmp_path: Path) -> Path:
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "index-abc123.js").write_text("console.log(1)")
    (tmp_path / "index.html").write_text(INDEX)
    (tmp_path / "favicon.svg").write_text("<svg/>")
    (tmp_path.parent / "secret.txt").write_text("outside the build")
    return tmp_path


@pytest.fixture
def client(dist: Path) -> TestClient:
    app = FastAPI()
    errors.install(app)  # as main.py does, before the app's routes are added

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/v1/ping")
    def ping() -> dict[str, str]:
        return {"pong": "yes"}

    web_app.install(app, dist)
    return TestClient(app)


def test_an_index_that_links_outside_the_build_is_never_served(tmp_path: Path) -> None:
    """TM-640: the page of every app route is index.html; a link must not leak a host file."""
    build = tmp_path / "build"
    build.mkdir()
    (tmp_path / "host-secret.txt").write_text("DATABASE_URL=secret")
    (build / "index.html").symlink_to(tmp_path / "host-secret.txt")
    app = FastAPI()
    errors.install(app)
    web_app.install(app, build)
    answer = TestClient(app).get("/gerente")
    assert "secret" not in answer.text
    assert answer.status_code == 404


def test_the_routers_own_answers_are_not_the_apps(client: TestClient) -> None:
    """With a build beside the API, only a GET or HEAD miss outside the API's paths is the app's."""
    for method in ("post", "put", "patch", "delete"):
        miss = getattr(client, method)("/v1/nope")
        assert miss.status_code == 404, method
        assert miss.json()["error"]["code"] == "not_found", method  # the contract's error body
    wrong_method = client.post("/v1/ping")
    assert wrong_method.status_code == 405  # the router's own, as without a build
    slash = client.get("/v1/ping/", follow_redirects=False)
    assert (slash.status_code, slash.headers["location"].endswith("/v1/ping")) == (307, True)
    assert client.post("/v1/ping/", follow_redirects=False).status_code == 307
    assert client.get("/v1/nope").json()["error"]["code"] == "not_found"


def test_the_apis_own_routes_keep_priority(client: TestClient) -> None:
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/v1/ping").json() == {"pong": "yes"}


def test_unknown_api_paths_stay_404_never_the_app(client: TestClient) -> None:
    for path in ("/v1/nope", "/v1", "/auth/v1/nope", "/auth/v1", "/health/x"):
        response = client.get(path)
        assert response.status_code == 404, path
        assert INDEX not in response.text, path


def test_the_apps_routes_fall_back_to_index_html_that_is_never_cached(client: TestClient) -> None:
    for path in ("/", "/manager/staff", "/pair"):
        response = client.get(path)
        assert response.status_code == 200, path
        assert response.text == INDEX
        assert response.headers["cache-control"] == "no-cache"
        assert response.headers["content-type"].startswith("text/html")


def test_hashed_assets_are_cached_for_a_year(client: TestClient) -> None:
    response = client.get("/assets/index-abc123.js")
    assert response.status_code == 200
    assert response.headers["cache-control"] == LONG


def test_other_files_are_revalidated_and_a_missing_file_is_404_not_html(
    client: TestClient,
) -> None:
    assert client.get("/favicon.svg").headers["cache-control"] == "no-cache"
    for path in ("/assets/old-deadbeef.js", "/missing.png"):
        assert client.get(path).status_code == 404, path


def test_nothing_outside_the_build_is_served(client: TestClient) -> None:
    for path in (
        "/../secret.txt",
        "/%2e%2e/secret.txt",
        "/assets/../../secret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
    ):
        response = client.get(path)
        assert "outside the build" not in response.text, path


def test_the_page_carries_its_security_headers(client: TestClient) -> None:
    headers = client.get("/").headers
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["x-frame-options"] == "DENY"
    assert "frame-ancestors 'none'" in headers["content-security-policy"]
    assert "default-src 'self'" in headers["content-security-policy"]
    assert "camera=(self)" in headers["permissions-policy"]


def test_the_page_may_call_the_sign_in_project_and_nobody_else(
    dist: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def csp(url: str | None) -> str:
        if url is None:
            monkeypatch.delenv("TAMAL_SUPABASE_URL", raising=False)
        else:
            monkeypatch.setenv("TAMAL_SUPABASE_URL", url)
        app = FastAPI()
        web_app.install(app, dist)
        return TestClient(app).get("/").headers["content-security-policy"]

    assert "connect-src 'self' https://proj.supabase.co;" in csp("https://proj.supabase.co/path")
    assert "connect-src 'self';" in csp(None)
    assert "connect-src 'self';" in csp("javascript:alert(1)")
    assert "connect-src 'self';" in csp("https://")


def test_a_404_a_route_raises_itself_is_not_swallowed_by_the_app(dist: Path) -> None:
    from starlette.exceptions import HTTPException

    app = FastAPI()
    errors.install(app)

    @app.get("/thing/{name}")
    def thing(name: str) -> None:
        raise HTTPException(404)

    web_app.install(app, dist)
    client = TestClient(app)

    assert client.get("/thing/x").json()["error"]["code"] == "not_found"
    assert client.get("/nothing-here").text == INDEX  # an unanswered path is still the app's


def test_a_path_that_cannot_name_a_file_is_404_not_a_server_error(client: TestClient) -> None:
    for path in ("/a%00b", "/" + "x" * 5000):
        assert client.get(path).status_code == 404, path[:20]


def test_only_get_and_head_reach_the_app(client: TestClient) -> None:
    assert client.post("/manager").status_code in (404, 405)
    assert client.head("/").status_code == 200


def test_without_a_build_nothing_is_added(tmp_path: Path) -> None:
    app = FastAPI()
    web_app.install(app, tmp_path / "not-built")
    assert TestClient(app).get("/").status_code == 404


def test_the_real_service_keeps_its_routes_whether_or_not_a_build_sits_beside_it() -> None:
    client = TestClient(real_app)  # a local `pnpm build` may have made apps/app/dist
    assert client.get("/health").status_code == 200
    assert client.get("/v1/health").status_code == 200
    assert client.get("/v1/not-a-route").status_code == 404
    assert "<html" not in client.get("/v1/not-a-route").text


def test_the_real_app_serves_a_build_found_through_tamal_app_dir(
    dist: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """TM-642: the service as it starts (main.py reads `TAMAL_APP_DIR` at import) serves the
    build, so CI proves it and not only the Deploy workflow's check on staging."""
    import importlib

    from mermia_api import main

    monkeypatch.setenv(web_app.DIST_ENV, str(dist))
    try:
        client = TestClient(importlib.reload(main).app)
        page = client.get("/gerente")
        assert (page.status_code, page.text) == (200, INDEX)
        assert client.get("/assets/index-abc123.js").text == "console.log(1)"
        assert client.get("/health").json()["status"] == "ok"
        assert client.get("/v1/not-a-route").status_code == 404
    finally:
        monkeypatch.delenv(web_app.DIST_ENV)
        importlib.reload(main)
