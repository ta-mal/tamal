"""The deploy config keeps the go-live rules (docs/decisions/go-live.md, TM-151).

Reads render.yaml and .github/workflows/deploy.yml; no network, no database.
"""

import re
import subprocess
from pathlib import Path
from typing import Any

import pytest
import smoke_health
import yaml

from tamal_contracts import API_VERSION

ROOT = Path(__file__).resolve().parents[2]
SERVICE_SOURCES = [ROOT / "apps/api/src", *(ROOT / "packages").glob("*/src")]
# Read by code the API service does not run on the host, or set by Render itself.
NOT_ON_THE_HOST = {
    "TAMAL_SERVER_SECRET_V",  # a prefix: the host sets TAMAL_SERVER_SECRET_V1
    "TAMAL_SUPABASE_SERVICE_ROLE_KEY",  # the onboarding script's (an operator's machine, TM-152)
    "TAMAL_APP_DIR",  # a local run's override of where the built app is; the host uses the default
}


def _blueprint() -> dict[str, Any]:
    return yaml.safe_load((ROOT / "render.yaml").read_text())  # type: ignore[no-any-return]


def _services() -> list[dict[str, Any]]:
    services = _blueprint()["services"]
    assert services, "render.yaml has no services"
    return services  # type: ignore[no-any-return]


def _all_jobs() -> dict[str, Any]:
    return yaml.safe_load((ROOT / ".github/workflows/deploy.yml").read_text())["jobs"]  # type: ignore[no-any-return]


def _deploy_jobs() -> dict[str, Any]:
    """The jobs that migrate and deploy a service (not the app's build and publish jobs)."""
    return {
        name: job
        for name, job in _all_jobs().items()
        if any("supabase db push" in s.get("run", "") for s in job["steps"])
    }


@pytest.mark.parametrize("service", _services(), ids=lambda s: s["name"])
def test_each_service_runs_one_worker_behind_the_proxy_only(service: dict[str, Any]) -> None:
    start = service["startCommand"]
    assert re.search(r"--workers 1(\s|$)", start), "rate limits live in one process (#334)"
    assert "--proxy-headers" in start
    allowed = re.search(r"--forwarded-allow-ips\s+(\S+)", start)
    assert allowed is not None, "trust forwarded headers only from the proxy"
    assert "*" not in allowed.group(1), "never trust forwarded headers from anyone"


@pytest.mark.parametrize("service", _services(), ids=lambda s: s["name"])
def test_each_service_is_checked_on_health_and_deployed_only_by_the_workflow(
    service: dict[str, Any],
) -> None:
    assert service["healthCheckPath"] == "/health"
    assert service["autoDeployTrigger"] == "off", "migrations must run before each deploy"
    assert service["region"] == "virginia", "same region as the Supabase projects"


@pytest.mark.parametrize("service", _services(), ids=lambda s: s["name"])
def test_each_service_declares_every_variable_the_api_reads(service: dict[str, Any]) -> None:
    declared = {v["key"] for v in service["envVars"]}
    read = {
        name
        for src in SERVICE_SOURCES
        for path in src.rglob("*.py")
        for name in re.findall(r'"((?:TAMAL|MERMIA)_[A-Z0-9_]+)"', path.read_text())
    }
    missing = read - declared - NOT_ON_THE_HOST
    assert not missing, f"declare these in render.yaml (or list why not): {sorted(missing)}"


@pytest.mark.parametrize("service", _services(), ids=lambda s: s["name"])
def test_each_service_declares_the_database_url_under_either_name(service: dict[str, Any]) -> None:
    """The code reads TAMAL_DB_URL, else the old MERMIA_DB_URL (TM-128): the host sets one."""
    declared = {v["key"] for v in service["envVars"]}
    assert declared & {"TAMAL_DB_URL", "MERMIA_DB_URL"}, "the host must give the service a db url"


def test_no_deploy_step_loads_the_seed() -> None:
    for name, job in _deploy_jobs().items():
        for step in job["steps"]:
            run = step.get("run", "")
            assert "seed" not in run, f"{name}: demo device tokens must never reach a hosted db"


def test_each_job_migrates_before_it_deploys() -> None:
    for name, job in _deploy_jobs().items():
        runs = [step.get("run", "") for step in job["steps"]]
        migrate = next(i for i, r in enumerate(runs) if "supabase db push" in r)
        deploy = next(i for i, r in enumerate(runs) if "curl" in r and "HOOK" in r)
        smoke = next(i for i, r in enumerate(runs) if "smoke_health.py" in r)
        assert migrate < deploy < smoke, f"{name}: migrate, then deploy, then check"


def test_each_job_makes_the_signing_key_before_it_migrates() -> None:
    # TM-451: the CLI refuses to load config.toml while `signing_keys_path` names a missing file.
    for name, job in _deploy_jobs().items():
        runs = [step.get("run", "") for step in job["steps"]]
        key = next((i for i, r in enumerate(runs) if "setup_local_signing_key.sh" in r), None)
        migrate = next(i for i, r in enumerate(runs) if "supabase db push" in r)
        assert key is not None and key < migrate, f"{name}: make the key file before db push"


def test_the_smoke_check_expects_this_checkouts_api_version() -> None:
    assert smoke_health.expected_version() == API_VERSION


def test_the_smoke_check_needs_the_deployed_commit_before_the_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    answers = {"/health": "old", "/v1/health": API_VERSION}
    monkeypatch.setattr(smoke_health, "_get", lambda _url, path, _field: answers[path])

    assert smoke_health.live("https://x", "new", API_VERSION)[0] is False  # old code, same version
    answers["/health"] = "new"
    assert smoke_health.live("https://x", "new", API_VERSION)[0] is True


@pytest.mark.parametrize("service", _services(), ids=lambda s: s["name"])
def test_each_service_sees_the_callers_own_address(service: dict[str, Any]) -> None:
    """Staging's path (#508): client → Cloudflare → Render's load balancer (10.x) → Render's
    proxy (127.0.0.1) → uvicorn. Each hop appends the address it saw, so the client's own address
    is the last one no trusted hop wrote, and an entry the client forges sits before it."""
    import asyncio

    from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

    allowed = re.search(r"--forwarded-allow-ips\s+(\S+)", service["startCommand"])
    assert allowed is not None
    seen: list[str] = []

    async def app(scope: Any, _receive: Any, _send: Any) -> None:
        seen.append(scope["client"][0])

    forged, client, cloudflare, balancer = "6.6.6.6", "203.0.113.7", "172.71.191.6", "10.1.2.3"
    scope = {
        "type": "http",
        "client": ("127.0.0.1", 1234),
        "headers": [(b"x-forwarded-for", f"{forged}, {client}, {cloudflare}, {balancer}".encode())],
    }
    asyncio.run(ProxyHeadersMiddleware(app, allowed.group(1))(scope, None, None))  # type: ignore[arg-type]
    assert seen == [client]


@pytest.mark.parametrize("service", _services(), ids=lambda s: s["name"])
def test_each_service_builds_the_tablet_app_it_serves(service: dict[str, Any]) -> None:
    """TM-618: the API serves apps/app/dist on its own origin, so the build command makes it."""
    assert "scripts/build_app.sh" in service["buildCommand"]
    assert (ROOT / "scripts/build_app.sh").is_file()
    keys = {v["key"]: v for v in service["envVars"]}
    # The public key only: the service-role key is never on the host's API service.
    assert keys["TAMAL_AUTH_ANON_KEY"].get("sync") is False  # set by hand, never in git
    assert "TAMAL_SUPABASE_SERVICE_ROLE_KEY" not in keys
    # The host only unpacks a prebuilt app (TM-640): it never touches its own secrets.
    script = (ROOT / "scripts/build_app.sh").read_text()
    for secret in (
        "MERMIA_DB_URL",
        "TAMAL_DB_URL",
        "TAMAL_SERVER_SECRET",
        "SENTRY_DSN",
        "SERVICE_ROLE",
    ):
        assert secret not in script, secret


def test_the_app_is_built_and_published_by_jobs_that_hold_no_secrets() -> None:
    """TM-640: the build runs third-party code, so it never shares a job with a secret."""
    jobs = _all_jobs()
    build, publish = jobs["build-app"], jobs["publish-app"]
    assert build["permissions"] == {"contents": "read"}
    assert "secrets." not in yaml.safe_dump(build) and "github.token" not in yaml.safe_dump(build)
    assert any("pnpm --filter @tamal/app build" in s.get("run", "") for s in build["steps"])
    # The job that may write (a release) runs no repo code and no package manager.
    assert publish["needs"] == "build-app"
    assert publish["permissions"] == {"contents": "write"}
    assert "secrets." not in yaml.safe_dump(publish)
    for step in publish["steps"]:
        assert "pnpm" not in step.get("run", "") and "checkout" not in step.get("uses", "")
    release = next(s["run"] for s in publish["steps"] if "gh release create" in s.get("run", ""))
    # A release someone made first for this commit is replaced by this run's own build.
    assert 0 <= release.index("gh release delete") < release.index("gh release create")


def test_every_deploying_job_waits_for_the_published_app() -> None:
    for name, job in _deploy_jobs().items():
        assert "publish-app" in job["needs"], f"{name}: deploy only after the app is published"


def test_the_build_job_reads_the_supabase_address_from_the_blueprint() -> None:
    """The same address render.yaml gives the API; the key is a repository variable (public)."""
    steps = _all_jobs()["build-app"]["steps"]
    step = next(s for s in steps if "TAMAL_SUPABASE_URL" in s.get("run", ""))
    env_file = ROOT / "scripts" / "tests" / ".tm640_github_env"
    try:
        done = subprocess.run(
            ["bash", "-c", step["run"]],
            cwd=ROOT,
            env={"PATH": "/usr/bin:/bin", "GITHUB_ENV": str(env_file)},
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        assert done.returncode == 0, done.stderr
        line = env_file.read_text().strip()
    finally:
        env_file.unlink(missing_ok=True)
    expected = next(
        v["value"] for v in _services()[0]["envVars"] if v["key"] == "TAMAL_SUPABASE_URL"
    )
    assert line == f"TAMAL_SUPABASE_URL={expected}"
    assert "vars.STAGING_AUTH_ANON_KEY" in yaml.safe_dump(_all_jobs()["build-app"])


def test_the_deploy_checks_that_staging_serves_the_app_after_the_commit_answers() -> None:
    for name, job in _deploy_jobs().items():
        runs = [step.get("run", "") for step in job["steps"]]
        smoke = next(i for i, r in enumerate(runs) if "smoke_health.py" in r)
        app = next((i for i, r in enumerate(runs) if '"${URL%/}/gerente"' in r), None)
        assert app is not None and app > smoke, f"{name}: check the app page after the health check"


def test_ci_builds_the_tablet_app_for_production() -> None:
    """TM-642: a broken vite build shows in CI, not as a failed Render deploy."""
    ci = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
    runs = [step.get("run", "") for job in ci.values() for step in job["steps"]]
    assert any("pnpm --filter @tamal/app build" in r for r in runs)


def test_ci_gives_its_jobs_a_read_only_token_unless_a_job_asks_for_more() -> None:
    """#627: a workflow with no `permissions:` block gets the repository's default token."""
    ci = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
    assert ci["permissions"] == {"contents": "read"}
    for name, job in ci["jobs"].items():
        for scope, level in job.get("permissions", {}).items():
            assert level == "read", f"{name} asks for write on {scope}"


def test_the_firefox_alert_writes_only_issues_and_only_after_main_or_nightly_runs() -> None:
    """TM-1981: a red Firefox shard on main or nightly files a `ci-firefox` issue; a PR never."""
    wf = yaml.safe_load((ROOT / ".github/workflows/ci-firefox-alert.yml").read_text())
    assert wf[True] == {
        "workflow_run": {"workflows": ["CI"], "types": ["completed"], "branches": ["main"]}
    }
    assert wf["permissions"] == {}
    alert = wf["jobs"]["firefox-alert"]
    assert alert["permissions"] == {"actions": "read", "issues": "write"}
    assert "workflow_run.event == 'push'" in alert["if"]
    assert "workflow_run.event == 'schedule'" in alert["if"]
    assert "pull_request" not in alert["if"]
    # A shard stopped by its time limit ends "cancelled", and so does its run.
    assert """fromJSON('["failure", "timed_out", "cancelled"]')""" in alert["if"]
    assert all("uses" not in step for step in alert["steps"]), "no third-party code with write"
    ci_jobs = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
    # The alert finds the Firefox shards by CI's matrix job name.
    assert ci_jobs["app-e2e-browser"]["name"].startswith("App (Playwright, ${{ matrix.project }} ")
    assert 'startswith("App (Playwright, firefox ")' in alert["steps"][0]["run"]
    # It counts a cancelled shard as timed out one minute under the shards' limit.
    limit_s = int(alert["steps"][0]["env"]["TIMED_OUT_AFTER_S"])
    assert limit_s == ci_jobs["app-e2e-browser"]["timeout-minutes"] * 60 - 60
    # ...timed from a step that ran: a queued job's started_at includes its hours in the queue.
    assert '(.runner_name // "") != ""' in alert["steps"][0]["run"]
    assert "[.steps[]? | select(.started_at != null)] | first" in alert["steps"][0]["run"]


def test_pull_requests_run_chromium_only_and_main_and_nightly_add_firefox() -> None:
    """TM-1981: Firefox left PR CI to cut the runner queue; main and a nightly run keep it."""
    ci = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
    triggers = ci[True]  # YAML 1.1 reads the `on:` key as True
    assert triggers["schedule"] and set(triggers) == {"pull_request", "push", "schedule"}
    project = ci["jobs"]["app-e2e-browser"]["strategy"]["matrix"]["project"]
    assert project == (
        "${{ github.event_name == 'pull_request' && fromJSON('[\"chromium\"]')"
        ' || fromJSON(\'["chromium", "firefox"]\') }}'
    )
    assert ci["jobs"]["app-e2e"]["name"] == "App (Playwright, Chromium and Firefox)"
    # The nightly run never replaces a waiting push run, whose commit would then never deploy.
    assert (
        "github.event_name == 'schedule' && 'nightly' || github.ref" in ci["concurrency"]["group"]
    )
