"""#1261 (contract v0.64.0): a line carries the id of the round it went out in (`round_id`).
Additive, set once with `sent_at`, and absent on a line from before: the app then falls back to
grouping by the time of `sent_at`."""

import datetime as dt
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from tamal_contracts import pos as p

T0 = dt.datetime(2026, 12, 21, 14, 0, tzinfo=dt.UTC)


def _line(**extra: object) -> p.OrderLine:
    return p.OrderLine(
        id=uuid4(),
        menu_item_id=uuid4(),
        name="Taco",
        qty=Decimal("1"),
        price=1000,
        tax_rate=Decimal("0.16"),
        check_id=uuid4(),
        created_at=T0,
        created_by=uuid4(),
        device_id=uuid4(),
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
        **extra,  # type: ignore[arg-type]
    )


def test_a_line_from_before_has_no_round() -> None:
    assert _line().round_id is None
    document = _line().model_dump()
    del document["round_id"]
    assert p.OrderLine.model_validate(document).round_id is None


def test_a_line_keeps_the_round_it_went_out_in() -> None:
    round_id = uuid4()
    again = p.OrderLine.model_validate_json(_line(round_id=round_id).model_dump_json())
    assert again.round_id == round_id
    assert isinstance(again.round_id, UUID)


@pytest.mark.parametrize("bad", ["Ronda de 14:32", 7, [True], ""])
def test_a_round_id_is_an_id(bad: object) -> None:
    with pytest.raises(ValidationError):
        _line(round_id=bad)
