"""TM-2258 (ERMO, 2027-01-01, "fondo-corregir") in the mock, through its HTTP app: a person fixes a
mistyped opening float on Caja. The mock merges with the real server's rules
(`tamal_pos_core.float_fix`, `merge.merge_shift`), so:

- a manager's correction stands: the corte sums from it and names it, and the shift's own float
  stays as opened;
- a waiter alone, or a manager's proof that does not check, is stored and flagged, and the float
  stays as opened;
- a later push without the correction keeps it, and any order of arrival ends the same.

Each test pairs its own tablets in its own scope and opens its own shift: the mock never resets.
Money in centavos: 5000 is $50.00, 50000 is $500.00.
"""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from test_mock_personal_al_momento_1764 import Tablet

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_pos_core import standing_float

client = TestClient(app)
TYPED, RIGHT = 5000, 50000
REASON = "Error de captura"


class Caja:
    """A tablet of its own with Marisol (manager), Beto (cashier) and Ana (waiter) signed in."""

    def __init__(self, scope: str) -> None:
        self.tablet = Tablet(scope)
        self.device = self.tablet.pairing.device.id
        staff = {s.id: s.pin for s in self.tablet.snapshot().staff}
        self.keys: dict[UUID, bytes] = {}
        self.sessions: list[p.PinSession] = []
        for who in (demo.MARISOL, demo.BETO, demo.ANA):
            verifier = staff[who]
            assert verifier is not None
            key = pin.check_pin(
                verifier, pin.unb64(self.tablet.pairing.verifier_key_b64), demo.PINS[who]
            )
            assert key is not None
            self.keys[who] = key
            self.sessions.append(self.tablet.session(verifier, who, demo.PINS[who]))
        self.since = max(s.started_at for s in self.sessions)

    def at(self, seconds: float) -> dt.datetime:
        return self.since + dt.timedelta(seconds=seconds)

    def push(self, shift: p.Shift) -> PushResult:
        body = PushRequest(
            device_id=self.device,
            location_id=demo.LOC,
            sent_at=dt.datetime.now(dt.UTC),
            shifts=as_json([shift]),
            pin_sessions=as_json(self.sessions),
        )
        sent = client.post(
            "/v1/pos/sync/push",
            content=body.model_dump_json(),
            headers=self.tablet.headers | {"content-type": "application/json"},
        )
        assert sent.status_code == 200, sent.text
        (result,) = [
            r for r in PushResponse.model_validate(sent.json()).results if r.id == shift.id
        ]
        assert result.code is None, result  # stored, never refused
        return result

    def fix(
        self,
        shift_id: UUID,
        by: UUID,
        seconds: float,
        *,
        approver: UUID | None = None,
        signed_amount: int = RIGHT,
    ) -> p.FloatCorrection:
        made = p.FloatCorrection(
            id=uuid4(), at=self.at(seconds), by=by, opening_float=RIGHT, reason=REASON
        )
        if approver is None:
            return made
        message = pin.float_correction_authorization_message(
            approver,
            self.device,
            shift_id,
            made.at,
            correction_id=made.id,
            by=by,
            opening_float=signed_amount,
            reason=REASON,
        )
        proof = pin.prove(self.keys[approver], message)
        return made.model_copy(update={"authorized_by": approver, "authorization_proof": proof})


def _shift(caja: Caja, shift_id: UUID, **fields: Any) -> p.Shift:
    """Beto's drawer on `caja`, opened typing $50.00 (he meant $500.00)."""
    base = demo.OPEN_SHIFT.model_copy(
        update={
            "id": shift_id,
            "device_id": caja.device,
            "opened_at": caja.at(1),
            "opened_by": demo.BETO,
            "opening_float": TYPED,
            "updated_at": caja.at(1),
            "received": [],
            "flags": [],
        }
    )
    return base.model_copy(update=fields)


def _stored(shift_id: UUID) -> p.Shift:
    answer = client.get(f"/v1/shifts/{shift_id}", headers={"authorization": "Bearer mock-manager"})
    assert answer.status_code == 200, answer.text
    return p.ShiftReport.model_validate(answer.json()).shift


def test_a_manager_corrects_the_float_and_the_corte_sums_from_it() -> None:
    caja, shift_id = Caja(str(uuid4())), uuid4()
    caja.push(_shift(caja, shift_id))
    correction = caja.fix(shift_id, demo.MARISOL, 2)
    result = caja.push(
        _shift(caja, shift_id, float_corrections=[correction], updated_at=caja.at(2))
    )
    assert p.SyncFlag.float_corrected in result.flags
    assert p.SyncFlag.permission_missing not in result.flags
    assert p.SyncFlag.identity_unverified not in result.flags
    close = p.ShiftClose(
        at=caja.at(3), by=demo.BETO, counted_cash=RIGHT, expected_cash=RIGHT, difference=0,
        opening_float=RIGHT, counted=[p.DenominationCount(denomination=50000, count=1)],
    )  # fmt: skip
    closed = _shift(caja, shift_id, status=p.ShiftStatus.closed, close=close, updated_at=caja.at(3))
    assert p.SyncFlag.totals_mismatch not in caja.push(closed).flags  # no foreign float
    answer = client.get(f"/v1/pos/shifts/{shift_id}/report", headers=caja.tablet.headers)
    assert answer.status_code == 200, answer.text
    report = p.ShiftReport.model_validate(answer.json())
    assert report.shift.opening_float == TYPED  # as opened, for ever
    assert (report.opening_float, report.float_corrected_from) == (RIGHT, TYPED)
    assert report.float_correction is not None and report.float_correction.id == correction.id
    assert report.expected_cash == RIGHT and report.difference == 0  # no false "Sobra"
    assert demo.MARISOL in report.staff_names
    assert report.cash_movements == []  # it is no cash movement


def test_a_waiter_alone_is_stored_flagged_and_does_not_stand() -> None:
    caja, shift_id = Caja(str(uuid4())), uuid4()
    caja.push(_shift(caja, shift_id))
    result = caja.push(
        _shift(
            caja, shift_id, updated_at=caja.at(2),
            float_corrections=[caja.fix(shift_id, demo.ANA, 2)],
        )
    )  # fmt: skip
    assert p.SyncFlag.permission_missing in result.flags
    assert p.SyncFlag.float_corrected not in result.flags
    stored = _stored(shift_id)
    assert [c.flags for c in stored.float_corrections] == [[p.SyncFlag.permission_missing]]
    assert standing_float(stored) == TYPED


def test_a_managers_proof_that_does_not_check_is_identity_unverified() -> None:
    caja, shift_id = Caja(str(uuid4())), uuid4()
    caja.push(_shift(caja, shift_id))
    forged = caja.fix(shift_id, demo.BETO, 2, approver=demo.MARISOL, signed_amount=90000)
    result = caja.push(_shift(caja, shift_id, updated_at=caja.at(2), float_corrections=[forged]))
    assert p.SyncFlag.identity_unverified in result.flags
    stored = _stored(shift_id)
    assert [c.flags for c in stored.float_corrections] == [[p.SyncFlag.identity_unverified]]
    assert standing_float(stored) == TYPED
    # the same correction with a proof that checks, from a cashier, stands
    other = uuid4()
    caja.push(_shift(caja, other))
    good = caja.fix(other, demo.BETO, 2, approver=demo.MARISOL)
    caja.push(_shift(caja, other, updated_at=caja.at(2), float_corrections=[good]))
    assert standing_float(_stored(other)) == RIGHT


def test_a_later_push_without_the_correction_keeps_it() -> None:
    caja, shift_id = Caja(str(uuid4())), uuid4()
    caja.push(_shift(caja, shift_id))
    correction = caja.fix(shift_id, demo.MARISOL, 2)
    caja.push(_shift(caja, shift_id, float_corrections=[correction], updated_at=caja.at(2)))
    result = caja.push(_shift(caja, shift_id, updated_at=caja.at(4)))  # an older app
    assert p.SyncFlag.float_corrected in result.flags
    stored = _stored(shift_id)
    assert [c.id for c in stored.float_corrections] == [correction.id]
    assert standing_float(stored) == RIGHT


def test_both_orders_of_arrival_end_the_same() -> None:
    scope = str(uuid4())
    one, two = Caja(scope), Caja(scope)
    # every act after both tablets' sessions began (the second's began last): the opening is
    # checked against whichever tablet brings it first
    lag = (two.since - one.since).total_seconds()
    ends = []
    for first, second in ((one, two), (two, one)):
        shift_id = uuid4()
        mine = one.fix(shift_id, demo.MARISOL, lag + 2)
        theirs = two.fix(shift_id, demo.ANA, 3)  # a waiter alone: flagged
        docs = {
            one: _shift(two, shift_id, float_corrections=[mine], updated_at=two.at(2)),
            two: _shift(two, shift_id, float_corrections=[theirs], updated_at=two.at(3)),
        }
        first.push(docs[first])
        second.push(docs[second])
        stored = _stored(shift_id)
        ends.append(
            (
                [(c.id == mine.id, c.flags) for c in stored.float_corrections],
                stored.flags,
                standing_float(stored),
            )
        )
    assert ends[0] == ends[1]
    corrections, flags, standing = ends[0]
    assert corrections == [(True, []), (False, [p.SyncFlag.permission_missing])]
    assert standing == RIGHT
    assert {p.SyncFlag.float_corrected, p.SyncFlag.permission_missing} <= set(flags)
