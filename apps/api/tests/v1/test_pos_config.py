"""The app-version comparison of `pos_config`: missing parts count as 0 (`1.4` is `1.4.0`)."""

import pytest

from mermia_api.v1 import pos_config
from mermia_api.v1.pos_config import app_version, at_least


@pytest.mark.parametrize(
    ("app", "least", "expected"),
    [
        ("1.4.0", "1.4", True),  # equal once padded
        ("1.4", "1.4.0", True),  # the same version written shorter is not "below"
        ("1.4", "1.4", True),
        ("1", "1.0.0.0", True),
        ("1.4.0.0", "1.4", True),
        ("1.4.0.1", "1.4", True),
        ("1.3.9", "1.4", False),
        ("1.3", "1.4.0", False),
        ("1", "1.0.1", False),
        ("2", "1.9.9.9", True),
        ("10.0", "9.9.9", True),  # numbers, not text
        ("0.1.0", "0.1.0", True),
    ],
)
def test_versions_compare_with_missing_parts_as_zero(app: str, least: str, expected: bool) -> None:
    version = app_version(app)
    assert version is not None
    assert at_least(version, pos_config._numbers(least)) is expected


def test_an_app_version_with_a_tag_compares_by_its_numbers() -> None:
    version = app_version("1.4-beta.2")
    assert version is not None
    assert at_least(version, (1, 4, 0))
