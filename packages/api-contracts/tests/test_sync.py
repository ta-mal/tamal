"""A push is checked one document at a time: a bad document never drops the good ones."""

import datetime as dt
import json
from typing import Any
from uuid import UUID

import pytest
from build_vectors import DEVICE, LOC, line, order
from pydantic import ValidationError

from tamal_contracts import pos as p
from tamal_contracts.sync import (
    MAX_DOCUMENT_BYTES,
    PushEntity,
    PushOutcome,
    PushRejection,
    PushRequest,
    PushResult,
    as_json,
    check_document,
)


def _raw(o: p.Order) -> dict[str, Any]:
    return o.model_dump(mode="json")


def _envelope(**lists: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "device_id": str(DEVICE),
        "location_id": str(LOC),
        "sent_at": dt.datetime(2026, 12, 1, 20, 0, tzinfo=dt.UTC).isoformat(),
        **lists,
    }


def test_a_good_document_comes_back_typed() -> None:
    good = order([line(1, 2800)])
    assert check_document(p.Order, PushEntity.order, _raw(good)) == good


def test_a_bad_document_becomes_a_rejected_result() -> None:
    bad = _raw(order([line(1, 2800)]))
    bad["lines"][0]["check_id"] = str(UUID(int=999))  # a check that is not in the order
    result = check_document(p.Order, PushEntity.order, bad)
    assert isinstance(result, PushResult)
    assert (result.entity, result.id, result.outcome, result.code) == (
        PushEntity.order,
        UUID(bad["id"]),
        PushOutcome.rejected,
        PushRejection.invalid,
    )
    assert result.message is not None and "check that is not in the order" in result.message


def test_a_document_over_the_size_limit_is_rejected_unread() -> None:
    big = _raw(order([line(1, 2800)]))
    big["padding"] = "x" * MAX_DOCUMENT_BYTES  # also an unknown field: the size is checked first
    result = check_document(p.Order, PushEntity.order, big)
    assert isinstance(result, PushResult)
    assert (result.id, result.outcome, result.code) == (
        UUID(big["id"]),
        PushOutcome.rejected,
        PushRejection.invalid,
    )
    assert result.message == f"(document): larger than {MAX_DOCUMENT_BYTES} bytes"
    assert MAX_DOCUMENT_BYTES == 262_144


def test_an_ordinary_document_is_well_under_the_size_limit() -> None:
    good = order([line(1, 2800)])
    raw = _raw(good)
    assert len(json.dumps(raw)) <= MAX_DOCUMENT_BYTES
    assert check_document(p.Order, PushEntity.order, raw) == good


def test_a_rejection_never_echoes_a_free_text_value() -> None:
    bad = _raw(order([line(1, 2800)]))
    bad["folio"] = "Juan Pérez, mesa del fondo"  # over the 20-character limit
    bad["note"] = "Juan Pérez " * 100  # over the note limit
    result = check_document(p.Order, PushEntity.order, bad)
    assert isinstance(result, PushResult) and result.message is not None
    assert "folio" in result.message and "note" in result.message
    assert "Juan" not in result.message and "mesa" not in result.message


def test_two_checks_with_the_same_seq_are_rejected_not_a_422() -> None:
    bad = _raw(order([line(1, 2800)]))
    second = dict(bad["checks"][0], id=str(UUID(int=998)))  # same seq as the first
    bad["checks"].append(second)
    request = PushRequest.model_validate(_envelope(orders=[bad]))  # the envelope keeps it
    result = check_document(p.Order, PushEntity.order, request.orders[0])
    assert isinstance(result, PushResult)
    assert (result.outcome, result.code) == (PushOutcome.rejected, PushRejection.invalid)
    assert result.message is not None and "duplicate check seq" in result.message


def test_the_envelope_keeps_every_document_with_a_readable_id() -> None:
    good, bad = _raw(order([line(1, 2800)])), {"id": str(UUID(int=7)), "folio": ""}
    request = PushRequest.model_validate(_envelope(orders=[good, bad]))
    assert request.orders == [good, bad]
    # Python code builds a push from typed documents with `as_json`
    typed = order([line(1, 2800)])
    assert PushRequest.model_validate(_envelope(orders=as_json([typed]))).orders == [_raw(typed)]


@pytest.mark.parametrize("doc", [{"folio": "A-1"}, {"id": "not-a-uuid"}, {"id": 7}, ["x"]])
def test_a_document_without_a_readable_id_fails_the_whole_push(doc: Any) -> None:
    for entity in ("orders", "shifts", "cash_movements", "pin_sessions"):
        with pytest.raises(ValidationError):
            PushRequest.model_validate(_envelope(**{entity: [doc]}))


def test_the_envelope_is_still_strict() -> None:
    with pytest.raises(ValidationError):
        PushRequest.model_validate(_envelope(orders=[]) | {"surprise": 1})
    with pytest.raises(ValidationError):
        PushRequest.model_validate(_envelope(orders=[{"id": str(UUID(int=n))} for n in range(201)]))


def test_the_schema_still_shows_whole_documents() -> None:
    schema = PushRequest.model_json_schema()
    assert schema["properties"]["orders"]["items"] == {"$ref": "#/$defs/Order"}
    assert schema["properties"]["shifts"]["items"] == {"$ref": "#/$defs/Shift"}
    assert schema["properties"]["cash_movements"]["items"] == {"$ref": "#/$defs/CashMovement"}
    assert schema["properties"]["pin_sessions"]["items"] == {"$ref": "#/$defs/PinSession"}
