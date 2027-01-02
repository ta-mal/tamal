"""TM-2330 (proposed, recommended default, waiter loop r170) in the mock: a void with the reason
"Se acabó" and "Y marcar agotado" on. The tablet makes two proofs from the ONE manager's PIN typing:
the void's (`void` over the line, in the push) and the sold-out mark's (`item_sold_out` over the
dish, `PUT .../availability`), both naming that manager at the same instant. The server checks each
on its own, as it always has, and trusts neither from the other:

- both proofs good: the void is stored clean and the mark stands, signed by that manager;
- the void's proof sent as the mark's: the mark is refused (403) and changes nothing; the void, a
  sale fact, stays clean;
- a wrong PIN: the mark is refused (403, contract 5.11: a mark is not a sale, nothing to keep) and
  the void is stored, never refused, and flagged `identity_unverified`.

Each test sells its own takeout order on a tablet of its own and puts the dish back for sale.
"""

import datetime as dt
from decimal import Decimal as D
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.availability import ItemAvailability
from tamal_contracts.identity import PairResponse
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.devices import ALWAYS_PAIRS, proof_keys
from tamal_mock_api.state import STATE

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
NONE = p.LineAmounts(gross=0, discount=0, net=0, tax=0)
# The last dish of the demo menu: no other test of the shared mock sells it; each test restores it.
DISH = demo.MENU_ITEMS[-1]


class Tablet:
    """A tablet of its own, with Ana's (the waiter's) PIN session started a minute ago."""

    def __init__(self) -> None:
        paired = client.post(
            "/v1/devices/pair",
            json={
                "code": ALWAYS_PAIRS,
                "device_id": str(uuid4()),
                "platform": "android",
                "app_version": "0.1.0",
                "retry_secret": "r" * 42 + "w",
            },
        )
        assert paired.status_code == 201, paired.text
        self.pairing = PairResponse.model_validate(paired.json())
        self.device = self.pairing.device.id
        self.keys = proof_keys(pin.unb64(self.pairing.verifier_key_b64))
        self.now = dt.datetime.now(dt.UTC).replace(microsecond=0)
        started = self.now - dt.timedelta(minutes=1)
        session_id = uuid4()
        message = pin.session_message(session_id, demo.ANA, self.device, started)
        self.session = p.PinSession(
            id=session_id,
            staff_id=demo.ANA,
            device_id=self.device,
            started_at=started,
            proof=pin.prove(self.keys[demo.ANA], message),
        )

    def at(self, seconds: int) -> dt.datetime:
        return self.now + dt.timedelta(seconds=seconds)

    def push(self, order: p.Order) -> list[p.SyncFlag]:
        body = PushRequest(
            device_id=self.device,
            location_id=demo.LOC,
            sent_at=dt.datetime.now(dt.UTC),
            orders=as_json([order]),
            pin_sessions=as_json([self.session]),
        )
        sent = client.post(
            "/v1/pos/sync/push",
            content=body.model_dump_json(),
            headers={
                "Authorization": f"Bearer {self.pairing.device_token}",
                "content-type": "application/json",
            },
        )
        assert sent.status_code == 200, sent.text
        result = next(
            r for r in PushResponse.model_validate(sent.json()).results if r.id == order.id
        )
        assert result.outcome is not PushOutcome.rejected, "a sale is never refused"
        return result.flags

    def mark(self, at: dt.datetime, proof: str) -> Any:
        """The sold-out mark as the tablet sends it after the void: Marisol's name, a proof."""
        return client.put(
            f"/v1/pos/menu-items/{DISH.id}/availability",
            json={
                "is_available": False,
                "changed_at": at.isoformat(),
                "authorized_by": str(demo.MARISOL),
                "authorization_proof": proof,
            },
            headers={"Authorization": f"Bearer {self.pairing.device_token}"},
        )


def _voided_order(tablet: Tablet, key: bytes) -> tuple[p.Order, p.OrderLine]:
    """A sent dish Ana voids with "Se acabó", Marisol's PIN (as `key` signs it) allowing it."""
    check_id, line_id = uuid4(), uuid4()
    void = p.LineVoid(
        at=tablet.at(10),
        by=demo.ANA,
        authorized_by=demo.MARISOL,
        reason_code="out_of_stock",
        was_prepared=False,
    )
    message = pin.authorization_message(demo.MARISOL, tablet.device, "void", line_id, void.at)
    void = void.model_copy(update={"authorization_proof": pin.prove(key, message)})
    line = p.OrderLine.model_validate(
        {
            "id": line_id, "menu_item_id": DISH.id, "name": DISH.name, "qty": D("1"),
            "price": DISH.price, "tax_rate": DISH.tax_rate, "check_id": check_id,
            "created_at": tablet.at(1), "created_by": demo.ANA, "device_id": tablet.device,
            "sent_at": tablet.at(2), "amounts": NONE, "void": void,
        }
    )  # fmt: skip
    head = {
        "id": uuid4(), "location_id": demo.LOC, "business_date": tablet.now.date(),
        "folio": "R-2330", "channel": p.OrderChannel.takeout, "status": p.OrderStatus.open,
        "opened_at": tablet.at(0), "opened_by": demo.ANA, "assigned_to": demo.ANA,
        "device_id": tablet.device, "updated_at": tablet.at(10),
        "checks": [p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
        "lines": [line], "totals": ZERO,
    }  # fmt: skip
    return compute_order(p.Order.model_validate(head)), line


def _mark_proof(tablet: Tablet, key: bytes, at: dt.datetime) -> str:
    message = pin.authorization_message(demo.MARISOL, tablet.device, "item_sold_out", DISH.id, at)
    return pin.prove(key, message)


def _for_sale() -> bool:
    return next(m for m in STATE.menu_items() if m.id == DISH.id).is_available


def _restore() -> None:
    STATE.availability_clock.pop(DISH.id, None)
    held = next(m for m in STATE.menu_items() if m.id == DISH.id)
    if not held.is_available:
        STATE.change_menu_item(held.model_copy(update={"is_available": True, "sold_out": None}))


def _void_of(order_id: UUID) -> p.LineVoid | None:
    held = STATE.orders.get(order_id)
    assert held is not None
    return held[1].lines[0].void


def test_one_pin_typing_signs_the_void_and_the_mark_each_checked_on_its_own() -> None:
    try:
        tablet = Tablet()
        marisol = tablet.keys[demo.MARISOL]
        order, line = _voided_order(tablet, marisol)
        assert line.void is not None
        assert tablet.push(order) == []
        answer = tablet.mark(line.void.at, _mark_proof(tablet, marisol, line.void.at))
        assert answer.status_code == 200, answer.text
        got = ItemAvailability.model_validate(answer.json())
        assert (got.applied, got.is_available, got.changed_at) == (True, False, line.void.at)
        assert got.sold_out is not None and got.sold_out.by == demo.MARISOL
        assert _for_sale() is False
        stored = _void_of(order.id)
        assert stored is not None and stored.authorized_by == demo.MARISOL
    finally:
        _restore()


def test_the_voids_proof_never_marks_the_dish() -> None:
    try:
        tablet = Tablet()
        marisol = tablet.keys[demo.MARISOL]
        order, line = _voided_order(tablet, marisol)
        assert line.void is not None and line.void.authorization_proof is not None
        assert tablet.push(order) == []
        # A modified tablet sends the void's own proof as the mark's: refused, nothing changes.
        assert tablet.mark(line.void.at, line.void.authorization_proof).status_code == 403
        assert _for_sale() is True
    finally:
        _restore()


def test_a_wrong_pin_marks_nothing_and_the_void_is_stored_but_flagged() -> None:
    try:
        tablet = Tablet()
        # Not Marisol's PIN: Ana's key signing in Marisol's name.
        wrong = tablet.keys[demo.ANA]
        order, line = _voided_order(tablet, wrong)
        assert line.void is not None
        assert tablet.push(order) == [p.SyncFlag.identity_unverified]
        assert _void_of(order.id) is not None  # kept, never refused
        assert (
            tablet.mark(line.void.at, _mark_proof(tablet, wrong, line.void.at)).status_code == 403
        )
        assert _for_sale() is True
    finally:
        _restore()
