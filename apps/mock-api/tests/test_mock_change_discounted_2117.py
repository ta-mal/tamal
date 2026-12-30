"""TM-2117 (proposed, recommended default, waiter loop r120) in the mock: a dish with a discount
is changed on a paired tablet, whose PIN proofs the mock checks.

Ana gives 20 % off with Marisol's PIN, pushes, then the guest changes the dish:

- a note only (same dish, count and price): the discount goes with it, no PIN, no flag;
- two of them: Marisol's PIN again, one proof for the new line: no flag, and the audit is one
  discount re-approved (no `discount_removed`, the old version keeps its own);
- two of them with the old proof kept: stored, never refused, and flagged for the manager.

Each test sells its own takeout order on a tablet of its own.
"""

import datetime as dt
from decimal import Decimal as D
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.identity import PairResponse
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.devices import ALWAYS_PAIRS, proof_keys
from tamal_mock_api.state import STATE
from tamal_pos_core.replaced import with_superseded

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
NONE = p.LineAmounts(gross=0, discount=0, net=0, tax=0)


class Tablet:
    """A tablet of its own, with Ana's PIN session started a minute ago."""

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

    def allowed(self, line_id: UUID, seconds: int) -> p.Discount:
        """20 % Promoción that Ana gives on `line_id` and Marisol's PIN allows at `seconds`."""
        given = p.Discount(
            kind=p.DiscountKind.percent,
            percent=D("20"),
            reason_code="promo",
            at=self.at(seconds),
            by=demo.ANA,
            authorized_by=demo.MARISOL,
        )
        message = pin.discount_authorization_message(
            demo.MARISOL, self.device, "line_discount", line_id, given.at, "percent",
            percent=given.percent, amount=None, qty=None, reason_code="promo", note=None,
        )  # fmt: skip
        return given.model_copy(
            update={"authorization_proof": pin.prove(self.keys[demo.MARISOL], message)}
        )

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


def _order(tablet: Tablet, lines: list[p.OrderLine], order_id: UUID, check_id: UUID) -> p.Order:
    head = {
        "id": order_id, "location_id": demo.LOC, "business_date": tablet.now.date(),
        "folio": "R-2117", "channel": p.OrderChannel.takeout, "status": p.OrderStatus.open,
        "opened_at": tablet.at(0), "opened_by": demo.ANA, "assigned_to": demo.ANA,
        "device_id": tablet.device, "updated_at": max(x.created_at for x in lines),
        "checks": [p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
        "lines": with_superseded(lines), "totals": ZERO,
    }  # fmt: skip
    return compute_order(p.Order.model_validate(head))


def _dish(tablet: Tablet, check_id: UUID, seconds: int, **fields: object) -> p.OrderLine:
    item = demo.ITEM[demo.item_id("P001")]
    return p.OrderLine.model_validate(
        {
            "id": uuid4(), "menu_item_id": item.id, "name": item.name, "qty": D("1"),
            "price": item.price, "tax_rate": item.tax_rate, "check_id": check_id,
            "created_at": tablet.at(seconds), "created_by": demo.ANA, "device_id": tablet.device,
            "amounts": NONE,
        }
        | fields
    )  # fmt: skip


def _given() -> tuple[Tablet, UUID, UUID, p.OrderLine]:
    """A tablet that sold one dish with Marisol's 20 % on it and pushed it, stored clean."""
    tablet, order_id, check_id = Tablet(), uuid4(), uuid4()
    dish = _dish(tablet, check_id, 1)
    dish = dish.model_copy(update={"discount": tablet.allowed(dish.id, 2)})
    assert tablet.push(_order(tablet, [dish], order_id, check_id)) == []
    return tablet, order_id, check_id, dish


def _stored(order_id: UUID) -> p.Order:
    held = STATE.orders.get(order_id)
    assert held is not None
    return held[1]


def test_a_note_on_a_discounted_dish_keeps_the_discount_with_no_pin() -> None:
    tablet, order_id, check_id, old = _given()
    noted = _dish(tablet, check_id, 10, note="sin cebolla", replaces_line_id=old.id)
    noted = noted.model_copy(update={"discount": old.discount})
    assert tablet.push(_order(tablet, [old, noted], order_id, check_id)) == []
    kept = next(x for x in _stored(order_id).lines if x.id == noted.id)
    assert kept.discount == old.discount


def test_two_of_them_with_marisols_pin_again_is_one_discount_re_approved() -> None:
    tablet, order_id, check_id, old = _given()
    two = _dish(tablet, check_id, 10, qty=D("2"), replaces_line_id=old.id)
    two = two.model_copy(update={"discount": tablet.allowed(two.id, 10)})
    assert tablet.push(_order(tablet, [old, two], order_id, check_id)) == []
    stored = _stored(order_id)
    now = next(x for x in stored.lines if x.id == two.id)
    before = next(x for x in stored.lines if x.id == old.id)
    assert now.discount is not None and now.discount.authorized_by == demo.MARISOL
    assert now.amounts.discount == now.amounts.gross // 5
    assert before.superseded_by == two.id and before.discount == old.discount
    assert not [e for e in stored.events if e.kind is p.OrderEventKind.discount_removed]


def test_two_of_them_with_the_old_proof_is_stored_and_flagged_not_refused() -> None:
    tablet, order_id, check_id, old = _given()
    two = _dish(tablet, check_id, 10, qty=D("2"), replaces_line_id=old.id)
    two = two.model_copy(update={"discount": old.discount})
    flags = tablet.push(_order(tablet, [old, two], order_id, check_id))
    assert flags == [p.SyncFlag.identity_unverified]
    assert next(x for x in _stored(order_id).lines if x.id == two.id).discount == old.discount
