"""TM-2264 (proposed, recommended default "recuento-marcado", blind loop r152) in the mock: Marisol,
the demo location's only manager with a PIN, counts her own drawer again with her own PIN, and it
stands; once Personal gives the location a second manager with a PIN, the mock refuses her
self-allowed recount before storing it (`needs_second_manager`), from its own staff records and
never from the tablet's word. A waiter's recount never stands. Each test pairs its own tablet in
its own `X-Mock-Scope`, so the people it adds are its own."""

import datetime as dt
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from test_mock_personal_al_momento_1764 import MANAGER, Tablet

from tamal_contracts import identity as i
from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.sync import (
    PushOutcome,
    PushRejection,
    PushRequest,
    PushResponse,
    PushResult,
    as_json,
)
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE
from tamal_pos_core.recount_pin import recounted_alone

client = TestClient(app)
FIRST, RECOUNTED = 50000, 100000
REASON = "Faltó contar un billete"


def bills(amount: int) -> list[p.DenominationCount]:
    return [p.DenominationCount(denomination=50000, count=amount // 50000)]


def session(tablet: Tablet, key: bytes, who: UUID, when: dt.datetime) -> p.PinSession:
    """The PIN session `who` started on the tablet at `when`, before the work it stands behind."""
    session_id, device = uuid4(), tablet.pairing.device.id
    proof = pin.prove(key, pin.session_message(session_id, who, device, when))
    return p.PinSession(id=session_id, staff_id=who, device_id=device, started_at=when, proof=proof)


class Drawer:
    """A shift of its own on its own tablet: opened and counted short by `who`."""

    def __init__(self, tablet: Tablet, who: UUID, digits: str) -> None:
        self.tablet, self.who = tablet, who
        verifier = next(s.pin for s in tablet.snapshot().staff if s.id == who)
        assert verifier is not None
        key = pin.check_pin(verifier, pin.unb64(tablet.pairing.verifier_key_b64), digits)
        assert key is not None
        self.key = key
        now = dt.datetime.now(dt.UTC)
        self.session = session(tablet, key, who, now - dt.timedelta(minutes=40))
        self.opened = now - dt.timedelta(minutes=30)
        self.closed_at = now - dt.timedelta(minutes=10)
        self.id = uuid4()
        first = p.ShiftClose(
            at=self.closed_at,
            by=who,
            counted=bills(FIRST),
            counted_cash=FIRST,
            expected_cash=RECOUNTED,
            difference=FIRST - RECOUNTED,
        )
        assert self.push(self.shift(first)).outcome is not PushOutcome.rejected

    def shift(self, close: p.ShiftClose) -> p.Shift:
        return p.Shift(
            id=self.id,
            location_id=demo.LOC,
            device_id=self.tablet.pairing.device.id,
            business_date=self.opened.date(),
            opened_at=self.opened,
            opened_by=self.who,
            opening_float=RECOUNTED,
            status=p.ShiftStatus.closed,
            close=close,
            updated_at=close.at,
        )

    def recount(self, by: UUID, approver: UUID | None, key: bytes | None) -> p.Shift:
        at = dt.datetime.now(dt.UTC) - dt.timedelta(minutes=5)
        close = p.ShiftClose(
            at=at,
            by=by,
            counted=bills(RECOUNTED),
            counted_cash=RECOUNTED,
            expected_cash=RECOUNTED,
            difference=0,
            recount_reason=REASON,
        )
        if approver is not None and key is not None:
            message = pin.recount_authorization_message(
                approver,
                self.tablet.pairing.device.id,
                self.id,
                at,
                by=by,
                counted_cash=RECOUNTED,
                reason=REASON,
            )
            proof = pin.prove(key, message)
            close = close.model_copy(
                update={"authorized_by": approver, "authorization_proof": proof}
            )
        return self.shift(close)

    def push(self, shift: p.Shift, *sessions: p.PinSession) -> PushResult:
        body = PushRequest(
            device_id=self.tablet.pairing.device.id,
            location_id=demo.LOC,
            sent_at=dt.datetime.now(dt.UTC),
            pin_sessions=as_json([self.session, *sessions]),
            shifts=as_json([shift]),
        )
        answer = client.post(
            "/v1/pos/sync/push",
            content=body.model_dump_json(),
            headers=self.tablet.headers | {"content-type": "application/json"},
        )
        assert answer.status_code == 200, answer.text
        [result] = PushResponse.model_validate(answer.json()).results[-1:]
        return result

    def counted(self) -> int | None:
        return STATE.shift_report(self.id).counted_cash


def _second_manager(tablet: Tablet) -> i.Staff:
    body = {
        "display_name": "Lupe",
        "role": "manager",
        "location_ids": [str(demo.LOC)],
        "pin": "8642",
    }
    made = client.post("/v1/staff", json=body, headers=MANAGER | tablet.scope)
    assert made.status_code == 201, made.text
    return i.Staff.model_validate(made.json())


def test_the_only_manager_recounts_with_her_own_pin_and_it_stands() -> None:
    drawer = Drawer(Tablet(str(uuid4())), demo.MARISOL, "1111")
    result = drawer.push(drawer.recount(demo.MARISOL, demo.MARISOL, drawer.key))
    assert result.outcome is PushOutcome.merged, result
    assert result.flags == [], STATE.shifts[drawer.id][1]
    assert drawer.counted() == RECOUNTED
    held = STATE.shifts[drawer.id][1]
    assert [c.by for c in recounted_alone(held)] == [demo.MARISOL]


def test_with_a_second_manager_the_self_recount_is_refused_and_nothing_is_stored() -> None:
    tablet = Tablet(str(uuid4()))
    drawer = Drawer(tablet, demo.MARISOL, "1111")
    _second_manager(tablet)
    before = STATE.shifts[drawer.id][1]
    result = drawer.push(drawer.recount(demo.MARISOL, demo.MARISOL, drawer.key))
    assert result.outcome is PushOutcome.rejected
    assert result.code is PushRejection.needs_second_manager
    assert STATE.shifts[drawer.id][1] == before  # the first count stays, nothing added
    assert drawer.counted() == FIRST


def test_a_waiter_never_recounts() -> None:
    tablet = Tablet(str(uuid4()))
    drawer = Drawer(tablet, demo.BETO, "2222")
    verifier = next(s.pin for s in tablet.snapshot().staff if s.id == demo.ANA)
    assert verifier is not None
    key = pin.check_pin(verifier, pin.unb64(tablet.pairing.verifier_key_b64), "3333")
    assert key is not None
    # her PIN session is good: what keeps her count out is that a waiter may not reopen
    ana = session(tablet, key, demo.ANA, drawer.opened)
    result = drawer.push(drawer.recount(demo.ANA, None, None), ana)
    assert result.outcome is not PushOutcome.rejected
    assert p.SyncFlag.identity_unverified not in result.flags
    assert drawer.counted() == FIRST
    assert p.SyncFlag.sync_conflict in STATE.shifts[drawer.id][1].flags
