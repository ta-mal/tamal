"""#312: the two open rules as pure functions (`mermia_api.pos.sales_rules`), each answer."""

import datetime as dt
from uuid import UUID, uuid4

import pytest

from mermia_api.pos import sales_rules as r
from mermia_api.pos.sales_rules import NoDate, WhoMay
from tamal_contracts import pos as p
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


@pytest.mark.parametrize(
    ("why", "line"),
    [("OWN_HOLD", "CANNOT_CLEAR_OWN_ES"), ("UNVERIFIED", "UNVERIFIED_ES"),
     ("UNLINKED", "UNLINKED_ES")],
)  # fmt: skip
def test_who_may_clear_a_hold_the_manager_may_have_caused(who: WhoMay, why: str, line: str) -> None:
    own = getattr(r, why)
    assert own.code is ErrorCode.cannot_clear_own_hold
    assert own.message_es == getattr(s, line)  # the contract's line (#347)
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


# Held shifts (#293, contract v0.8) ------------------------------------------------------------

T = dt.datetime(2027, 1, 5, 20, tzinfo=dt.UTC)


def _shift(opener: UUID, closer: UUID, *received: p.ShiftReceived) -> p.Shift:
    close = p.ShiftClose(at=T, by=closer, counted_cash=100, expected_cash=100, difference=0)
    return p.Shift(
        id=uuid4(), location_id=uuid4(), device_id=uuid4(), business_date=D, opened_at=T,
        opened_by=opener, opening_float=100, status=p.ShiftStatus.closed, close=close,
        updated_at=T, received=list(received),
    )  # fmt: skip


def _sent_close(by: UUID) -> p.ShiftReceived:
    close = p.ShiftClose(at=T, by=by, counted_cash=0, expected_cash=100, difference=-100)
    return p.ShiftReceived(device_id=uuid4(), received_at=T, close=close)


def _sent_opening(by: UUID) -> p.ShiftReceived:
    opening = p.ShiftOpening(device_id=uuid4(), opened_at=T, opened_by=by, opening_float=0)
    return p.ShiftReceived(device_id=uuid4(), received_at=T, opening=opening)


def test_a_shift_names_who_opened_and_closed_it_in_every_value_received() -> None:
    """ "Took part" in a held shift: the kept opening and close, and every opening and close a
    tablet sent (`received`: each tablet's first and latest)."""
    opener, closer, other_closer, other_opener = uuid4(), uuid4(), uuid4(), uuid4()
    shift = _shift(opener, closer, _sent_close(other_closer), _sent_opening(other_opener))
    assert r.shift_staff(shift) == {opener, closer, other_closer, other_opener}


def test_a_standing_recount_pushed_out_of_received_still_took_part() -> None:
    """#365 (v0.8.1): the standing recount is kept apart (`Shift.recount`). Once its tablet's
    next value pushes it out of `received`, its person is named only there, and took part."""
    recounter = uuid4()
    shift = _shift(uuid4(), uuid4(), _sent_close(uuid4()))
    shift = shift.model_copy(update={"recount": _sent_close(recounter)})
    assert recounter in r.shift_staff(shift)
    why = r.why_own_shift(
        shift.id, {recounter}, shift.model_dump_json(), unverified=False, linked=True
    )
    assert why is r.OWN_HOLD


def test_a_person_named_only_in_took_part_took_part() -> None:
    """#349 round 4: `seen` (`pos_shift.took_part`) names one no stored value names any more."""
    evicted = uuid4()
    shift = _shift(uuid4(), uuid4(), _sent_close(uuid4()))
    doc = shift.model_dump_json()
    assert r.why_own_shift(shift.id, {evicted}, doc, unverified=False, linked=True) is None
    why = r.why_own_shift(shift.id, {evicted}, doc, unverified=False, linked=True, seen=[evicted])
    assert why is r.OWN_HOLD


@pytest.mark.parametrize(
    ("named", "unverified", "linked", "expected"),
    [
        (True, False, True, "OWN_HOLD"),
        (True, True, False, "OWN_HOLD"),
        (False, True, True, "UNVERIFIED"),
        (False, False, False, "UNLINKED"),
        (False, False, True, None),
    ],
)
def test_why_a_manager_may_not_clear_a_held_shift(
    named: bool, unverified: bool, linked: bool, expected: str | None
) -> None:
    mine = uuid4()
    shift = _shift(uuid4(), uuid4(), _sent_close(mine if named else uuid4()))
    why = r.why_own_shift(
        shift.id, {mine}, shift.model_dump_json(), unverified=unverified, linked=linked
    )
    assert why is (None if expected is None else getattr(r, expected))


def test_a_stored_shift_outside_the_contract_is_for_an_owner(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Fail safe: who took part can't be read, so only an owner or admin clears it."""
    why = r.why_own_shift(uuid4(), {uuid4()}, '{"id": 1}', unverified=False, linked=True)
    assert why is r.UNVERIFIED
    assert "outside the contract" in caplog.text
