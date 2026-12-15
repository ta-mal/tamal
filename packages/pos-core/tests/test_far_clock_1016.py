"""#1016 (from #1009): a far-off device clock never costs a sale, the PIN proof of its session
is checked against the time as sent, and a check that fails after clamping never leaves a
far-off instant behind."""

import datetime as dt
from typing import Any

import pytest
from pos_documents import (
    CTX,
    DEVICE0,
    PROOF_KEYS,
    WAITER,
    event,
    line,
    order,
    uid,
)
from pydantic_core import to_jsonable_python
from test_flags_shifts_and_push import CHECKED, push_with

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import StoredDocuments, calendar, merge_push

YEAR_1 = dt.datetime(1, 1, 1, tzinfo=dt.UTC)
YEAR_2200 = dt.datetime(2200, 1, 1, tzinfo=dt.UTC)


def _far_session(at: dt.datetime) -> p.PinSession:
    session_id = uid(4, 1)
    message = pin.session_message(session_id, WAITER, DEVICE0, at)
    return p.PinSession(
        id=session_id,
        staff_id=WAITER,
        device_id=DEVICE0,
        started_at=at,
        proof=pin.prove(PROOF_KEYS[WAITER], message),
    )


def _far_order(at: dt.datetime) -> p.Order:
    made = order(
        [line(1).model_copy(update={"created_at": at})],
        events=[event(1, "opened").model_copy(update={"at": at})],
        opened_at=at,
        updated_at=at,
    )
    return made


@pytest.mark.parametrize("at", [YEAR_1, YEAR_2200])
def test_the_pin_proof_of_a_far_off_session_is_checked_as_sent(at: dt.datetime) -> None:
    session = _far_session(at)
    mine = _far_order(at)

    merged = merge_push(push_with([session], mine), StoredDocuments(), CHECKED)

    flags = [set(r.flags) for r in merged.results]
    assert flags == [{SyncFlag.clock_skew}, {SyncFlag.clock_skew}]
    assert [r.outcome for r in merged.results] == [PushOutcome.applied] * 2
    assert SyncFlag.identity_unverified not in merged.pin_sessions[0].flags


def test_a_far_off_session_with_a_wrong_proof_is_still_unverified() -> None:
    elsewhen = pin.session_message(uid(4, 1), WAITER, DEVICE0, YEAR_1)
    session = _far_session(YEAR_2200).model_copy(
        update={"proof": pin.prove(PROOF_KEYS[WAITER], elsewhen)}
    )
    mine = _far_order(YEAR_2200)

    merged = merge_push(push_with([session], mine), StoredDocuments(), CHECKED)

    assert SyncFlag.identity_unverified in merged.results[0].flags
    assert SyncFlag.identity_unverified in merged.results[1].flags


def test_the_clamped_edge_is_never_longer_than_any_instant_it_replaces() -> None:
    """The shortest way the wire writes an instant is `2026-12-15T10:00:00Z`: 20 characters."""
    for edge in (calendar.EARLIEST_INSTANT, calendar.LAST_INSTANT):
        assert len(to_jsonable_python(edge)) == len("2026-12-15T10:00:00Z")


def test_a_check_that_fails_after_clamping_still_leaves_no_far_off_instant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real = p.Order.model_validate_json

    def refuse_the_edge(text: str, **kwargs: Any) -> Any:
        if "2199-12-31" in text:  # the document after clamping
            raise ValueError("a rule the edge breaks")
        return real(text, **kwargs)

    monkeypatch.setattr(p.Order, "model_validate_json", refuse_the_edge)
    far = _far_order(YEAR_2200)

    held, was_far = calendar.in_calendar(far)

    assert was_far
    assert held.updated_at == calendar.LAST_INSTANT
    assert held.opened_at == calendar.LAST_INSTANT
    assert held.lines[0].created_at == calendar.LAST_INSTANT
    assert held.events[0].at == calendar.LAST_INSTANT
    merged = merge_push(push_with([], far), StoredDocuments(), CTX)
    assert merged.results[0].outcome is PushOutcome.applied
