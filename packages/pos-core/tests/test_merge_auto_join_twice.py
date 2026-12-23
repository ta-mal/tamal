"""#1431: two tablets that fold the same bill into the same one write the same dishes and events
(ids made from the two bills), each at its own instant. When the second to reach the server was
written at the same or a later instant, the join stays clean: no dish is copied twice and nothing
is held for a manager (an earlier instant is the known limit below)."""

import pytest
import test_merge_auto_join_sent as sent

from tamal_contracts.pos import SyncFlag


# The second fold at the same or a later instant is clean. A second fold at an EARLIER instant
# (the other tablet's clock is behind) leaves the sent dish's void and the `merged_out` event on
# two instants, and the folded bill is held `permission_missing` for a manager: a known limit
# (#1431, DECISION), not promised either way. Writing the join at an instant made from the two
# bills was tried and refused: the act is signed by the tapper, whose PIN session starts later.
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
