"""#1026 (from #1023 and #1025): the 256 KiB limit is measured after far-off instants are held at
their 20-character edge form, so a document that is over the limit only because its clock is
written long (`2200-01-01T00:00:00.123456Z`) is accepted, as the contract says ("never refused
for its clock"). A document that is over the limit for any other reason is still answered
`invalid`, unread. No database."""

import datetime as dt
import json

import pytest
from pos_documents import CTX
from pydantic import JsonValue
from test_far_clock_size_1016 import _near_the_limit
from test_flags_shifts_and_push import push

from mermia_api.pos import push_apply
from tamal_contracts import pos as p
from tamal_contracts.sync import (
    MAX_DOCUMENT_BYTES,
    PushEntity,
    PushOutcome,
    PushRejection,
    PushResult,
    check_document,
)
from tamal_pos_core import StoredDocuments, merge_push

YEAR_2200 = dt.datetime(2200, 1, 1, tzinfo=dt.UTC)
SHORT = "2200-01-01T00:00:00Z"
LONG = "2200-01-01T00:00:00.123456Z"


def _written_long(doc: p.Order, long: str = LONG) -> dict[str, JsonValue]:
    """The document as a device sends it that writes every far-off instant to the microsecond."""
    text = json.dumps(doc.model_dump(mode="json")).replace(SHORT, long)
    sent: dict[str, JsonValue] = json.loads(text)
    return sent


@pytest.mark.parametrize(
    "long",
    [
        LONG,
        "2200-01-01 00:00:00.123456Z",  # a space for the T
        "2200-01-01t00:00:00.123456z",  # lower case
        "2200-01-01T00:00:00,123456Z",  # a comma for the point
        "2200-01-01T00:00:00.123456+00:00",  # an offset for the Z
        "7258118400.123456789012",  # seconds since 1970, as text
        "7.2581184000000000000000000000e9",  # an exponent
    ],
)
def test_a_document_over_the_limit_only_for_its_far_off_clock_is_accepted(long: str) -> None:
    near = _near_the_limit(YEAR_2200, 0)
    sent = _written_long(near, long)
    assert len(json.dumps(sent)) > MAX_DOCUMENT_BYTES  # over as sent...

    result = check_document(p.Order, PushEntity.order, sent)

    assert not hasattr(result, "outcome")  # ...but not once the far-off clocks are held
    # the merge reads the long form the device sent, and what it stores is not too big
    request = push(near).model_copy(update={"orders": [sent]})
    merged = merge_push(request, StoredDocuments(), CTX)
    assert merged.results[0].outcome is PushOutcome.applied
    assert not push_apply._too_big(merged.orders[0])


def test_a_document_over_the_limit_for_real_is_still_answered_invalid() -> None:
    near = _near_the_limit(YEAR_2200, 0)
    first = near.lines[0].model_copy(update={"name": near.lines[0].name + "x" * 2_000})
    sent = _written_long(near.model_copy(update={"lines": [first, *near.lines[1:]]}))

    result = check_document(p.Order, PushEntity.order, sent)

    assert isinstance(result, PushResult)
    assert result.outcome is PushOutcome.rejected
    assert result.code is PushRejection.invalid
    assert result.message is not None and "larger than" in result.message
