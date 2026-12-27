"""#1689 (proposed): the server's checks of a dish refund (#1679 follow-up, security review).

- The manager's PIN proof signs the refund's money and dishes
  (`pin.dish_refund_authorization_message`): a proof made for one refund (a smaller amount,
  another dish, another payment, drawer, tip, reason or cycle) does not check for another. The
  refund is stored, its event marked `unproven`, the order `identity_unverified`, never refused.
- A refund nobody with `pos.void` allowed is marked `unproven` too, and its corte row says
  `unverified` ("revisar"); the money still left the drawer.
- A refund paid from a drawer that is no shift of the location the server knows is
  `sync_conflict`.
Fixed clocks: `at(seconds)`.
"""

from dataclasses import replace
from decimal import Decimal as D
from typing import Any
from uuid import UUID

import pos_documents
import pytest
from pos_documents import CASHIER, DEVICE0, MANAGER, authorization, shift, uid
from shift_vectors_dish_refunds import _refunds_at_the_cap
from test_dish_refund_1679 import CHECKED, COCA, QUESADILLA, _corte, _mesa1, _refund, _with
from test_flags_shifts_and_push import push
from test_waiter_tips_1576 import OPEN

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import StoredDocuments, merge_order, merge_push
from tamal_pos_core.shift_report import shift_report

STRANGER = uid(9, 99)
"""A shift id no location holds."""


def _merge(doc: p.Order, ctx: Any = CHECKED) -> p.Order:
    merged = merge_order(None, doc, ctx).document
    assert merged is not None
    return merged


def _refund_event(doc: p.Order) -> p.OrderEvent:
    (refund,) = [e for e in doc.events if e.kind is p.OrderEventKind.dish_refunded]
    return refund


def _signed(refund: p.OrderEvent, doc: p.Order, **signed: Any) -> p.OrderEvent:
    """`refund` with the manager's proof made for what `signed` says instead."""
    proof = pos_documents.refund_authorization(MANAGER, refund, doc.id, **signed)
    return refund.model_copy(update={"authorization_proof": proof})


def test_the_honest_refund_is_proven_and_its_corte_row_is_clean() -> None:
    doc = _mesa1()
    stored = _merge(_with(doc, _refund(1, doc, [(COCA, "1")])))
    assert SyncFlag.identity_unverified not in stored.flags
    assert not _refund_event(stored).unproven
    (row,) = _corte([stored]).dish_refund_items
    assert (row.over, row.unverified) == (False, False)


@pytest.mark.parametrize(
    "signed",
    [
        pytest.param({"amount": 100}, id="a smaller amount"),
        pytest.param({"items": [(QUESADILLA, D(1))]}, id="another dish"),
        pytest.param({"items": [(COCA, D(1)), (QUESADILLA, D(1))]}, id="one dish more"),
        pytest.param({"tip": 750}, id="the tip too"),
        pytest.param({"payment_id": uid(9, 1)}, id="another payment"),
        pytest.param({"shift_id": uid(9, 2)}, id="another drawer"),
        pytest.param({"reason_code": "calidad"}, id="another reason"),
        pytest.param({"cycle": 1}, id="another cycle"),
    ],
)
def test_a_proof_made_for_another_refund_does_not_check(signed: dict[str, Any]) -> None:
    """Security review of #1684: a manager's PIN given for a small refund never covers a bigger
    one, nor another dish: the refund is kept, marked and flagged, and the corte says so."""
    doc = _mesa1()
    # two Coca-Colas back, by the rule's amount; the proof was made for something else
    honest = _refund(1, doc, [(COCA, "2")])
    stored = _merge(_with(doc, _signed(honest, doc, **signed)))
    assert SyncFlag.identity_unverified in stored.flags
    assert _refund_event(stored).unproven
    (row,) = _corte([stored]).dish_refund_items
    assert row.unverified and not row.over
    # the money still left: the corte counts it
    assert _corte([stored]).dish_refunds == row.amount


def test_a_proof_for_amount_a_is_not_trusted_for_amount_b() -> None:
    """The proof made for one Coca-Cola ($27) on a refund of both ($54), event and amount by the
    rule: the server does not trust it."""
    doc = _mesa1()
    small = _refund(1, doc, [(COCA, "1")])
    big = _refund(1, doc, [(COCA, "2")])
    small_data = p.DishRefundData.model_validate(small.data)
    big_data = p.DishRefundData.model_validate(big.data)
    assert small_data.amount < big_data.amount
    forged = big.model_copy(update={"authorization_proof": small.authorization_proof})
    stored = _merge(_with(doc, forged))
    assert SyncFlag.identity_unverified in stored.flags
    assert _corte([stored]).dish_refund_items[0].unverified


def test_the_old_event_proof_of_an_older_tablet_is_kept_and_marked() -> None:
    """A tablet before #1689 signs the v3 event message (kind, order, cycle): stored, marked,
    flagged, never refused."""
    doc = _mesa1()
    refund = _refund(1, doc, [(COCA, "1")])
    old = authorization(
        MANAGER, "event", refund.id, t=60, event_kind="dish_refunded", order_id=doc.id, cycle=0
    )
    stored = _merge(_with(doc, refund.model_copy(update={"authorization_proof": old})))
    assert SyncFlag.identity_unverified in stored.flags
    assert _corte([stored]).dish_refund_items[0].unverified


@pytest.mark.parametrize("manager", [None, CASHIER], ids=["nobody", "a cashier"])
def test_a_refund_nobody_with_pos_void_allowed_is_marked_on_the_corte(manager: UUID | None) -> None:
    """Item 2: no manager's PIN, or the PIN of someone who may not void: the refund is kept and
    lowers the drawer (the money went), the order is held, and its corte row says unverified."""
    doc = _mesa1()
    stored = _merge(_with(doc, _refund(1, doc, [(COCA, "1")], pay=1, manager=manager)))
    assert SyncFlag.permission_missing in stored.flags
    assert _refund_event(stored).unproven
    (row,) = _corte([stored]).dish_refund_items
    assert row.unverified
    assert row.method is p.PaymentMethod.cash and row.amount > 0


def test_the_mark_is_set_when_the_refund_arrives_and_stays() -> None:
    """The server's mark, set once: a later push of the same refund (the server learned of it
    already) neither clears it nor sets it on an honest one."""
    doc = _mesa1()
    alone = _with(doc, _refund(1, doc, [(COCA, "1")], manager=None))
    first = _merge(alone)
    again = merge_order(first, alone, CHECKED).document or first
    assert _refund_event(again).unproven
    honest = _with(doc, _refund(2, doc, [(COCA, "1")]))
    kept = _merge(honest)
    again = merge_order(kept, honest, CHECKED).document or kept
    assert not _refund_event(again).unproven


def _shifted(doc: p.Order, shift_id: UUID) -> p.Order:
    refund = _refund(1, doc, [(COCA, "1")])
    data = refund.data | {"shift_id": str(shift_id)}
    moved = refund.model_copy(update={"data": data})
    return _with(doc, _signed(moved, doc))


def test_a_refund_paid_from_an_unknown_drawer_is_flagged() -> None:
    """Item 3: a refund whose `shift_id` is no shift of the location the server knows (unknown,
    or another location's) pays from no drawer and no corte lists it: `sync_conflict`."""
    known = replace(CHECKED, refund_shifts=frozenset({OPEN.id}))
    doc = _mesa1()
    stranger = _merge(_shifted(doc, STRANGER), known)
    assert SyncFlag.sync_conflict in stranger.flags
    assert SyncFlag.identity_unverified not in stranger.flags  # proven: only the drawer is wrong
    assert _corte([stranger]).dish_refund_items == []
    honest = _merge(_shifted(doc, OPEN.id), known)
    assert SyncFlag.sync_conflict not in honest.flags


def test_a_drawer_pushed_with_its_refund_counts_and_another_locations_does_not() -> None:
    """`merge_push` adds the shifts of this location the push brings to `refund_shifts`: a
    drawer opened offline and pushed with its first refund is known; one of another location
    the same push brings is not."""
    none_held = replace(CHECKED, refund_shifts=frozenset())
    here = shift(5, device_id=DEVICE0)
    away = shift(6, device_id=DEVICE0).model_copy(update={"location_id": uid(9, 98)})
    doc = _mesa1()

    def order_flags(drawer: p.Shift) -> list[SyncFlag]:
        merged = merge_push(
            push(_shifted(doc, drawer.id), drawer, device_id=DEVICE0), StoredDocuments(), none_held
        )
        (stored,) = merged.orders
        return list(stored.flags)

    assert SyncFlag.sync_conflict not in order_flags(here)
    assert SyncFlag.sync_conflict in order_flags(away)


def test_the_drawer_is_not_checked_when_the_server_does_not_say_which_it_holds() -> None:
    doc = _mesa1()
    assert SyncFlag.sync_conflict not in _merge(_shifted(doc, STRANGER)).flags


def test_the_message_signs_each_part() -> None:
    staff, device, event, order, pay, shift = (uid(1, n) for n in range(6))
    at = OPEN.opened_at
    base: dict[str, Any] = {
        "order_id": order,
        "cycle": 0,
        "payment_id": pay,
        "shift_id": shift,
        "items": [(uid(2, 1), D("1.000")), (uid(2, 2), D("2"))],
        "amount": 5400,
        "tip": 0,
        "reason_code": "no_llego",
    }
    message = pin.dish_refund_authorization_message(staff, device, event, at, **base)
    lines = message.decode("ascii").split("\n")
    assert lines[0] == "tamal/pin-authorization/v4"
    assert lines[3] == "dish_refund"
    assert lines[12] == f"{uid(2, 1)}:1,{uid(2, 2)}:2"  # each quantity in its shortest form
    assert lines[13] == "no_llego"
    no_reason = pin.dish_refund_authorization_message(
        staff, device, event, at, **(base | {"reason_code": None})
    )
    assert no_reason.decode("ascii").endswith("\n-")
    with pytest.raises(ValueError):
        pin.dish_refund_authorization_message(staff, device, event, at, **(base | {"items": []}))
    with pytest.raises(ValueError):
        pin.authorization_message(staff, device, pin.DISH_REFUND_SUBJECT, event, at)


def test_the_list_cap_keeps_a_flagged_refund_before_a_bigger_clean_one() -> None:
    """52 cash refunds: 50 clean quesadillas, a smaller Coca-Cola marked unproven and a $1.00 one
    that went over. The corte lists 50: both flagged rows stay, two clean quesadillas are left out
    (security review, #1689)."""
    _, _, under_test, shifts, orders, movements, _ = _refunds_at_the_cap()
    (shift,) = [s for s in shifts if s.id == under_test]
    report = shift_report(shift, orders, movements, location_name="Centro", names={}, shifts=shifts)
    assert len(report.dish_refund_items) == 50
    assert report.dish_refund_items_omitted == 2
    assert [r.amount for r in report.dish_refund_items if r.unverified] == [3000]
    assert [r.amount for r in report.dish_refund_items if r.over] == [100]
