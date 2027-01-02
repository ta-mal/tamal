"""TM-2325 (proposed, "factura-unica"): the contract's side of one factura per check.

- `factura_requested` is an order event kind, and its `data` carries no personal data field.
- `FacturaRequest.repeat_ids` and `data_differs` default to empty and false, so an answer of a
  server from before reads the same as a check asked once.
"""

import json
from pathlib import Path
from typing import Any

from tamal_contracts.factura import FacturaRequest
from tamal_contracts.pos import OrderEventKind

OPENAPI = Path(__file__).parents[1] / "openapi" / "tamal.v1.json"


def _row(**more: Any) -> dict[str, Any]:
    return {
        "id": "00000000-0000-0000-0000-000000000001",
        "location_id": "00000000-0000-0000-0000-000000000002",
        "order_id": "00000000-0000-0000-0000-000000000003",
        "check_id": None,
        "folio": "A-0001",
        "table_label": "1",
        "total": 8500,
        "rfc": "TACO900101AB1",
        "email": "ana@correo.example",
        "name": None,
        "postal_code": None,
        "tax_regime": None,
        "requested_at": "2027-01-02T03:08:00Z",
        "requested_by": None,
        "requested_by_name": "Ana",
        "flags": [],
        "status": "pending",
        "done_at": None,
        "done_by_name": None,
    } | more


def test_factura_requested_is_an_order_event_kind() -> None:
    assert OrderEventKind("factura_requested") is OrderEventKind.factura_requested


def test_an_answer_without_the_new_fields_reads_as_asked_once() -> None:
    row = FacturaRequest.model_validate(_row())
    assert (row.repeat_ids, row.data_differs) == ([], False)
    folded = FacturaRequest.model_validate(
        _row(repeat_ids=["00000000-0000-0000-0000-000000000009"], data_differs=True)
    )
    assert len(folded.repeat_ids) == 1 and folded.data_differs is True


def test_the_openapi_file_has_them() -> None:
    doc = json.loads(OPENAPI.read_text())
    schemas = doc["components"]["schemas"]
    assert "factura_requested" in schemas["OrderEventKind"]["enum"]
    assert {"repeat_ids", "data_differs"} <= set(schemas["FacturaRequest"]["properties"])
