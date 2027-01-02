"""#2049: the waiter who sent a dish takes it back with no manager's PIN only within
`QUICK_VOID.receipt` of the server's own receipt of the send (`pos_order_line.sent_received_at`),
and only when the kitchen had not started it by the server's receipts of its events. Anything else
is stored, never refused, and flagged `permission_missing`; the verdict is worked out again from
the stored receipts on a later push."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from pos_documents import priced
from push_rig import Rig, at

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushResponse

pytestmark = pytest.mark.db

SENT = at(1)
"""The tablet's `sent_at` of the beer (`at` counts minutes)."""


def sent_beer(rig: Rig, tablet: UUID, waiter: UUID) -> p.Order:
    check = uuid4()
    beer = rig.line(tablet, check, waiter, price=4500).model_copy(update={"sent_at": SENT})
    sent = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.sent, at=SENT, by=waiter, device_id=tablet,
        data={"line_ids": [str(beer.id)]},
    )  # fmt: skip
    return rig.order(tablet, waiter, [beer], check=check, events=[sent], t=1)


def quick_voided(order: p.Order, waiter: UUID, *events: p.OrderEvent) -> p.Order:
    when = SENT + dt.timedelta(seconds=10)  # by the tablet's clock
    void = p.LineVoid(at=when, by=waiter, reason_code="wrong_item", was_prepared=False, quick=True)
    beer = order.lines[0].model_copy(update={"void": void})
    return priced(
        order.model_copy(
            update={"lines": [beer], "events": [*order.events, *events], "updated_at": when}
        )
    )


def now_plus(seconds: float) -> dt.datetime:
    return dt.datetime.now(dt.UTC) + dt.timedelta(seconds=seconds)


def flags_of(answer: PushResponse) -> list[SyncFlag]:
    flags = answer.results[0].flags
    assert SyncFlag.totals_mismatch not in flags  # the documents are honest but for the void
    return flags


def test_a_quick_void_ten_seconds_after_the_send_needs_no_manager(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("waiter")
    order = sent_beer(rig, tablet, waiter)
    rig.push(tablet, orders=[order], sent=at(2))
    answer = rig.push(tablet, orders=[quick_voided(order, waiter)], sent=now_plus(10))
    assert SyncFlag.permission_missing not in flags_of(answer)
    stored = rig.stored(order.id)
    assert stored is not None and stored.lines[0].void is not None
    assert stored.lines[0].void.quick  # the mark is kept


def test_a_quick_void_received_past_the_window_is_stored_and_flagged(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("waiter")
    order = sent_beer(rig, tablet, waiter)
    rig.push(tablet, orders=[order], sent=at(2))
    # The tablet says 10 seconds after the send; the server got the void minutes after it.
    answer = rig.push(tablet, orders=[quick_voided(order, waiter)], sent=now_plus(200))
    assert SyncFlag.permission_missing in flags_of(answer)
    stored = rig.stored(order.id)
    assert stored is not None and stored.lines[0].void is not None  # stored, never refused


def test_a_send_and_its_quick_void_in_one_push_are_flagged(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("waiter")
    order = sent_beer(rig, tablet, waiter)
    answer = rig.push(tablet, orders=[quick_voided(order, waiter)], sent=now_plus(10))
    assert SyncFlag.permission_missing in flags_of(answer)


def test_an_honest_quick_void_stays_clean_when_the_order_is_pushed_again_later(rig: Rig) -> None:
    """From the receipts the database kept (send and void), not from this push's clock."""
    tablet, waiter = rig.device(), rig.person("waiter")
    order = sent_beer(rig, tablet, waiter)
    rig.push(tablet, orders=[order], sent=at(2))
    voided = quick_voided(order, waiter)
    assert SyncFlag.permission_missing not in flags_of(
        rig.push(tablet, orders=[voided], sent=now_plus(10))
    )
    again = rig.push(tablet, orders=[voided], sent=now_plus(2 * 3600))
    assert SyncFlag.permission_missing not in flags_of(again)


def test_a_listo_the_server_got_before_the_void_keeps_it_flagged_later(rig: Rig) -> None:
    """The kitchen's "Listo" reached the server first, though the tablet dated it after the void:
    the kitchen had started, so a manager looks, also when the order comes again later."""
    tablet, waiter = rig.device(), rig.person("waiter")
    order = sent_beer(rig, tablet, waiter)
    rig.push(tablet, orders=[order], sent=at(2))
    ready = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.kitchen_ready, at=SENT + dt.timedelta(seconds=15),
        by=waiter, device_id=tablet, data={"line_ids": [str(order.lines[0].id)]},
    )  # fmt: skip
    cooked = order.model_copy(update={"events": [*order.events, ready]})
    rig.push(tablet, orders=[cooked], sent=now_plus(5))
    voided = quick_voided(order, waiter, ready)
    assert SyncFlag.permission_missing in flags_of(
        rig.push(tablet, orders=[voided], sent=now_plus(10))
    )
    again = rig.push(tablet, orders=[voided], sent=now_plus(2 * 3600))
    assert SyncFlag.permission_missing in flags_of(again)
