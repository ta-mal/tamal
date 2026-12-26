"""#1565 item 4 (proposed, recommended default): a birth in a fold's `copy_of` reads the same on
the server and the tablet.

Python's `datetime.fromisoformat` read forms the tablet's `copyOf.ts` refused (a space for the T,
the basic form, an offset of hours alone), the tablet read lower-case `t` and `z` and dates such
as February 30 that Python refused, and the tablet cut the 5-minute tolerance at the millisecond.
When one copy was named twice, the two sides could then pick different versions, so their cortes
and their unsent families differed. Both now read one strict RFC 3339 form, within the calendar
the server keeps, and compare to the microsecond. The cases are shared with the tablet
(`tests/vectors/copy_of.json`, `apps/app/src/local/copyOf.vectors.test.ts`)."""

import datetime as dt
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from pos_documents import event, uid

from tamal_pos_core.copy_of import births, copies_in, stable_id

VECTORS = json.loads((Path(__file__).parent / "vectors" / "copy_of.json").read_text("utf-8"))
EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)
ORDER = uid(9, 1)
VERSION = uid(3, 3)
COPY = stable_id("line", VERSION, ORDER)


def _fold(event_at: str, born: Any) -> Any:
    entry = {"copy": str(COPY), "dish": str(VERSION), "line": str(VERSION), "at": born}
    return event(1, "merged_in").model_copy(
        update={
            "at": dt.datetime.fromisoformat(event_at),
            "data": {"from_order_id": str(uid(9, 3)), "copy_of": [entry]},
        }
    )


@pytest.mark.parametrize("case", VECTORS["births"], ids=lambda c: repr(c["at"]))
def test_a_birth_reads_as_the_shared_vectors_say(case: dict[str, Any]) -> None:
    fold = _fold(case["event_at"], case["at"])
    found = copies_in([fold])[COPY].at
    read = None if found is None else (found - EPOCH) // dt.timedelta(microseconds=1)
    assert read == case["us"]
    assert (COPY in births([fold], ORDER)) is (case["us"] is not None)


FORMS: dict[str, Callable[[str], str]] = {
    "upper": str.upper,
    "braces": lambda s: "{" + s + "}",
    "urn": lambda s: "urn:uuid:" + s,
    "hex": lambda s: s.replace("-", ""),
}


@pytest.mark.parametrize("case", VECTORS["id_forms"], ids=lambda c: f"{c['field']}-{c['form']}")
def test_a_birth_counts_only_for_ids_in_their_canonical_form(case: dict[str, Any]) -> None:
    """#1565 review round 1: the tablet reads only canonical ids, so the server does too."""
    fold = _fold("2026-12-25T09:00:00Z", "2026-12-25T08:00:00Z")
    entry = dict(fold.data["copy_of"][0])
    entry[case["field"]] = FORMS[case["form"]](entry[case["field"]])
    fold = fold.model_copy(update={"data": {**fold.data, "copy_of": [entry]}})
    assert (COPY in births([fold], ORDER)) is case["born"]


def test_of_one_copy_named_twice_the_entry_with_a_birth_in_the_strict_form_wins() -> None:
    """The issue's case: the copy is named first with no birth (another version), then with a
    birth only the old Python reader took; neither side takes it now, so the first stands."""
    other = uid(3, 9)
    fold = _fold("2026-12-25T09:00:00Z", "2026-12-25 08:00:00+00:00")
    first = {"copy": str(COPY), "dish": str(other), "line": str(other)}
    data = {**fold.data, "copy_of": [first, *fold.data["copy_of"]]}
    assert copies_in([fold.model_copy(update={"data": data})])[COPY].line == other
    strict = {**fold.data["copy_of"][0], "at": "2026-12-25T08:00:00Z"}
    data = {**fold.data, "copy_of": [first, strict]}
    assert copies_in([fold.model_copy(update={"data": data})])[COPY].line == VERSION


@pytest.mark.parametrize("case", VECTORS["stable_ids"], ids=lambda c: c["id"])
def test_a_folds_id_is_the_shared_vectors(case: dict[str, Any]) -> None:
    assert str(stable_id(*case["parts"])) == case["id"]
