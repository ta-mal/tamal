"""#1930 (proposed, "platillo-libre"): the corte lists the dishes not on the menu its sales sold,
under "Fuera de menú": one row per name and unit price, quantity summed, the amount their net,
the biggest first then the name; lines only (no voided, none replaced); at most 50 rows, the
rest counted in `off_menu_items_omitted`."""

from decimal import Decimal
from functools import partial

from pos_documents import ITEMS, line, order, payment, shift, uid, void
from test_corte_detail_1686 import _closed, _closed_shift
from test_shift_report import NAMES, S

from tamal_contracts import pos as p
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX
from tamal_pos_core.corte_detail import off_menu_items
from tamal_pos_core.shift_report import shift_report

FREE = ITEMS[5]
_report = partial(
    shift_report, location_name="Centro", shifts=[shift(2)], names=NAMES, off_menu=[FREE]
)


def _dish(n: int, name: str, price: int, qty: str = "1") -> p.OrderLine:
    return line(n, price, qty, item=5).model_copy(update={"name": name})


def _sale(n: int, lines: list[p.OrderLine], *, paid: int | None = None) -> p.Order:
    total = sum(x.amounts.net for x in order(lines).lines if x.void is None)
    doc = order(
        lines,
        payments=[payment(n, paid if paid is not None else total, t=40, shift_id=S)],
        id=uid(9, n),
        folio=f"D-{n:04d}",
    )
    return _closed(doc, 41)


def test_the_corte_lists_each_off_menu_dish_by_name_and_price_biggest_first() -> None:
    flor = "Quesadillas de flor"
    first = _sale(1, [_dish(1, flor, 9500, "2"), line(2, 3000, item=1)])
    second = _sale(2, [_dish(1, flor, 9500), _dish(2, flor, 12000), _dish(3, "Caldo", 8000)])
    taken_off = _dish(4, "Mole", 50000).model_copy(update={"void": void(20)})
    third = _sale(3, [taken_off, _dish(5, "Atole", 2500)], paid=2500)
    report = _report(_closed_shift(), [first, second, third], [])
    assert report.off_menu_items == [
        p.OffMenuItem(name=flor, price=9500, qty=Decimal("3"), amount=28500),
        p.OffMenuItem(name=flor, price=12000, qty=Decimal("1"), amount=12000),
        p.OffMenuItem(name="Caldo", price=8000, qty=Decimal("1"), amount=8000),
        p.OffMenuItem(name="Atole", price=2500, qty=Decimal("1"), amount=2500),
    ]
    assert report.off_menu_items_omitted == 0


def test_an_open_order_or_a_corte_with_no_such_dish_lists_nothing() -> None:
    still_open = order([_dish(1, "Flautas", 7000)], id=uid(9, 4), folio="D-0004")
    assert _report(_closed_shift(), [still_open], []).off_menu_items == []
    plain = _sale(5, [line(1, 3000, item=1)])
    assert _report(_closed_shift(), [plain], []).off_menu_items == []


def test_without_the_catalogs_ids_nothing_is_listed() -> None:
    sale = _sale(1, [_dish(1, "Flautas", 7000)])
    bare = shift_report(
        _closed_shift(), [sale], [], location_name="Centro", shifts=[shift(2)], names=NAMES
    )
    assert bare.off_menu_items == []


def test_the_list_is_capped_with_the_rest_counted() -> None:
    n = SHIFT_REPORT_LIST_MAX + 3
    sale = _sale(1, [_dish(i, f"Plato {i:03d}", 1000 + i) for i in range(1, n + 1)])
    report = _report(_closed_shift(), [sale], [])
    assert len(report.off_menu_items) == SHIFT_REPORT_LIST_MAX
    assert report.off_menu_items_omitted == 3
    # the biggest amounts are the ones kept
    assert report.off_menu_items[0].price == 1000 + n


def test_the_rows_alone_read_the_documents_only() -> None:
    sale = _sale(1, [_dish(1, "Flautas", 7000, "3")])
    assert off_menu_items([sale], [FREE]) == [
        p.OffMenuItem(name="Flautas", price=7000, qty=Decimal("3"), amount=21000)
    ]
