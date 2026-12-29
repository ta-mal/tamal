"""TM-2153 (proposed, recommended default, waiter loop r131): a tablet whose clock is far off.

- A sale it makes is filed on the business day of the server's own clock when the push arrives,
  not the day its wrong clock says; it is stored, never refused, and keeps `clock_skew`.
- A clock of `changed_at` stamped in the future (past the server's clock by more than the clock
  skew tolerance) is moved back by the push's own gap, or, when the push cannot say when it
  happened, loses to a clock the server holds and is held at the server's clock otherwise; so a
  fast tablet cannot win every later last-writer comparison.
"""

import datetime as dt
from dataclasses import replace

from pos_documents import CTX, T0, at, edit, line, order, shift, with_line

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import PushContext, business_date, merge_order, merge_shift

AHEAD = 27 * 3600  # the r131 tablet: a dead battery that came back on the wrong date
MEXICO = replace(
    CTX, business_date_of=lambda instant: business_date(instant, "America/Mexico_City", dt.time(5))
)
TODAY = T0.date()  # 2026-12-01, T0 is 14:00 in Mexico City


def arriving(received: float, device_clock: float) -> PushContext:
    """The context of a push the server receives at second `received` of its clock, sent by a
    device whose clock read `device_clock` then."""
    return replace(MEXICO, received_at=at(received), sent_at=at(device_clock))


def skewed_sale(ahead: float) -> p.Order:
    """A bill a tablet `ahead` seconds off opened and dated by its own clock."""
    opened = at(ahead)
    return order(
        [line(1, t=ahead)],
        t=ahead,
        opened_at=opened,
        business_date=business_date(opened, "America/Mexico_City", dt.time(5)),
    )


def test_a_skewed_sale_is_filed_on_the_servers_day() -> None:
    for ahead in (AHEAD, -AHEAD):  # a clock ahead files on tomorrow, one behind on yesterday
        sale = skewed_sale(ahead)
        assert sale.business_date != TODAY
        ctx = arriving(60, 60 + ahead)
        merged = merge_order(None, sale, ctx)
        assert merged.document is not None  # stored, never refused
        assert merged.document.business_date == TODAY
        assert SyncFlag.clock_skew in merged.result.flags  # kept for audit
        assert SyncFlag.business_date_adjusted in merged.result.flags
        assert merged.document.opened_at == sale.opened_at  # the device's instant, as sent
        # decided once: the same document again changes nothing
        again = merge_order(merged.document, sale, ctx)
        assert again.result.outcome is PushOutcome.unchanged


def test_a_clock_within_the_tolerance_keeps_the_day_of_its_opening() -> None:
    # opened at 04:59 by a right clock, received at 05:01: the sale is of the day before
    night = T0.replace(hour=4, minute=59)
    sale = order([line(1)], opened_at=night, updated_at=night, business_date=dt.date(2026, 11, 30))
    ctx = replace(MEXICO, received_at=night + dt.timedelta(minutes=2), sent_at=night)
    merged = merge_order(None, sale, ctx)
    assert merged.document is not None
    assert merged.document.business_date == dt.date(2026, 11, 30)
    assert merged.result.flags == []


def test_a_shift_opened_on_a_skewed_clock_is_of_the_servers_day() -> None:
    opened = at(AHEAD)
    drawer = shift(opened_at=opened, business_date=opened.date())
    merged = merge_shift(None, drawer, arriving(60, 60 + AHEAD))
    assert merged.document is not None and merged.document.business_date == TODAY
    assert SyncFlag.clock_skew in merged.result.flags


def test_a_future_clock_does_not_beat_a_right_later_change() -> None:
    base = order([line(1)])
    stored = merge_order(None, base, arriving(0, 0)).document
    assert stored is not None
    # the fast tablet changes the note at real second 100 (its clock: 27 h later); the right
    # tablet changes it at real second 300
    fast = edit(base, 100 + AHEAD, note="Sin cebolla (rápida)")
    right = edit(base, 300, note="Sin cebolla")
    fast_ctx, right_ctx = arriving(110, 110 + AHEAD), arriving(310, 310)
    # either order of arrival ends with the right tablet's later change
    first = merge_order(stored, fast, fast_ctx).document
    assert first is not None
    one = merge_order(first, right, right_ctx).document
    second = merge_order(stored, right, right_ctx).document
    assert second is not None
    late_fast = replace(fast_ctx, received_at=at(320), sent_at=at(320 + AHEAD))
    two = merge_order(second, fast, late_fast).document
    for result in (one, two):
        assert result is not None
        assert result.note == "Sin cebolla"
        assert result.changed_at.note == at(300)
    # the fast tablet's change, alone, is kept, its clock moved back by its push's gap
    assert first.note == "Sin cebolla (rápida)"
    assert first.changed_at.note == at(100)


def test_a_fast_tablets_change_that_arrives_late_still_loses_to_a_later_right_one() -> None:
    base = order([line(1)])
    stored = merge_order(None, base, arriving(0, 0)).document
    assert stored is not None
    fast = edit(base, 100 + AHEAD, note="Primero")  # made at 100, pushed at 1000
    right = edit(base, 500, note="Después")
    fast_ctx, right_ctx = arriving(1000, 1000 + AHEAD), arriving(510, 510)
    a = merge_order(stored, fast, fast_ctx).document
    assert a is not None
    one = merge_order(a, right, replace(right_ctx, received_at=at(1010), sent_at=at(1010)))
    b = merge_order(stored, right, right_ctx).document
    assert b is not None
    two = merge_order(b, fast, fast_ctx)
    for result in (one.document, two.document):
        assert result is not None and result.note == "Después"


def test_a_stale_push_after_the_clock_is_fixed_does_not_beat_a_later_right_change() -> None:
    base = order([line(1)])
    stored = merge_order(None, base, arriving(0, 0)).document
    assert stored is not None
    fast = edit(base, 100 + AHEAD, note="F")  # made at 100 on a clock 27 h ahead
    s1 = merge_order(stored, fast, arriving(110, 110 + AHEAD)).document
    assert s1 is not None and s1.changed_at.note == at(100)
    s2 = merge_order(s1, edit(s1, 300, note="R"), arriving(310, 310)).document
    assert s2 is not None and s2.note == "R"
    # its clock is put right; its order, still waiting to go up, keeps the old future clock
    for when in (400, 500):
        s3 = merge_order(s2, fast, arriving(when, when)).document
        assert s3 is not None and s3.note == "R"
        assert s3.changed_at.note == at(300)


def test_a_fast_tablet_pushing_its_order_again_changes_nothing() -> None:
    base = order([line(1)])
    stored = merge_order(None, base, arriving(0, 0)).document
    assert stored is not None
    fast = edit(base, 100 + AHEAD, note="Sin cebolla")
    first = merge_order(stored, fast, arriving(110, 110 + AHEAD)).document
    assert first is not None
    # the same order again, its push taking a little longer: no clock moves
    again = merge_order(first, fast, arriving(400, 400 + AHEAD + 0.250))
    assert again.result.outcome is PushOutcome.unchanged
    # and its own next change, later on its clock, wins over its first
    later = edit(fast, 300 + AHEAD, note="Sin cebolla ni chile")
    after = merge_order(first, later, arriving(310, 310 + AHEAD)).document
    assert after is not None and after.note == "Sin cebolla ni chile"
    assert after.changed_at.note == at(300)


def test_a_future_line_clock_is_held_at_the_servers_clock() -> None:
    base = order([line(1)])
    stored = merge_order(None, base, arriving(0, 0)).document
    assert stored is not None
    line_id = base.lines[0].id
    held = edit(base, 100 + AHEAD)
    held = held.model_copy(update={"lines": with_line(held, line_id, t=100 + AHEAD, held=True)})
    merged = merge_order(stored, held, arriving(110, 110 + AHEAD)).document
    assert merged is not None
    assert merged.lines[0].held is True
    assert merged.lines[0].changed_at.hold == at(100)
    # a right tablet's release a little later wins over it
    released = edit(base, 200)
    released = released.model_copy(
        update={"lines": with_line(released, line_id, t=200, held=False)}
    )
    after = merge_order(merged, released, arriving(210, 210)).document
    assert after is not None and after.lines[0].held is False


def test_a_new_order_keeps_no_clock_in_the_future() -> None:
    sale = edit(skewed_sale(AHEAD), AHEAD, note="Mesa junto a la ventana")
    merged = merge_order(None, sale, arriving(60, 60 + AHEAD)).document
    assert merged is not None and merged.note == "Mesa junto a la ventana"
    assert merged.changed_at.note == at(0)  # when it happened, on the server's clock
    # a future clock on a push whose own clock is right is held at the server's clock
    right_push = merge_order(None, sale, arriving(60, 60)).document
    assert right_push is not None and right_push.changed_at.note == at(60)
