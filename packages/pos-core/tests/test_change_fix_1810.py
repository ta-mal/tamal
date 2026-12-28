"""#1810 (proposed, recommended default "corregir-cambio", waiter loop r46): "Corregir cambio".

Ana (CASHIER) sells a $45.00 beer paid with $100.00 ($55.00 change due) and gives $5.00. She
records "Corregir cambio" on the sale: a `change_corrected` event naming the payment, its shift
and the $5.00 given. The drawer then expects $50.00 more. With no PIN only the cashier who took
the payment may, while the server does not hold its shift closed; a manager's PIN may always.
The server marks anything else as it arrives (stored, never refused): counted nowhere, the order
`permission_missing`. Fixed clocks: `at(seconds)`.
"""

from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import CASHIER, CTX, ITEMS, MANAGER, STAFF, WAITER, at, shift, shift_close, uid
from shift_vectors_change_fix import _fix, _venta
from shift_vectors_drawer_tips import S1

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.shifts import expected_cash_of

BETO = UUID(int=16)  # another cashier
KNOWS = replace(CTX, staff={**STAFF, BETO: ROLE_PERMISSIONS[Role.cashier]}, menu_item_ids=ITEMS)
OPEN = shift(1)
CLOSED = shift(1, close=shift_close(35, 54500))
SALE_CASH = 150000 + 4500  # the float and the beer


def _stored(*pushes: p.Order, ctx: object = KNOWS) -> p.Order:
    held: p.Order | None = None
    for pushed in pushes:
        held = merge_order(held, pushed, ctx).document  # type: ignore[arg-type]
    assert held is not None
    return held


def _closed_ctx() -> object:
    """The server already holds Ana's shift closed when the push arrives."""
    return replace(KNOWS, closed_shifts={S1: CLOSED})


def _drawer(doc: p.Order, the_shift: p.Shift = OPEN) -> int:
    return expected_cash_of(the_shift, [doc], [], shifts=[the_shift])


def _marked(doc: p.Order) -> bool:
    fixes = [e for e in doc.events if e.kind is p.OrderEventKind.change_corrected]
    assert fixes
    return all(e.unproven for e in fixes)


def test_the_cashier_who_took_it_corrects_it_in_her_open_shift() -> None:
    beer = _venta(1, 4500, 10000)
    assert _drawer(_stored(beer)) == SALE_CASH
    doc = _stored(_fix(1, beer, 500, t=40))
    assert not _marked(doc)
    assert SyncFlag.permission_missing not in doc.flags
    assert _drawer(doc) == SALE_CASH + 5000


def test_after_the_server_holds_the_shift_closed_she_needs_a_manager() -> None:
    doc = _stored(_fix(1, _venta(1, 4500, 10000), 500, t=30), ctx=_closed_ctx())
    assert _marked(doc)
    assert SyncFlag.permission_missing in doc.flags
    assert _drawer(doc, CLOSED) == SALE_CASH  # counted nowhere


def test_the_window_is_the_servers_record_never_the_tablets_clock() -> None:
    # dated before the close on the tablet, but the server held the shift closed: marked
    early = _fix(1, _venta(1, 4500, 10000), 500, t=30)
    assert _marked(_stored(early, ctx=_closed_ctx()))
    # dated after the close the tablet wrote, while the server did not hold it closed: counts
    late = _fix(1, _venta(1, 4500, 10000), 500, t=90)
    assert not _marked(_stored(late))


def test_a_correction_dated_ahead_of_the_servers_clock_is_marked() -> None:
    """#1810 security review: the latest correction stands, so one dated hours ahead would
    outlast a manager's later one. Past the clock skew tolerance it is marked as it arrives."""
    ahead = _fix(1, _venta(1, 4500, 10000), 500, t=40 + 6 * 3600)
    arrived = replace(KNOWS, received_at=at(40))
    assert _marked(_stored(ahead, ctx=arrived))
    on_time = _fix(1, _venta(1, 4500, 10000), 500, t=40)
    assert not _marked(_stored(on_time, ctx=arrived))


def test_a_managers_pin_corrects_another_shift_or_after_the_corte() -> None:
    fixed = _fix(1, _venta(1, 4500, 10000), 500, t=90, by=MANAGER, authorized_by=MANAGER)
    doc = _stored(fixed, ctx=_closed_ctx())
    assert not _marked(doc)
    assert SyncFlag.permission_missing not in doc.flags
    assert _drawer(doc, CLOSED) == SALE_CASH + 5000
    # a cashier who types her own PIN as the authorizer is no manager
    own = _fix(2, _venta(2, 4500, 10000), 500, t=90, authorized_by=CASHIER)
    assert _marked(_stored(own, ctx=_closed_ctx()))


def test_someone_who_did_not_take_the_payment_needs_a_manager() -> None:
    for by in (BETO, WAITER):
        doc = _stored(_fix(1, _venta(1, 4500, 10000), 500, t=40, by=by))
        assert _marked(doc), by
        assert SyncFlag.permission_missing in doc.flags
        assert _drawer(doc) == SALE_CASH


def test_the_mark_is_set_once_as_it_arrives() -> None:
    beer = _venta(1, 4500, 10000)
    fixed = _fix(1, beer, 500, t=40)
    # counted when it arrived in the open shift: still counted after the shift closed
    held = _stored(fixed)
    again = merge_order(held, fixed, _closed_ctx()).document  # type: ignore[arg-type]
    assert again is not None and not _marked(again)
    # and a device that writes `unproven: false` on a marked one changes nothing
    marked = _stored(fixed, ctx=_closed_ctx())
    retry = merge_order(marked, fixed, KNOWS).document
    assert retry is not None and _marked(retry)


def test_two_corrections_end_the_same_in_either_order_of_arrival() -> None:
    beer = _venta(1, 4500, 10000)
    first = _fix(1, beer, 3000, t=40)  # gave $30.00: +$25.00
    second = _fix(2, beer, 500, t=50)  # then "no, $5.00": +$50.00 stands
    one_way = _stored(first, second)
    other_way = _stored(second, first)
    assert _drawer(one_way) == _drawer(other_way) == SALE_CASH + 5000


def test_a_correction_filed_for_another_drawer_counts_in_none() -> None:
    other = shift(2, device_id=UUID(int=21))
    doc = _stored(_fix(1, _venta(1, 4500, 10000), 500, t=40, shift_id=other.id))
    assert _drawer(doc) == SALE_CASH
    assert expected_cash_of(other, [doc], [], shifts=[OPEN, other]) == other.opening_float


def test_too_much_change_takes_cash_out_and_a_card_has_none() -> None:
    doc = _stored(_fix(1, _venta(1, 4500, 10000), 6500, t=40))  # gave $65.00 of $55.00
    assert _drawer(doc) == SALE_CASH - 1000
    card = _stored(_fix(2, _venta(2, 4500, None, method="card"), 0, t=40))
    assert _drawer(card) == 150000


def test_a_managers_proof_signs_the_change_given_the_payment_and_the_drawer() -> None:
    message = pin.change_fix_authorization_message(
        MANAGER, UUID(int=20), UUID(int=7), at(0), order_id=UUID(int=9), cycle=1,
        payment_id=UUID(int=6), shift_id=S1, change_given=500,
    )  # fmt: skip
    assert message.decode().split("\n") == [
        "tamal/pin-authorization/v4", str(MANAGER), str(UUID(int=20)), "change_fix",
        str(UUID(int=7)), str(pin.instant_ms(at(0))), str(UUID(int=9)), "1", str(UUID(int=6)),
        str(S1), "500",
    ]  # fmt: skip
    with pytest.raises(ValueError):
        pin.change_fix_authorization_message(
            MANAGER, UUID(int=20), UUID(int=7), at(0), order_id=UUID(int=9), cycle=1,
            payment_id=UUID(int=6), shift_id=S1, change_given=-1,
        )  # fmt: skip


def test_a_reversed_payment_takes_its_correction_along() -> None:
    doc = _stored(_fix(1, _venta(1, 4500, 10000), 500, t=40))
    back = p.PaymentReversal(at=doc.events[-1].at, by=MANAGER, reason_code="wrong_method")
    gone = doc.model_copy(
        update={"payments": [doc.payments[0].model_copy(update={"reversal": back})]}
    )
    assert _drawer(gone) == 150000
    assert uid(6, 301) == doc.payments[0].id
