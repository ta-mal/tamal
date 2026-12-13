"""#412, #429: how the log tells the age of a pending start-date move (no database needed)."""

import pytest

from mermia_api.pos import move_budget


@pytest.mark.parametrize(
    ("seconds", "text"),
    [
        (5 * 3600 + 59, "5 hours"),
        (3600, "1 hour"),
        (2 * 3600, "2 hours"),
        (59 * 60 + 59, "59 minutes"),
        (120, "2 minutes"),
        (119, "1 minute"),
        (60, "1 minute"),
        (59, "less than a minute"),
        (30, "less than a minute"),
        (0, "less than a minute"),
    ],
)
def test_the_age_in_a_warning_is_told_in_the_right_unit_and_number(
    seconds: float, text: str
) -> None:
    """A threshold under an hour is told in minutes, not as '0 hours'; one minute is singular;
    under a minute is never '0 minutes'."""
    assert move_budget.age_text(seconds) == text
