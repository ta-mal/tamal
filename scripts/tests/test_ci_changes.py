"""The rules that let CI skip the heavy jobs (TM-2026): ci_changes.py and ci.yml's wiring."""

from pathlib import Path
from typing import Any

import ci_changes
import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
NOTES = "packages/api-contracts/src/tamal_contracts/changes/"
OPENAPI = "packages/api-contracts/openapi/tamal.v1.json"


def _jobs() -> dict[str, Any]:
    return yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]  # type: ignore[no-any-return]


@pytest.mark.parametrize(
    "paths",
    [
        ["docs/tamal/00-roadmap.md"],
        ["handoffs/ci-queue-1229.md", "docs/decisions/process.md"],
        ["CLAUDE.md", "README.md"],
        [f"{NOTES}contract/TM-5.md"],
        [f"{NOTES}README.md", f"{NOTES}contract/.gitkeep"],
    ],
)
def test_light_changes_skip_the_heavy_jobs(paths: list[str]) -> None:
    assert not ci_changes.is_heavy(paths)


@pytest.mark.parametrize(
    "paths",
    [
        [],  # an unreadable diff
        [".github/workflows/ci.yml"],
        ["docs/a.md", "apps/app/src/x.ts"],  # one code file makes it heavy
        ["docs/a.md", OPENAPI],  # a note with the OpenAPI file
        [f"{NOTES}bases.json"],  # only the notes are light, not the version file
        [f"{NOTES}contract/x.py"],
        [f"{NOTES}min_app/TM-5.md"],  # raises the least app version the build reads
        ["pnpm-lock.yaml"],
        ["uv.lock"],
        ["packages/money/README.md"],  # a markdown file inside a code folder
        ["scripts/ci_changes.py"],
        ["supabase/migrations/1.sql"],
        ["render.yaml"],
        ["docs/../apps/x.ts"],
    ],
)
def test_every_other_change_runs_the_heavy_jobs(paths: list[str]) -> None:
    assert ci_changes.is_heavy(paths)


def test_the_heavy_jobs_wait_for_the_changes_job_and_the_light_ones_do_not() -> None:
    jobs = _jobs()
    assert "changes" in jobs
    for name in ("app-e2e-browser", "db"):
        assert jobs[name]["needs"] == "changes", name
        assert "needs.changes.outputs.heavy == 'true'" in jobs[name]["if"], name
    for name in ("python", "js", "branch-clash"):
        assert "needs" not in jobs[name], f"{name} must run on every change"
        assert "heavy" not in str(jobs[name].get("if", "")), name


def test_there_is_no_rollup_job() -> None:
    names = [str(job.get("name", "")) for job in _jobs().values()]
    assert not [n for n in names if "Chromium and Firefox" in n], "the rollup waits in the queue"
    assert "app-e2e" not in _jobs()
