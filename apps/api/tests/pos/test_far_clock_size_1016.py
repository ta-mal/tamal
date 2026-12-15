"""#1016 (from #1009): the server never refuses a sale that already happened, so holding a far-off
clock at the calendar's edge, and flagging it `clock_skew`, never takes an order past
`MAX_DOCUMENT_BYTES` and never gets it refused as too big. No database."""

import datetime as dt
import json

import pytest
from pos_documents import CTX, line, order
from test_flags_shifts_and_push import push

from mermia_api.pos import push_apply
from tamal_contracts import pos as p
from tamal_contracts.sync import MAX_DOCUMENT_BYTES, PushEntity, PushOutcome, check_document
from tamal_pos_core import StoredDocuments, merge_push

YEAR_2200 = dt.datetime(2200, 1, 1, tzinfo=dt.UTC)
YEAR_1 = dt.datetime(1, 1, 1, tzinfo=dt.UTC)


def _raw_size(doc: p.Order) -> int:
    return len(json.dumps(doc.model_dump(mode="json")))


def _near_the_limit(far: dt.datetime, spare: int) -> p.Order:
    """An order whose far-off lines are `spare` bytes under the limit, as the device sends it."""
    lines = []
    for n in range(1, 300):
        lines.append(line(n).model_copy(update={"created_at": far}))
        if _raw_size(order(lines)) > MAX_DOCUMENT_BYTES - 2_000:
            break
    padded = lines[-1].model_copy(
        update={"name": "x" * (MAX_DOCUMENT_BYTES - spare - _raw_size(order(lines)) + 6)}
    )
    near = order([*lines[:-1], padded])
    assert 0 <= MAX_DOCUMENT_BYTES - _raw_size(near) <= spare + 1
    return near


@pytest.mark.parametrize("far", [YEAR_2200, YEAR_1])
@pytest.mark.parametrize("spare", [0, 3, 40])
def test_a_far_clock_never_takes_an_order_past_the_limit(far: dt.datetime, spare: int) -> None:
    near = _near_the_limit(far, spare)
    sent = json.loads(near.model_dump_json())
    assert not hasattr(check_document(p.Order, PushEntity.order, sent), "outcome")

    merged = merge_push(push(near), StoredDocuments(), CTX)

    assert merged.results[0].outcome is PushOutcome.applied
    assert p.SyncFlag.clock_skew in merged.results[0].flags
    [held] = merged.orders
    assert not push_apply._too_big(held)


def test_every_mark_the_server_adds_has_room_outside_the_limit() -> None:
    """Clamping also moves the business date, a far-off session leaves work unverified and a
    merge can hold a price: none of those marks may get the sale refused as too big."""
    near = _near_the_limit(YEAR_2200, 3)
    marks = [
        p.SyncFlag.clock_skew,
        p.SyncFlag.business_date_adjusted,
        p.SyncFlag.identity_unverified,
        p.SyncFlag.price_changed,
    ]

    assert not push_apply._too_big(near.model_copy(update={"flags": marks}))


def test_flags_a_device_pads_still_count_toward_the_limit() -> None:
    near = _near_the_limit(YEAR_2200, 3)
    sent = json.loads(near.model_dump_json()) | {"flags": ["clock_skew"] * 5_000}

    refused = check_document(p.Order, PushEntity.order, sent)

    assert getattr(refused, "outcome", None) is PushOutcome.rejected
