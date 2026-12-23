"""#1431: two tablets that fold the same bill into the same one write the same dishes and events
(ids made from the two bills), each at its own instant. Whichever reaches the server second, the
join stays clean: no dish is copied twice and nothing is held for a manager."""

import pytest
import test_merge_auto_join_sent as sent

from tamal_contracts.pos import SyncFlag


# The tablet writes both folds at one instant made from the two bills (`joinInstant`), so the
# second push is the same instant. A later instant is clean too; an earlier one (a tablet whose
# state differs) is held for a manager, as every automatic join of sent dishes is when the void
# and the `merged_out` event disagree on the instant: not tested, not promised.
@pytest.mark.parametrize("second_t", [300, 310])
def test_the_same_automatic_join_pushed_twice_is_clean(
    monkeypatch: pytest.MonkeyPatch, second_t: int
) -> None:
    flags, held = sent._push(sent._pair())
    assert not any(flags.values())
    # The other tablet's fold: the same ids, its own clock.
    monkeypatch.setattr(sent, "JOIN_T", second_t)
    flags, held = sent._push(sent._pair(), held)
    assert not any(flags.values()), flags
    kept = held[sent.KEEPS]
    assert sorted(x.id for x in kept.lines) == sorted({x.id for x in kept.lines})
    assert len(kept.lines) == 2
    assert SyncFlag.permission_missing not in held[sent.FOLDS].flags
