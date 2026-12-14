"""scripts/build_app.sh puts a prebuilt tablet app on the host (TM-640).

The host's build holds the service's secrets, so it runs no third-party code: GitHub Actions builds
the app in a job with no secrets and publishes it as a release asset named after the commit; the
host downloads it, checks its checksum and unpacks it. No network: `file://` stands in for GitHub.
"""

import hashlib
import io
import os
import subprocess
import tarfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/build_app.sh"
SHA = "a" * 40


def _bundle(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def _release(base: Path, bundle: bytes, checksum: str | None = None) -> None:
    folder = base / f"app-{SHA}"
    folder.mkdir(parents=True)
    (folder / "tamal-app.tar.gz").write_bytes(bundle)
    digest = checksum or hashlib.sha256(bundle).hexdigest()
    (folder / "tamal-app.tar.gz.sha256").write_text(f"{digest}  tamal-app.tar.gz\n")


def _run(
    tmp: Path, sha: str | None = SHA, base: Path | None = None
) -> subprocess.CompletedProcess[str]:
    # A bare environment: the host's secrets are never passed in and node/pnpm are not on PATH.
    env = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(tmp),
        "TAMAL_APP_BUNDLE_BASE": f"file://{base or tmp / 'releases'}",
        "TAMAL_APP_DEST": str(tmp / "dist"),
    }
    if sha is not None:
        env["RENDER_GIT_COMMIT"] = sha
    return subprocess.run(
        ["bash", str(SCRIPT)], env=env, capture_output=True, text=True, timeout=60, check=False
    )


def test_it_unpacks_the_release_of_the_deployed_commit(tmp_path: Path) -> None:
    _release(
        tmp_path / "releases",
        _bundle({"index.html": b"<div id=root>", "assets/app-1.js": b"x"}),
    )
    done = _run(tmp_path)
    assert done.returncode == 0, done.stderr
    assert (tmp_path / "dist/index.html").read_bytes() == b"<div id=root>"
    assert (tmp_path / "dist/assets/app-1.js").is_file()


def test_it_replaces_an_older_build_wholesale(tmp_path: Path) -> None:
    (tmp_path / "dist").mkdir()
    (tmp_path / "dist/stale.js").write_text("old")
    _release(tmp_path / "releases", _bundle({"index.html": b"new"}))
    assert _run(tmp_path).returncode == 0
    assert not (tmp_path / "dist/stale.js").exists()


def test_a_bundle_that_does_not_match_its_checksum_fails_the_deploy(tmp_path: Path) -> None:
    _release(tmp_path / "releases", _bundle({"index.html": b"x"}), checksum="0" * 64)
    done = _run(tmp_path)
    assert done.returncode != 0
    assert "checksum" in done.stderr
    assert not (tmp_path / "dist/index.html").exists()


def test_a_commit_without_a_release_fails_the_deploy(tmp_path: Path) -> None:
    (tmp_path / "releases").mkdir()
    done = _run(tmp_path)
    assert done.returncode != 0
    assert not (tmp_path / "dist/index.html").exists()


@pytest.mark.parametrize("sha", [None, "main", "abc", "../" + "a" * 37])
def test_it_needs_a_full_commit_sha(tmp_path: Path, sha: str | None) -> None:
    done = _run(tmp_path, sha=sha)
    assert done.returncode != 0
    assert "commit" in done.stderr


def test_a_bundle_without_the_page_fails_the_deploy(tmp_path: Path) -> None:
    _release(tmp_path / "releases", _bundle({"assets/app-1.js": b"x"}))
    done = _run(tmp_path)
    assert done.returncode != 0
    assert not (tmp_path / "dist/index.html").exists()


def test_a_bundle_that_climbs_out_of_its_folder_is_refused(tmp_path: Path) -> None:
    _release(tmp_path / "releases", _bundle({"index.html": b"x", "../escaped.txt": b"x"}))
    done = _run(tmp_path)
    assert done.returncode != 0
    assert not (tmp_path / "escaped.txt").exists()


@pytest.mark.parametrize("kind", [tarfile.SYMTYPE, tarfile.LNKTYPE])
def test_a_bundle_with_a_link_is_refused(tmp_path: Path, kind: bytes) -> None:
    """A link in the bundle could make index.html serve a host file such as /proc/self/environ."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        ok = tarfile.TarInfo("assets.js")
        ok.size = 1
        tar.addfile(ok, io.BytesIO(b"x"))
        link = tarfile.TarInfo("index.html")
        link.type = kind
        target = tmp_path / "host-file.txt"  # stands in for /proc/self/environ
        target.write_text("DATABASE_URL=secret")
        link.linkname = str(target) if kind == tarfile.SYMTYPE else "assets.js"
        tar.addfile(link)
    _release(tmp_path / "releases", buf.getvalue())
    done = _run(tmp_path)
    assert done.returncode != 0
    assert not (tmp_path / "dist").exists()


def test_a_link_is_refused_even_when_the_listing_is_long(tmp_path: Path) -> None:
    """grep -q quits at the first match; under pipefail the killed `tar -t` must not hide it."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        real = tarfile.TarInfo("f0.js")
        real.size = 1
        tar.addfile(real, io.BytesIO(b"x"))
        link = tarfile.TarInfo("index.html")
        link.type = tarfile.LNKTYPE
        link.linkname = "f0.js"
        tar.addfile(link)
        for i in range(4000):
            f = tarfile.TarInfo(f"assets/{'long-name-' * 6}{i}.js")
            f.size = 1
            tar.addfile(f, io.BytesIO(b"x"))
    _release(tmp_path / "releases", buf.getvalue())
    done = _run(tmp_path)
    assert done.returncode != 0
    assert "plain file" in done.stderr


def test_the_script_runs_no_third_party_code_on_the_host() -> None:
    text = SCRIPT.read_text()
    for word in ("pnpm", "npm", "node", "vite", "uv run"):
        assert word not in text.replace("nodejs", ""), word
    assert "ANON_KEY" not in text  # the key is baked in by CI, never read on the host
    assert os.access(SCRIPT, os.R_OK)
