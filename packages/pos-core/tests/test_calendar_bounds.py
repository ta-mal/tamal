"""#1009: a sale is never refused for its device's clock. An instant before 1970 or from the year
2200 on is stored at the edge of the calendar and the document is flagged `clock_skew`
(docs/tamal/03-api-contract.md section 5)."""

import datetime as dt
from typing import Any

import pytest
from pos_documents import CTX, cash, line, order, shift
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.calendar import EARLIEST_INSTANT, LAST_INSTANT

YEAR_1 = dt.datetime(1, 1, 1, tzinfo=dt.UTC)
YEAR_2200 = dt.datetime(2200, 1, 1, tzinfo=dt.UTC)
YEAR_9999 = dt.datetime(9999, 12, 31, 23, tzinfo=dt.UTC)


@pytest.mark.parametrize(
    ("sent", "stored"),
    [
        (YEAR_1, EARLIEST_INSTANT),
        (dt.datetime(1969, 12, 31, 23, 59, tzinfo=dt.UTC), EARLIEST_INSTANT),
        (YEAR_2200, LAST_INSTANT),
        (YEAR_9999, LAST_INSTANT),
    ],
)
def test_an_order_with_a_far_clock_is_stored_at_the_edge_and_flagged(
    sent: dt.datetime, stored: dt.datetime
) -> None:
    far = order([line(1)], updated_at=sent)

    merged = merge_push(push(far), StoredDocuments(), CTX)

    assert merged.results[0].outcome is PushOutcome.applied
    assert SyncFlag.clock_skew in merged.results[0].flags
    [held] = merged.orders
    assert held.updated_at == stored
    assert SyncFlag.clock_skew in held.flags


def test_a_pushed_edge_is_flagged_again_so_the_flag_never_goes() -> None:
    far = order([line(1)], updated_at=YEAR_2200)
    server = StoredDocuments(
        orders={x.id: x for x in merge_push(push(far), StoredDocuments(), CTX).orders}
    )
    again = order([line(1)], updated_at=LAST_INSTANT)

    merged = merge_push(push(again), server, CTX)

    assert SyncFlag.clock_skew in merged.results[0].flags


def test_a_shift_and_a_cash_movement_with_a_far_clock_are_stored_and_flagged() -> None:
    far_shift = shift(1, opened_at=YEAR_2200)
    far_cash = cash(1, created_at=YEAR_1)

    merged = merge_push(push(far_shift, far_cash), StoredDocuments(), CTX)

    assert [r.outcome for r in merged.results] == [PushOutcome.applied] * 2
    assert all(SyncFlag.clock_skew in r.flags for r in merged.results)
    assert merged.shifts[0].opened_at == LAST_INSTANT
    assert merged.cash_movements[0].created_at == EARLIEST_INSTANT


def test_a_normal_clock_is_left_as_it_is() -> None:
    near: Any = order([line(1)])

    merged = merge_push(push(near), StoredDocuments(), CTX)

    assert merged.results[0].flags == []
    assert merged.orders[0].updated_at == near.updated_at
    assert isinstance(merged.orders[0], p.Order)
