"""The app-version comparison of `pos_config`: missing parts count as 0 (`1.4` is `1.4.0`)."""

import pytest

from mermia_api.v1 import pos_config
from mermia_api.v1.pos_config import app_version, at_least
from tamal_contracts import MIN_APP_VERSION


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


# The least app version: counted from the min_app notes, raised by the host's setting (TM-1931) --


def test_with_no_setting_the_least_app_is_the_one_the_notes_count() -> None:
    assert pos_config.min_app_version({}) == MIN_APP_VERSION


def test_the_least_app_never_goes_below_mains_at_the_switch() -> None:
    assert at_least(pos_config.min_app_numbers({}), (0, 41, 0))


@pytest.mark.parametrize("stale", ["0.1.0", "0.2", "0.40.9"])
def test_a_stale_lower_setting_on_the_host_cannot_lower_the_least_app(stale: str) -> None:
    assert pos_config.min_app_version({pos_config.MIN_APP_VERSION_ENV: stale}) == MIN_APP_VERSION


@pytest.mark.parametrize("higher", ["1.4.0", "2.0", "0.999.0"])
def test_a_higher_setting_on_the_host_raises_the_least_app(higher: str) -> None:
    assert pos_config.min_app_version({pos_config.MIN_APP_VERSION_ENV: higher}) == higher
