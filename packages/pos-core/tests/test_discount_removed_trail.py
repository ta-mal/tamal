"""#920 (proposed): a discount that disappears with no `discount_removed` event is flagged.

The tablet leaves a trail when it takes a discount or courtesy off (#847). A modified one that
pushes `discount: null` without it is stored and flagged `identity_unverified`, never refused
(contract section 5). A removal with its trail, and a device that never saw the discount, are
no flag.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    discount,
    edit,
    event,
    line,
    order,
    pin_session,
    with_line,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

CHECKED = replace(
    CTX,
    device_id=DEVICE0,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    menu_item_ids=ITEMS,
    pin_sessions=[
        pin_session(1, WAITER, t=0),
        pin_session(2, CASHIER, t=0),
        pin_session(3, MANAGER, t=0),
    ],
)
LINE = line(1)


def trail(
    t: float, line_id: UUID | None, n: int = 1, *, kind: str = "discount_removed"
) -> p.OrderEvent:
    data = {} if line_id is None else {"line_id": str(line_id)}
    return event(n, kind, t=t, by=WAITER).model_copy(
        update={"data": {"kind": "percent", "percent": "50", "reason_code": "promo", **data}}
    )


def held(*, on_line: bool) -> p.Order:
    """What the server holds: a 50 % discount a manager gave in their own name, stored clean."""
    gift = discount("50", t=5, by=MANAGER)
    base = order([LINE])
    mine = (
        edit(base, 5, lines=with_line(base, LINE.id, t=5, discount=gift))
        if on_line
        else edit(base, 5, discount=gift)
    )
    stored = merge_order(None, mine, CHECKED)
    assert stored.document is not None and stored.result.flags == []
    return stored.document


def flags_of_removal(
    stored: p.Order, *, on_line: bool, events: list[p.OrderEvent], t: float = 20
) -> list[SyncFlag]:
    if on_line:
        gone = edit(stored, t, lines=with_line(stored, LINE.id, t=t, discount=None))
    else:
        gone = edit(stored, t, discount=None)
    pushed = gone.model_copy(update={"events": [*stored.events, *events]})
    merged = merge_order(stored, pushed, CHECKED)
    assert merged.result.outcome is not PushOutcome.rejected
    assert merged.document is not None
    left = merged.document.lines[0].discount if on_line else merged.document.discount
    assert left is None, "the removal still stands: it is stored, never refused"
    return merged.result.flags


def test_a_line_discount_removed_with_no_event_is_flagged() -> None:
    assert flags_of_removal(held(on_line=True), on_line=True, events=[]) == [
        SyncFlag.identity_unverified
    ]


def test_an_order_discount_removed_with_no_event_is_flagged() -> None:
    assert flags_of_removal(held(on_line=False), on_line=False, events=[]) == [
        SyncFlag.identity_unverified
    ]


def test_a_removal_with_its_event_is_clean() -> None:
    assert flags_of_removal(held(on_line=True), on_line=True, events=[trail(20, LINE.id)]) == []
    assert flags_of_removal(held(on_line=False), on_line=False, events=[trail(20, None)]) == []


def test_an_event_for_another_line_or_the_order_does_not_cover_a_line() -> None:
    other = trail(20, line(2).id)
    assert flags_of_removal(held(on_line=True), on_line=True, events=[other]) == [
        SyncFlag.identity_unverified
    ]
    on_order = trail(20, None)
    assert flags_of_removal(held(on_line=True), on_line=True, events=[on_order]) == [
        SyncFlag.identity_unverified
    ]
    on_line = trail(20, LINE.id)
    assert flags_of_removal(held(on_line=False), on_line=False, events=[on_line]) == [
        SyncFlag.identity_unverified
    ]


def test_an_older_removal_event_does_not_cover_a_later_discount() -> None:
    """The discount stands from second 5: a removal event of second 2 is an earlier one."""
    old = trail(2, LINE.id)
    stored = held(on_line=True)
    assert flags_of_removal(stored, on_line=True, events=[old]) == [SyncFlag.identity_unverified]


def test_an_event_of_another_kind_does_not_cover_it() -> None:
    wrong = trail(20, LINE.id, kind="sent")
    assert flags_of_removal(held(on_line=True), on_line=True, events=[wrong]) == [
        SyncFlag.identity_unverified
    ]


def test_a_device_that_never_saw_the_discount_is_not_a_removal() -> None:
    """It pushes the order with no discount and an older clock: the server's discount stands."""
    stored = held(on_line=True)
    stale = order([LINE]).model_copy(update={"updated_at": at(1)})
    merged = merge_order(stored, stale, CHECKED)
    assert merged.document is not None and merged.document.lines[0].discount is not None
    assert SyncFlag.identity_unverified not in merged.result.flags


def test_where_no_proofs_are_checked_nothing_is_asked() -> None:
    stored = held(on_line=True)
    gone = edit(stored, 20, lines=with_line(stored, LINE.id, t=20, discount=None))
    merged = merge_order(stored, gone, replace(CTX, device_id=DEVICE0))
    assert SyncFlag.identity_unverified not in merged.result.flags


def test_the_flag_stays_after_a_later_clean_push() -> None:
    stored = held(on_line=True)
    gone = edit(stored, 20, lines=with_line(stored, LINE.id, t=20, discount=None))
    first = merge_order(stored, gone, CHECKED)
    assert first.document is not None
    again = merge_order(first.document, gone, CHECKED)
    assert again.result.flags == [SyncFlag.identity_unverified]
