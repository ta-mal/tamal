"""#1736 (proposed, recommended default "caja-con-fondo"; waiter loop r33): who works today.

A manager's Caja says "Hoy trabajan: Ana, Beto, Chuy": the people who typed their PIN on a tablet of
the location during its business day, the first in first. Only someone who may reopen is told: the
server answers by `may_see_staff_today` and the tablet asks by it, both tested against the
contract's cases (`packages/api-contracts/vectors/staff_today.json`)."""

import datetime as dt
import json
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role, pin_session_permissions
from tamal_contracts.pos import PinSession, SyncFlag
from tamal_pos_core.context import business_date
from tamal_pos_core.staff_today import business_day_bounds, may_see_staff_today, staff_today

VECTORS = Path(__file__).parents[3] / "packages/api-contracts/vectors/staff_today.json"
TZ = "America/Mexico_City"
CUTOFF = dt.time(5, 0)
# 2026-12-27 12:00 in Mexico City (UTC-6): the business day of 2026-12-27 runs from 05:00 that
# morning (11:00 UTC) to 05:00 the next (11:00 UTC on the 28th)
NOW = dt.datetime(2026, 12, 27, 18, 0, tzinfo=dt.UTC)
ANA, BETO, CHUY, LAURA = uuid4(), uuid4(), uuid4(), uuid4()
STAFF = {
    ANA: ("Ana", Role.waiter),
    BETO: ("Beto", Role.cashier),
    CHUY: ("Chuy", Role.kitchen),
    LAURA: ("Laura", Role.manager),
}
PROOF = "A" * 43 + "="


def _cases() -> list[dict[str, object]]:
    cases: list[dict[str, object]] = json.loads(VECTORS.read_text())["cases"]
    return cases


def _session(staff: UUID, at: dt.datetime, flags: list[SyncFlag] | None = None) -> PinSession:
    return PinSession(
        id=uuid4(), staff_id=staff, device_id=uuid4(), started_at=at, proof=PROOF, flags=flags or []
    )


def _names(sessions: list[PinSession]) -> list[str]:
    return [
        p.display_name for p in staff_today(sessions, STAFF, now=NOW, timezone=TZ, cutoff=CUTOFF)
    ]


def test_the_vectors_hold_every_role_with_its_pin_permissions() -> None:
    cases = _cases()
    assert {c["role"] for c in cases} == {r.value for r in Role}
    for case in cases:
        role = Role(str(case["role"]))
        assert case["permissions"] == [p.value for p in pin_session_permissions(role)], role


def test_the_rule_answers_every_case_as_the_vectors_say() -> None:
    for case in _cases():
        held = case["permissions"]
        assert isinstance(held, list)
        got = may_see_staff_today([Permission(str(p)) for p in held])
        assert got is case["sees"], case


def test_only_who_may_reopen_is_told_and_a_device_token_never() -> None:
    sees = {r for r in Role if may_see_staff_today(ROLE_PERMISSIONS[r])}
    assert sees == {Role.owner, Role.admin, Role.manager}
    assert not may_see_staff_today([])
    assert not may_see_staff_today(pin_session_permissions(Role.cashier))


def test_who_typed_a_pin_this_business_day_first_in_first() -> None:
    at = dt.datetime(2026, 12, 27, 12, 5, tzinfo=dt.UTC)  # 06:05 in Mexico City
    sessions = [
        _session(CHUY, at + dt.timedelta(hours=2)),
        _session(ANA, at + dt.timedelta(hours=1)),
        _session(BETO, at),
    ]
    got = staff_today(sessions, STAFF, now=NOW, timezone=TZ, cutoff=CUTOFF)
    assert [(p.display_name, p.role, p.since) for p in got] == [
        ("Beto", Role.cashier, at),
        ("Ana", Role.waiter, at + dt.timedelta(hours=1)),
        ("Chuy", Role.kitchen, at + dt.timedelta(hours=2)),
    ]
    assert [p.staff_id for p in got] == [BETO, ANA, CHUY]


def test_each_person_once_at_their_first_pin_whatever_the_order() -> None:
    first = dt.datetime(2026, 12, 27, 12, 0, tzinfo=dt.UTC)
    sessions = [_session(ANA, first + dt.timedelta(hours=3)), _session(ANA, first)]
    got = staff_today(sessions, STAFF, now=NOW, timezone=TZ, cutoff=CUTOFF)
    assert [(p.display_name, p.since) for p in got] == [("Ana", first)]
    assert staff_today(list(reversed(sessions)), STAFF, now=NOW, timezone=TZ, cutoff=CUTOFF) == got


def test_the_business_day_ends_at_the_cutoff_not_at_midnight() -> None:
    # 04:59 on the 27th (10:59 UTC) belongs to the 26th; 05:00 (11:00 UTC) to the 27th; 02:00 on
    # the 28th (08:00 UTC) still to the 27th
    sessions = [
        _session(ANA, dt.datetime(2026, 12, 27, 10, 59, tzinfo=dt.UTC)),
        _session(BETO, dt.datetime(2026, 12, 27, 11, 0, tzinfo=dt.UTC)),
    ]
    assert _names(sessions) == ["Beto"]
    late = dt.datetime(2026, 12, 28, 8, 0, tzinfo=dt.UTC)
    got = staff_today(
        [_session(CHUY, dt.datetime(2026, 12, 27, 23, 0, tzinfo=dt.UTC))],
        STAFF,
        now=late,
        timezone=TZ,
        cutoff=CUTOFF,
    )
    assert [p.display_name for p in got] == ["Chuy"]


def test_an_unproven_session_or_a_stranger_is_nobody_working() -> None:
    at = dt.datetime(2026, 12, 27, 13, 0, tzinfo=dt.UTC)
    sessions = [
        _session(LAURA, at, [SyncFlag.identity_unverified]),
        _session(uuid4(), at),  # not one of the location's POS people
        _session(ANA, at),
    ]
    assert _names(sessions) == ["Ana"]


def test_a_tie_is_broken_by_name_then_id_so_every_reader_gets_one_order() -> None:
    at = dt.datetime(2026, 12, 27, 13, 0, tzinfo=dt.UTC)
    assert _names([_session(CHUY, at), _session(ANA, at)]) == ["Ana", "Chuy"]


@pytest.mark.parametrize(
    ("zone", "day", "cutoff"),
    [
        (TZ, dt.date(2026, 12, 27), CUTOFF),
        ("America/Tijuana", dt.date(2026, 11, 1), dt.time(1, 30)),  # the cutoff falls twice
        ("America/Tijuana", dt.date(2027, 3, 14), dt.time(2, 30)),  # the cutoff never falls
        ("America/Tijuana", dt.date(2027, 3, 13), dt.time(2, 30)),  # ends on that night
        ("America/Tijuana", dt.date(2026, 10, 31), dt.time(1, 30)),  # ends on that night
    ],
)
def test_the_business_days_bounds_hold_every_instant_of_it(
    zone: str, day: dt.date, cutoff: dt.time
) -> None:
    """A reader narrows to these bounds and the rule keeps the day's: an instant of the day
    outside them would drop a person (or give a later `since`), so none may be, DST included."""
    start, end = business_day_bounds(day, zone, cutoff)
    at = dt.datetime.combine(day - dt.timedelta(days=2), dt.time(), dt.UTC)
    stop = at + dt.timedelta(days=5)
    while at < stop:
        if business_date(at, zone, cutoff) == day:
            assert start <= at < end, at
        at += dt.timedelta(minutes=1)
