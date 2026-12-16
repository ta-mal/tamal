"""#1026 item 2: a far-off order that names another device on its new facts is stored as the
pushing device's, flagged `clock_skew`, and its manager's approval is held `identity_unverified`
(never refused). Another device's id on a new fact is itself suspicious, so the proof is not
checked as written: the same order from the pushing device's own facts is. No database."""

import datetime as dt
from uuid import UUID

import pytest
from pos_documents import DEVICE0
from test_far_clock_1016 import YEAR_1, YEAR_2200, _far_session
from test_far_clock_1023 import _far_void_order
from test_flags_shifts_and_push import CHECKED, push_with

from mermia_api.pos import push_prepare
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import StoredDocuments, merge_push

OTHER = UUID(int=99)


def _flags_as_the_api_prepares_it(order: p.Order, year: dt.datetime) -> list[SyncFlag]:
    request = push_with([_far_session(year)], order)
    docs = push_prepare.sort_out(request)
    owned = push_prepare.own_new_facts(docs, DEVICE0, orders={}, shifts={}, cash_movements={})
    ready = push_prepare.for_the_merge(request, docs.refused, owned)
    merged = merge_push(ready, StoredDocuments(), CHECKED)
    assert merged.results[1].outcome is PushOutcome.applied
    return merged.results[1].flags


@pytest.mark.parametrize("year", [YEAR_1, YEAR_2200])
def test_a_far_off_approval_on_another_devices_fact_is_held_not_refused(year: dt.datetime) -> None:
    mine = _far_void_order(year, year)
    named = mine.model_copy(
        update={"lines": [x.model_copy(update={"device_id": OTHER}) for x in mine.lines]}
    )

    assert SyncFlag.identity_unverified not in _flags_as_the_api_prepares_it(mine, year)
    flags = _flags_as_the_api_prepares_it(named, year)

    assert SyncFlag.clock_skew in flags
    assert SyncFlag.identity_unverified in flags
