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
        assert r.act_refusal(role, pin=True, action=CLEAR, caused=False) is r.ACCOUNT_NEEDED
        assert r.set_refusal(role, pin=True) is r.ACCOUNT_NEEDED
    assert r.ACCOUNT_NEEDED.code is ErrorCode.forbidden


def test_only_owner_admin_and_manager_act(who: WhoMay) -> None:
    for role in (Role.support, Role.cashier, Role.waiter, Role.kitchen):
        assert r.act_refusal(role, pin=False, action=ACK, caused=False) is r.ROLE_NOT_ALLOWED
        assert r.set_refusal(role, pin=False) is r.ROLE_NOT_ALLOWED
    for role in (Role.owner, Role.admin, Role.manager):
        assert r.act_refusal(role, pin=False, action=ACK, caused=True) is None


def test_who_may_clear_a_hold_the_manager_worked_on(who: WhoMay) -> None:
    mine = r.act_refusal(Role.manager, pin=False, action=CLEAR, caused=True)
    assert mine is (r.OWN_HOLD if who is WhoMay.ownerdate else None)
    assert r.act_refusal(Role.manager, pin=False, action=CLEAR, caused=False) is None
    assert r.act_refusal(Role.owner, pin=False, action=CLEAR, caused=True) is None
    assert r.needs_took_part(Role.manager) is (who is WhoMay.ownerdate)
    assert r.needs_took_part(Role.owner) is False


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
