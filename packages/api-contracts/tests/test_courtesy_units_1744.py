"""#1744 (proposed, recommended default "cortesia-por-plato", waiter loop r35): a courtesy on
some of a line's units.

Two Gringas on one sent line, one comes back cold: the courtesy makes 1 of the 2 free
(`Discount.qty`), recorded as a courtesy, never as an amount discount. Without `qty` a courtesy
is the whole line, as before. The manager's proof signs how many.
"""

from decimal import Decimal as D

import pytest
from build_vectors import STAFF, T0, disc, line, order
from pydantic import ValidationError

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.money import compute_order, discount_amount

DEVICE = STAFF
LINE = line(1, 8500, "2").id


def _courtesy(qty: int | None) -> p.Discount:
    return disc("courtesy").model_copy(update={"qty": qty})


def test_one_of_two_comps_one_unit_as_a_courtesy() -> None:
    """2 x Gringa $85.00 and a beer $45.00: the bill goes from $215.00 to $130.00, not $45.00."""
    doc = compute_order(order([line(1, 8500, "2", discount=_courtesy(1)), line(2, 4500)]))
    gringas = doc.lines[0]
    assert gringas.discount is not None and gringas.discount.kind is p.DiscountKind.courtesy
    assert (gringas.amounts.gross, gringas.amounts.discount, gringas.amounts.net) == (
        17000,
        8500,
        8500,
    )
    assert doc.totals.total == 13000
    assert doc.totals.discount == 8500


def test_a_courtesy_without_qty_still_comps_the_whole_line() -> None:
    doc = compute_order(order([line(1, 8500, "2", discount=_courtesy(None)), line(2, 4500)]))
    assert doc.totals.total == 4500


def test_modifiers_and_iva_of_the_comped_units_follow_the_courtesy() -> None:
    """3 x $40.00 with a $5.00 extra each: 2 of 3 comped takes 2 x $45.00, IVA inside the rest."""
    doc = compute_order(order([line(1, 4000, "3", mods=(500,), discount=_courtesy(2))]))
    one = doc.lines[0].amounts
    assert (one.gross, one.discount, one.net) == (13500, 9000, 4500)
    assert one.tax == 4500 - 3879  # 45.00 / 1.16 = 38.79


def test_the_order_discount_comes_off_what_the_courtesy_left() -> None:
    doc = compute_order(
        order(
            [line(1, 8500, "2", discount=_courtesy(1)), line(2, 4500)],
            discount=disc("percent", percent="10"),
        )
    )
    # 85.00 + 45.00 left, 10 % of 130.00 = 13.00, shared 8.50 : 4.50
    assert [x.amounts.discount for x in doc.lines] == [8500 + 850, 450]
    assert doc.totals.total == 11700


@pytest.mark.parametrize(
    ("units", "qty", "expected"),
    [
        (1, "2", 8500),  # one of two
        (2, "2", 17000),  # as many as the line: all of it
        (5, "2", 17000),  # more than the line (a stored doc): never more than all of it
        (1, "1", 17000),  # a line of one: the whole line, as before
        (1, "1.5", 17000),  # a weighed dish has no units: the whole line
    ],
)
def test_how_much_the_units_take(units: int, qty: str, expected: int) -> None:
    assert discount_amount(17000, _courtesy(units), qty=D(qty)) == expected


def test_the_leftover_centavo_goes_to_the_first_units() -> None:
    """A base that does not divide by the units (a line's own gross always does): the units share
    it as a split shares centavos (`split_evenly`), the first ones take the extra."""
    assert discount_amount(1001, _courtesy(1), qty=D("3")) == 334
    assert discount_amount(1001, _courtesy(2), qty=D("3")) == 668


def test_a_huge_line_needs_no_list_per_unit() -> None:
    big = D("999999999999")
    assert discount_amount(999999999999, _courtesy(1), qty=big) == 1


def test_qty_is_only_for_a_courtesy() -> None:
    with pytest.raises(ValidationError):
        p.Discount.model_validate({**disc("percent", percent="10").model_dump(), "qty": 1})
    with pytest.raises(ValidationError):
        p.Discount.model_validate({**disc("amount", amount=500).model_dump(), "qty": 1})
    with pytest.raises(ValidationError):
        p.Discount.model_validate({**disc("courtesy").model_dump(), "qty": 0})
    assert p.Discount.model_validate({**disc("courtesy").model_dump(), "qty": 1}).qty == 1


def test_the_proof_signs_how_many() -> None:
    def message(qty: int | None) -> bytes:
        return pin.discount_authorization_message(
            STAFF, DEVICE, "line_discount", LINE, T0, "courtesy", qty=qty, reason_code="promo"
        )

    assert pin.discount_value("courtesy", None, None) == "-"
    assert pin.discount_value("courtesy", None, None, qty=1) == "1"
    assert message(1).decode("ascii").endswith("courtesy\n1\npromo\n-")
    assert message(None) != message(1) != message(2)
    with pytest.raises(ValueError):
        pin.discount_value("percent", D("10"), None, qty=1)
