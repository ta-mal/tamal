"""#1927 (proposed, recommended default "tablets-al-dia"; waiter loop r77): at closing a manager
asks "¿todo al día?" of every tablet of the location, not only the one in her hand. The server
answers from each device's `last_seen_at` and its latest outbox report; only someone who may
reopen is told."""

import datetime as dt
from uuid import uuid4

from tamal_contracts.permissions import ROLE_PERMISSIONS, Role, pin_session_permissions
from tamal_contracts.tablets import CONNECTED_WITHIN, TABLETS_MAX
from tamal_pos_core.tablets import DeviceSeen, may_see_tablets, tablet_status

NOW = dt.datetime(2026, 12, 28, 3, 0, tzinfo=dt.UTC)  # 21:00 in Mexico City
PAIRED = NOW - dt.timedelta(days=3)


def _seen(
    name: str,
    *,
    ago: dt.timedelta | None = dt.timedelta(seconds=30),
    unsent: int | None = 0,
    reported_ago: dt.timedelta | None = dt.timedelta(seconds=10),
) -> DeviceSeen:
    return DeviceSeen(
        id=uuid4(),
        name=name,
        paired_at=PAIRED,
        last_seen_at=None if ago is None else NOW - ago,
        outbox_count=unsent,
        outbox_reported_at=None if reported_ago is None else NOW - reported_ago,
    )


def test_only_who_may_reopen_is_told_in_an_account_or_a_pin_session() -> None:
    for role in (Role.owner, Role.admin, Role.manager):
        assert may_see_tablets(ROLE_PERMISSIONS[role]), role
        assert may_see_tablets(pin_session_permissions(role)), role
    for role in (Role.cashier, Role.waiter, Role.kitchen, Role.support):
        assert not may_see_tablets(ROLE_PERMISSIONS[role]), role
    assert not may_see_tablets([])  # a device token names nobody


def test_a_tablet_heard_from_lately_is_connected_and_an_old_one_is_not() -> None:
    fresh = _seen("Caja", ago=CONNECTED_WITHIN)
    gone = _seen("Terraza", ago=CONNECTED_WITHIN + dt.timedelta(seconds=1))
    never = _seen("Nueva", ago=None, unsent=None, reported_ago=None)
    rows = {r.name: r for r in tablet_status([fresh, gone, never], now=NOW, caller_device=None)}
    assert rows["Caja"].connected and not rows["Terraza"].connected
    assert not rows["Nueva"].connected and rows["Nueva"].last_seen_at is None
    assert rows["Terraza"].last_seen_at == NOW - CONNECTED_WITHIN - dt.timedelta(seconds=1)


def test_unsent_is_the_latest_report_and_unknown_after_a_push_or_before_any_pull() -> None:
    waiting = _seen("Meseros", unsent=2)
    pushing = _seen("Barra", unsent=0, reported_ago=None)  # a push emptied the report
    older_app = _seen("Vieja", unsent=None)  # its pulls say nothing of its outbox
    stale = DeviceSeen(  # the report is from before the device was paired again
        id=uuid4(),
        name="Repareada",
        paired_at=NOW - dt.timedelta(minutes=1),
        last_seen_at=NOW,
        outbox_count=4,
        outbox_reported_at=NOW - dt.timedelta(minutes=2),
    )
    rows = {
        r.name: r
        for r in tablet_status([waiting, pushing, older_app, stale], now=NOW, caller_device=None)
    }
    assert rows["Meseros"].unsent == 2
    assert rows["Barra"].unsent is None
    assert rows["Vieja"].unsent is None
    assert rows["Repareada"].unsent is None


def test_the_callers_own_tablet_is_marked_and_the_list_is_by_name_and_capped() -> None:
    mine = _seen("caja")
    others = [_seen(f"Tablet {n:03}") for n in range(TABLETS_MAX + 5)]
    rows = tablet_status([*others, mine], now=NOW, caller_device=mine.id)
    assert len(rows) == TABLETS_MAX
    assert rows[0].name == "caja" and rows[0].this_device  # by name, case aside
    assert not any(r.this_device for r in rows[1:])
    assert [r.name for r in rows[1:]] == sorted(r.name for r in rows[1:])
