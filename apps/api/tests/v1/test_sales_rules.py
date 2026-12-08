"""#312: the two open rules as pure functions (`mermia_api.pos.sales_rules`), each answer."""

import datetime as dt
from uuid import uuid4

import pytest

from mermia_api.pos import sales_rules as r
from mermia_api.pos.sales_rules import NoDate, WhoMay
from tamal_contracts import sales_review as s
from tamal_contracts.common import ErrorCode
from tamal_contracts.permissions import Role

CLEAR, ACK = s.ReviewAction.clear, s.ReviewAction.acknowledge
D = dt.date(2027, 1, 5)


@pytest.fixture(params=list(WhoMay))
def who(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> WhoMay:
    monkeypatch.setattr(r, "WHO_MAY", request.param)
    return WhoMay(request.param)


@pytest.fixture(params=list(NoDate))
def no_date(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> NoDate:
    monkeypatch.setattr(r, "NO_DATE", request.param)
    return NoDate(request.param)


def test_a_pin_session_never_acts(who: WhoMay) -> None:
    for role in Role:
        assert r.act_refusal(role, pin=True, action=CLEAR, own=None) is r.ACCOUNT_NEEDED
        assert r.set_refusal(role, pin=True) is r.ACCOUNT_NEEDED
    assert r.ACCOUNT_NEEDED.code is ErrorCode.forbidden


def test_only_owner_admin_and_manager_act(who: WhoMay) -> None:
    for role in (Role.support, Role.cashier, Role.waiter, Role.kitchen):
        assert r.act_refusal(role, pin=False, action=ACK, own=None) is r.ROLE_NOT_ALLOWED
        assert r.set_refusal(role, pin=False) is r.ROLE_NOT_ALLOWED
    for role in (Role.owner, Role.admin, Role.manager):
        assert r.act_refusal(role, pin=False, action=ACK, own=r.OWN_HOLD) is None


@pytest.mark.parametrize("why", ["OWN_HOLD", "UNVERIFIED", "UNLINKED"])
def test_who_may_clear_a_hold_the_manager_may_have_caused(who: WhoMay, why: str) -> None:
    own = getattr(r, why)
    assert own.code is ErrorCode.cannot_clear_own_hold
    mine = r.act_refusal(Role.manager, pin=False, action=CLEAR, own=own)
    assert mine is (own if who is WhoMay.ownerdate else None)
    assert r.act_refusal(Role.manager, pin=False, action=CLEAR, own=None) is None
    assert r.act_refusal(Role.owner, pin=False, action=CLEAR, own=own) is None
    assert r.act_refusal(Role.admin, pin=False, action=CLEAR, own=own) is None
    assert r.needs_own_check(Role.manager) is (who is WhoMay.ownerdate)
    assert r.needs_own_check(Role.owner) is r.needs_own_check(Role.admin) is False


def test_who_may_set_the_date(who: WhoMay) -> None:
    assert r.set_refusal(Role.owner, pin=False) is None
    assert r.set_refusal(Role.admin, pin=False) is None
    manager = r.set_refusal(Role.manager, pin=False)
    assert manager is (r.DATE_OWNER_ONLY if who is WhoMay.ownerdate else None)
    assert r.DATE_OWNER_ONLY.message_es == s.CANNOT_SET_ES


def test_what_a_location_counts(no_date: NoDate) -> None:
    assert r.counting(None, None) == r.Counting(
        s.CutoverStatus.not_set, None, None, s.WARNING_NOT_SET_ES
    )
    assert r.counting(D, uuid4()) == r.Counting(s.CutoverStatus.set, D, D, None)
    auto = r.counting(D, None)
    if no_date is NoDate.autostart:
        assert auto == r.Counting(
            s.CutoverStatus.from_first_pairing, None, D, s.WARNING_FROM_FIRST_PAIRING_ES
        )
    else:
        assert auto == r.Counting(s.CutoverStatus.set, D, D, None)


def test_what_a_removed_date_leaves(no_date: NoDate) -> None:
    auto = no_date is NoDate.autostart
    assert r.removal_target(D, None) == (D if auto else None)
    assert r.removal_target(D, D - dt.timedelta(days=1)) == (D if auto else None)
    assert r.removal_target(D, D) is None  # SR already counts that day
    assert r.removal_target(None, None) is None  # no tablet paired yet


class _Recorder:
    """A connection that records what it is asked and finds nothing."""

    def __init__(self) -> None:
        self.sql: list[str] = []

    def execute(self, sql: str, *args: object) -> "_Recorder":
        self.sql.append(sql)
        return self

    def fetchone(self) -> None:
        return None


def test_autostart_takes_the_cutover_lock_then_the_sync_lock_before_it_reads(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """As `app.pos_sales_set_cutover` does, in its order, so an SR batch applying meanwhile
    sees the date (the race itself: `tests/pos/test_autostart_lock_race_db.py`)."""
    monkeypatch.setattr(r, "NO_DATE", NoDate.autostart)
    conn = _Recorder()
    assert r.start_on_pairing(conn, uuid4(), uuid4()) is None  # type: ignore[arg-type]
    assert "app.pos_sales_lock_cutover" in conn.sql[0]
    assert "app.lock_sync" in conn.sql[1]
