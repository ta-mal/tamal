"""TM-1931: the contract and minimum-app versions are counted from note files, never typed.

`API_VERSION` = 0.(contract base + contract notes).0 and `MIN_APP_VERSION` = 0.(min_app base +
min_app notes).0, the notes being `changes/<kind>/TM-<n>.md`. Two PRs that each add a note never
touch the same line, so they merge in either order.
"""

import json
from pathlib import Path

import pytest

import tamal_contracts
from tamal_contracts import API_VERSION, MIN_APP_VERSION, versions

CHANGES = Path(versions.__file__).parent / "changes"


def _numbers(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split("."))


def _changes(tmp_path: Path, contract: int = 223, min_app: int = 41) -> Path:
    root = tmp_path / "changes"
    (root / "contract").mkdir(parents=True)
    (root / "min_app").mkdir()
    (root / "bases.json").write_text(json.dumps({"contract": contract, "min_app": min_app}))
    return root


def test_with_no_notes_the_versions_are_mains_at_the_switch() -> None:
    # main had API_VERSION 0.241.0 (#1858) and app 0.41.0 when the notes replaced typed numbers.
    assert versions.version("contract", notes=0) == "0.241.0"
    assert versions.version("min_app", notes=0) == "0.41.0"


def test_the_versions_are_the_bases_plus_the_notes_in_the_package() -> None:
    # A typed `API_VERSION = "0.x.0"` left over from a merge of main would break this.
    bases = json.loads((CHANGES / "bases.json").read_text(encoding="utf-8"))
    contract = [p for p in (CHANGES / "contract").iterdir() if versions.is_note(p.name)]
    min_app = [p for p in (CHANGES / "min_app").iterdir() if versions.is_note(p.name)]
    assert f"0.{bases['contract'] + len(contract)}.0" == API_VERSION
    assert f"0.{bases['min_app'] + len(min_app)}.0" == MIN_APP_VERSION
    assert tamal_contracts.API_VERSION is API_VERSION


def test_the_versions_never_go_below_mains_at_the_switch() -> None:
    assert _numbers(API_VERSION) >= (0, 241, 0)
    assert _numbers(MIN_APP_VERSION) >= (0, 41, 0)


def test_adding_a_note_raises_the_version_by_one(tmp_path: Path) -> None:
    root = _changes(tmp_path)
    assert versions.version("contract", changes=root) == "0.223.0"
    (root / "contract" / "TM-1900.md").write_text("Adds `Order.x`; additive.\n")
    assert versions.version("contract", changes=root) == "0.224.0"
    (root / "contract" / "TM-1901-second-pr.md").write_text("Adds `Order.y`; additive.\n")
    assert versions.version("contract", changes=root) == "0.225.0"
    assert versions.version("min_app", changes=root) == "0.41.0"  # each kind counts its own
    (root / "min_app" / "TM-1900.md").write_text("Older apps cannot read `Order.x`.\n")
    assert versions.version("min_app", changes=root) == "0.42.0"


@pytest.mark.parametrize(
    "name", [".gitkeep", "README.md", "TM-1900.txt", "tm-1900.md", "TM-.md", "TM-12_x.md", "x.md"]
)
def test_a_file_that_is_not_a_note_does_not_count(tmp_path: Path, name: str) -> None:
    root = _changes(tmp_path)
    (root / "contract" / name).write_text("not a note\n")
    assert versions.version("contract", changes=root) == "0.223.0"


@pytest.mark.parametrize("kind", ["contract", "min_app"])
def test_a_missing_note_folder_stops_the_import_instead_of_counting_zero(
    tmp_path: Path, kind: versions.Kind
) -> None:
    root = _changes(tmp_path)
    (root / kind).rmdir()
    with pytest.raises(ValueError, match="missing"):
        versions.version(kind, changes=root)


def test_a_folder_named_like_a_note_does_not_count(tmp_path: Path) -> None:
    root = _changes(tmp_path)
    (root / "contract" / "TM-1900.md").mkdir()
    assert versions.version("contract", changes=root) == "0.223.0"


@pytest.mark.parametrize(
    "bases",
    [
        '{"contract": 223}',
        '{"contract": "223", "min_app": 41}',
        '{"contract": -1, "min_app": 41}',
        "[]",
    ],
)
def test_unreadable_bases_stop_the_import_instead_of_guessing(tmp_path: Path, bases: str) -> None:
    root = _changes(tmp_path)
    (root / "bases.json").write_text(bases)
    with pytest.raises(ValueError, match=r"bases\.json"):
        versions.version("contract", changes=root)


def test_the_package_ships_both_note_folders_and_the_bases() -> None:
    assert (CHANGES / "bases.json").is_file()
    assert (CHANGES / "contract").is_dir()
    assert (CHANGES / "min_app").is_dir()
