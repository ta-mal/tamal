"""#1922 "liberar-mesa" (proposed): a table released with nothing on it is no ticket in the sales
facts either, as in the corte (contract 03 section 5.5 rule 1): its facts are none, so the day's
cancellations (`v_daily_sales`, `app.cancellation_detail`) do not count a dish put on the wrong
table and taken back. A release over a dish another tablet added is a ticket, as before."""

from pos_documents import WAITER, at, edit, event, line, order, void, with_line

from mermia_api.pos.sales_facts import project
from tamal_contracts import pos as p


def _released(document: p.Order, t: float = 30) -> p.Order:
    released = event(50, "cancelled", t=t, device=1, cycle=0)
    released = released.model_copy(
        update={"data": {**released.data, "released": True}, "reason_code": "opened_by_mistake"}
    )
    return edit(
        document,
        t,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(t),
        events=[*document.events, released],
    )


def _taken_off(document: p.Order, t: float = 20) -> p.Order:
    taken = void(t, by=WAITER).model_copy(update={"reason_code": "not_sent"})
    return edit(document, t, lines=with_line(document, document.lines[0].id, void=taken))


def test_a_table_released_with_nothing_on_it_has_no_facts() -> None:
    assert project(_released(_taken_off(order([line(1, 4000)])))) is None


def test_a_release_over_a_dish_another_tablet_added_is_a_cancelled_ticket() -> None:
    base = _taken_off(order([line(1, 4000)]))
    added = edit(base, 25, lines=[*base.lines, line(2, 3500)])
    facts = project(_released(added))
    assert facts is not None and facts.status == "cancelled"


def test_a_persons_own_cancel_of_an_empty_bill_is_still_a_ticket() -> None:
    base = _taken_off(order([line(1, 4000)]))
    cancelled = edit(
        base,
        30,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(30),
        events=[*base.events, event(50, "cancelled", t=30, device=1, cycle=0)],
    )
    facts = project(cancelled)
    assert facts is not None and facts.status == "cancelled"
