"""TM-2278 (proposed, recommended default "salida-aviso", waiter loop r156): the corte names the
Salidas it marks (`ShiftReport.over_drawer_cash_outs`). A report from before it has none (an empty
list), and the shared corte vectors hold a case that marks one, for the server and the tablet
alike."""

import json
from pathlib import Path
from uuid import uuid4

from tamal_contracts.pos import ShiftReport

VECTORS = Path(__file__).resolve().parents[1] / "vectors" / "shift_report.json"
OPENAPI = Path(__file__).resolve().parents[1] / "openapi" / "tamal.v1.json"


def test_the_field_is_a_list_of_ids_that_defaults_to_none() -> None:
    field = ShiftReport.model_fields["over_drawer_cash_outs"]
    assert field.default == []
    marked = uuid4()
    one = json.loads(VECTORS.read_text())["cases"][0]["expected"]
    one.pop("over_drawer_cash_outs", None)
    # an older server's report reads as marking nothing
    assert ShiftReport.model_validate(one).over_drawer_cash_outs == []
    back = ShiftReport.model_validate(one | {"over_drawer_cash_outs": [str(marked)]})
    assert back.over_drawer_cash_outs == [marked]


def test_the_vectors_mark_the_salida_that_took_the_drawer_below_zero() -> None:
    cases = {c["name"]: c for c in json.loads(VECTORS.read_text())["cases"]}
    open_one = cases["over_drawer_cash_out_open"]
    big = max(open_one["cash_movements"], key=lambda m: m["amount"])
    assert open_one["expected"]["expected_cash"] < 0
    assert open_one["expected"]["over_drawer_cash_outs"] == [big["id"]]
    assert cases["over_drawer_cash_out_corrected"]["expected"]["over_drawer_cash_outs"] == []


def test_the_openapi_file_carries_it() -> None:
    schema = json.loads(OPENAPI.read_text())["components"]["schemas"]["ShiftReport"]
    assert schema["properties"]["over_drawer_cash_outs"]["type"] == "array"
