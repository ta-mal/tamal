"""#476: the shift report reads each order's `pos_order.end_history` as `StoredEnd`s. Only the
trigger writes it, but an order whose history is out of form is logged and left out (read as
it is now), so the report still answers for every other order."""

import datetime as dt
import json
import logging
from uuid import UUID

import pytest

from mermia_api.pos.order_reads import _end_history
from tamal_contracts.pos import OrderStatus
from tamal_pos_core.moved_sales import StoredEnd

GOOD, BAD = UUID(int=1), UUID(int=2)
RECEIVED = "2027-06-21T20:00:00+00:00"
CLOSED_AT = "2027-06-21T19:55:00+00:00"


def test_an_order_with_a_bad_history_is_left_out_and_logged(
    caplog: pytest.LogCaptureFixture,
) -> None:
    good = [{"received": RECEIVED, "status": "closed", "closed_at": CLOSED_AT,
             "cancelled_at": None}]  # fmt: skip
    bad = [{"received": RECEIVED, "status": "lost", "closed_at": None, "cancelled_at": None}]
    with caplog.at_level(logging.ERROR, logger="mermia_api.pos.order_reads"):
        found = _end_history(json.dumps({str(GOOD): good, str(BAD): bad}))
    assert found == {
        GOOD: [
            StoredEnd(
                received=dt.datetime.fromisoformat(RECEIVED), status=OrderStatus.closed,
                closed_at=dt.datetime.fromisoformat(CLOSED_AT), cancelled_at=None,
            )
        ]
    }  # fmt: skip
    assert [r.getMessage() for r in caplog.records] == [
        f"pos reads: order {BAD} has an end history outside its form"
    ]


@pytest.mark.parametrize(
    "entry",
    [
        {"status": "closed", "closed_at": None, "cancelled_at": None},
        {"received": "yesterday", "status": "closed", "closed_at": None, "cancelled_at": None},
        "closed",
    ],
)
def test_a_missing_or_unreadable_field_is_out_of_form(entry: object) -> None:
    assert _end_history(json.dumps({str(BAD): [entry]})) == {}
