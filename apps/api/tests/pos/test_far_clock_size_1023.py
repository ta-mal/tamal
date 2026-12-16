"""#1023 (from #1016): the size of a document is measured the same way on arrival and after the
server writes it. A device that writes instants shorter than the server (`2300-01-01T00:00Z`)
has a document under the limit as sent and over it as written; it is now answered on arrival,
`rejected` with `invalid`, like any document over the limit, never stored and then refused
`out_of_range` after the merge. No database."""

import datetime as dt
import json

from pos_documents import CTX, order
from pydantic import JsonValue
from test_far_clock_size_1016 import _near_the_limit
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.sync import (
    MAX_DOCUMENT_BYTES,
    PushEntity,
    PushOutcome,
    PushRejection,
    check_document,
)
from tamal_pos_core import StoredDocuments, merge_push

YEAR_2300 = dt.datetime(2300, 1, 1, tzinfo=dt.UTC)


def _short_form(doc: p.Order) -> dict[str, JsonValue]:
    """The document as a device writing `2300-01-01T00:00Z` sends it."""
    text = json.dumps(doc.model_dump(mode="json")).replace(
        "2300-01-01T00:00:00Z", "2300-01-01T00:00Z"
    )
    sent: dict[str, JsonValue] = json.loads(text)
    return sent


def _over_once_written() -> p.Order:
    near = _near_the_limit(YEAR_2300, 0)
    first = near.lines[0].model_copy(update={"name": near.lines[0].name + "x" * 40})
    return order([first, *near.lines[1:]])


def test_a_short_instant_document_over_the_limit_once_written_is_answered_on_arrival() -> None:
    sent = _short_form(_over_once_written())
    assert len(json.dumps(sent)) <= MAX_DOCUMENT_BYTES

    result = check_document(p.Order, PushEntity.order, sent)

    assert getattr(result, "outcome", None) is PushOutcome.rejected
    assert result.code is PushRejection.invalid  # type: ignore[union-attr]


def test_a_short_instant_document_under_the_limit_once_written_is_stored() -> None:
    near = _near_the_limit(YEAR_2300, 40)
    sent = _short_form(near)

    result = check_document(p.Order, PushEntity.order, sent)

    assert not hasattr(result, "outcome")
    merged = merge_push(push(near), StoredDocuments(), CTX)
    assert merged.results[0].outcome is PushOutcome.applied
