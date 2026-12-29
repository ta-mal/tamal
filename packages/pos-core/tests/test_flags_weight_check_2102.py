"""TM-2102 (proposed, recommended default, waiter loop r115): a weight typed with a slip (35
instead of 0.35 kg) is stored and flagged `weight_check` for the manager, never refused. A line
of a dish sold by weight is flagged when it weighs over 5 kg (`money.WEIGHT_CHECK_KG`) or charges
over $2,000.00 (`money.WEIGHT_CHECK_CENTAVOS`, options included), both strictly. Decided when the
server first learns of the line, and kept (`STICKY`); a count dish is never judged by it."""

from dataclasses import replace

from pos_documents import CTX, line, order
from test_flags_weight import ARRACHERA, BY_WEIGHT, PER_KG, WEIGHS

from tamal_contracts import money
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import Merged, PushContext, merge_order
from tamal_pos_core.flags import STICKY

CHECK = [SyncFlag.weight_check]


def per_kilo(price: int) -> PushContext:
    """`WEIGHS` with the arrachera at `price` centavos a kilo."""
    menu = replace(BY_WEIGHT, price_on=lambda item, day: price if item == ARRACHERA else PER_KG)
    return replace(WEIGHS, menu_prices=menu)


PRICIER = per_kilo(60000)


def pushed(
    document: p.Order, ctx: PushContext = WEIGHS, stored: p.Order | None = None
) -> Merged[p.Order]:
    """Never refused: a new order is applied, one the server held is merged into it."""
    merged = merge_order(stored, document, ctx)
    ok = PushOutcome.applied if stored is None else PushOutcome.merged
    assert merged.result.outcome is ok
    assert merged.document is not None
    return merged


def kilos(qty: str, price: int = PER_KG, n: int = 1) -> p.OrderLine:
    return line(n, price, qty, item=3)


def test_the_thresholds_are_five_kilos_and_two_thousand_pesos() -> None:
    assert money.WEIGHT_CHECK_KG == 5
    assert money.WEIGHT_CHECK_CENTAVOS == 200_000


def test_35_kilos_at_480_a_kilo_are_stored_and_flagged() -> None:
    merged = pushed(order([kilos("35")]))
    assert money.line_gross(kilos("35")) == 1_680_000  # $16,800.00
    assert merged.result.flags == CHECK
    assert merged.document is not None and merged.document.flags == CHECK
    assert [x.qty for x in merged.document.lines] == [kilos("35").qty]


def test_just_over_five_kilos_is_flagged_five_itself_is_not() -> None:
    """At $300 a kilo, so the money line ($1,500 at 5 kg) never decides it."""
    cheap = per_kilo(30000)
    assert money.line_gross(kilos("5.001", 30000)) == 150_030
    assert pushed(order([kilos("5.001", 30000)]), cheap).result.flags == CHECK
    assert pushed(order([kilos("5", 30000)]), cheap).result.flags == []


def test_four_kilos_at_600_a_kilo_are_flagged_on_the_money() -> None:
    assert money.line_gross(kilos("4", 60000)) == 240_000  # $2,400.00
    assert pushed(order([kilos("4", 60000)]), PRICIER).result.flags == CHECK


def test_exactly_two_thousand_pesos_is_not_flagged() -> None:
    plate = kilos("3.333334", 60000)  # 3.333334 x $600 = $2,000.0004: rounds to $2,000.00
    assert money.line_gross(plate) == 200_000
    assert pushed(order([plate]), PRICIER).result.flags == []
    over = kilos("3.33335", 60000)  # $2,000.01
    assert money.line_gross(over) == 200_001
    assert pushed(order([over]), PRICIER).result.flags == CHECK


def test_a_normal_weight_is_not_flagged() -> None:
    assert pushed(order([kilos("0.35")])).result.flags == []


def test_a_big_count_line_of_a_dish_not_sold_by_weight_is_not_judged_by_it() -> None:
    tacos = line(1, 12000, "30")  # 30 x $120 = $3,600, a count dish
    assert money.line_gross(tacos) == 360_000
    assert SyncFlag.weight_check not in pushed(order([tacos])).result.flags


def test_the_lines_own_mark_counts_when_the_server_has_no_menu() -> None:
    """`OrderLine.sold_by_weight` is enough: the mock and a push with no price check pass no
    menu. Without the mark and without a menu, a line is a count."""
    marked = kilos("35").model_copy(update={"sold_by_weight": True})
    assert pushed(order([marked]), CTX).result.flags == CHECK
    assert pushed(order([kilos("35")]), CTX).result.flags == []


def test_a_line_marked_as_a_count_is_a_count() -> None:
    """`sold_by_weight` false is a count, whatever the menu says now (the contract's field)."""
    count = kilos("35").model_copy(update={"sold_by_weight": False})
    assert SyncFlag.weight_check not in pushed(order([count])).result.flags


def test_the_flag_is_one_that_happened_and_stays() -> None:
    assert SyncFlag.weight_check in STICKY
    first = pushed(order([kilos("35")]))
    again = merge_order(first.document, order([kilos("35")]), WEIGHS)
    assert again.result.outcome in {PushOutcome.applied, PushOutcome.unchanged}
    assert again.result.flags == CHECK
    later = pushed(order([kilos("35"), kilos("0.35", n=2)], t=60), stored=first.document)
    assert later.result.flags == CHECK


def test_a_line_the_server_already_held_is_not_judged_again() -> None:
    """A stored order whose heavy line arrived before the rule (no flag on it): a later push
    adding a normal line raises nothing, since only lines new to the server are looked at."""
    first = pushed(order([kilos("35")]))
    assert first.document is not None
    before = first.document.model_copy(update={"flags": []})
    later = pushed(order([kilos("35"), kilos("0.35", n=2)], t=60), stored=before)
    assert later.result.flags == []


def test_it_holds_nothing() -> None:
    """Not a hold cause, and no cash is held by it."""
    from tamal_contracts.sales_review import HoldCause
    from tamal_pos_core.table_cash import CROSS_HELD_BY, WRITE_OFF_HELD_BY

    assert "weight_check" not in {cause.value for cause in HoldCause}
    assert SyncFlag.weight_check not in WRITE_OFF_HELD_BY | CROSS_HELD_BY
