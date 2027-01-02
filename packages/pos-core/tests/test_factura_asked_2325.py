"""TM-2325 (proposed, recommended default "factura-unica", waiter loop r168): a factura asked on
one tablet reads "Factura pedida" on every tablet, and Caja lists each check once.

1. The tablet adds a bare `factura_requested` event to the order (`data` `{check_id}`, no RFC,
   no email: contract 5.16 item 5). It is added by id like any event, so two tablets that both
   ask end the same in any order of arrival, and the check was asked from the earliest one
   (set once).
2. The requests themselves (the personal data) stay on their own route. Caja folds the pending
   requests of one check into one row: the earliest's data wins, the others ride along
   (`repeat_ids`), and a later one with other data says "Datos distintos, revisa"
   (`data_differs`). Fake RFCs only.
"""

import datetime as dt
import itertools
from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    LOC,
    STAFF,
    WAITER,
    at,
    check,
    event,
    line,
    order,
    payment,
    uid,
)
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.factura import FacturaAsk, factura_asked_at, fold_requests

KNOWS = replace(CTX, staff=STAFF)
TABLET_B = UUID(int=21)
CHECK_1 = uid(1, 1)


def _asked(n: int, *, t: float, device: int, by: UUID, check_id: object) -> p.OrderEvent:
    base = event(n, "factura_requested", t=t, device=device, by=by)
    return base.model_copy(update={"data": {"check_id": check_id}})


def _stored() -> p.Order:
    mine = order([line(1, by=WAITER)], checks=[check(1)], events=[event(1, "opened", by=WAITER)])
    merged = merge_push(push(mine), StoredDocuments(), KNOWS)
    [stored] = merged.orders
    return stored


def _pushed(stored: p.Order, ask: p.OrderEvent, device: UUID) -> tuple[p.Order, UUID]:
    """The tablet's copy with its ask added, saved as a device saves (its clock moves)."""
    return stored.model_copy(update={"events": [*stored.events, ask], "updated_at": ask.at}), device


def test_two_tablets_asking_for_the_same_check_end_the_same_in_both_orders() -> None:
    stored = _stored()
    ana = _asked(11, t=60, device=0, by=WAITER, check_id=str(CHECK_1))
    beto = _asked(11, t=75, device=1, by=CASHIER, check_id=str(CHECK_1))
    pushes = [_pushed(stored, ana, CTX.device_id), _pushed(stored, beto, TABLET_B)]
    ends = []
    for arrival in itertools.permutations(pushes):
        held = stored
        for doc, device in arrival:
            ctx = replace(KNOWS, device_id=device)
            merged = merge_push(push(doc, device_id=device), StoredDocuments({held.id: held}), ctx)
            # the second to arrive is `merged`: the server held the other tablet's ask
            assert merged.results[0].outcome in {PushOutcome.applied, PushOutcome.merged}
            assert merged.results[0].flags == []  # no permission, no conflict: stored clean
            [held] = merged.orders
        ends.append(held)
    assert ends[0] == ends[1]
    asks = [e for e in ends[0].events if e.kind is p.OrderEventKind.factura_requested]
    assert sorted(e.id for e in asks) == sorted([ana.id, beto.id])  # both kept, none rewritten
    assert factura_asked_at(ends[0]) == {CHECK_1: at(60)}  # the earliest stands


def test_asked_on_a_closed_bill_is_stored_clean_and_the_bill_stays_closed() -> None:
    dish = line(1, by=WAITER)
    unpaid = order([dish], checks=[check(1)])
    closed = order(
        [dish],
        checks=[check(1)],
        status=p.OrderStatus.closed,
        closed_at=at(50),
        payments=[payment(1, unpaid.totals.total, t=50)],
        events=[event(1, "opened", by=WAITER), event(2, "closed", t=50, by=CASHIER)],
        t=50,
    )
    first = merge_push(push(closed), StoredDocuments(), KNOWS)
    assert first.results[0].flags == []
    [held] = first.orders
    ask = _asked(11, t=90, device=1, by=CASHIER, check_id=str(CHECK_1))
    doc, _ = _pushed(held, ask, TABLET_B)
    ctx = replace(KNOWS, device_id=TABLET_B)
    merged = merge_push(push(doc, device_id=TABLET_B), StoredDocuments({held.id: held}), ctx)
    assert merged.results[0].flags == []
    [end] = merged.orders
    assert end.status is p.OrderStatus.closed
    assert factura_asked_at(end) == {CHECK_1: at(90)}


def test_the_whole_order_is_none_and_an_unreadable_check_id_asks_for_nothing() -> None:
    doc = _stored()
    whole = _asked(11, t=10, device=0, by=WAITER, check_id=None)
    bare = event(12, "factura_requested", t=20, by=WAITER)  # no data at all: the whole order
    odd = _asked(13, t=5, device=0, by=WAITER, check_id="not-an-id")
    upper = _asked(14, t=30, device=0, by=WAITER, check_id=str(CHECK_1).upper())
    number = _asked(15, t=40, device=0, by=WAITER, check_id=7)
    doc = doc.model_copy(update={"events": [*doc.events, whole, bare, odd, upper, number]})
    assert factura_asked_at(doc) == {None: at(10)}


T = dt.datetime(2027, 1, 2, 3, 8, tzinfo=dt.UTC)
ORDER, OTHER_ORDER = uid(9, 1), uid(9, 2)
RFC, OTHER_RFC = "TACO900101AB1", "XOXO850505ZZ9"


def _ask(
    n: int,
    minute: int,
    *,
    rfc: str = RFC,
    email: str = "ana@correo.example",
    name: str | None = None,
    check_id: UUID | None = CHECK_1,
    order_id: UUID = ORDER,
    done: bool = False,
) -> FacturaAsk:
    return FacturaAsk(
        id=UUID(int=500 + n),
        location_id=LOC,
        order_id=order_id,
        check_id=check_id,
        requested_at=T + dt.timedelta(minutes=minute),
        rfc=rfc,
        email=email,
        name=name,
        postal_code=None,
        tax_regime=None,
        done=done,
    )


def test_four_asks_for_one_check_are_one_row_whatever_order_they_come_in() -> None:
    asks = [_ask(1, 0), _ask(2, 1), _ask(3, 2), _ask(4, 3)]
    for arrival in itertools.permutations(asks):
        [row] = fold_requests(arrival)
        assert row.lead.id == UUID(int=501)  # the earliest's data wins
        assert [a.id for a in row.repeats] == [UUID(int=n) for n in (502, 503, 504)]
        assert row.data_differs is False


def test_the_same_data_typed_differently_is_the_same_and_a_missing_name_is_no_difference() -> None:
    first = _ask(1, 0, name="Tacos SA")
    again = _ask(2, 1, rfc=" taco900101ab1 ", email="Ana@Correo.example ")
    [row] = fold_requests([again, first])
    assert row.lead.id == first.id and row.data_differs is False


def test_a_later_ask_with_other_data_says_the_data_differs_and_is_never_closed_unseen() -> None:
    first, other, again = _ask(1, 0), _ask(2, 5, rfc=OTHER_RFC), _ask(5, 7)
    for arrival in itertools.permutations([other, first, again]):
        [row] = fold_requests(arrival)
        assert row.lead.id == first.id
        assert [a.id for a in row.repeats] == [again.id]  # the same data only
        assert row.data_differs is True
    # Hecha on the row closes it and its repeat; the other data is the check's row then.
    done_first = replace(first, done=True)
    done_again = replace(again, done=True)
    [row] = fold_requests([done_first, other, done_again])
    assert row.lead.id == other.id and row.repeats == () and row.data_differs is True
    other_name = _ask(3, 6, name="Otra SA")
    named = _ask(4, 0, name="Tacos SA")
    [row] = fold_requests([other_name, named])
    assert row.data_differs is True  # both gave a name, and not the same one


def test_more_data_than_the_row_is_never_closed_or_hidden_under_it() -> None:
    bare = _ask(1, 0)  # RFC and email only
    b = replace(_ask(2, 1), postal_code="44100", tax_regime="612")
    c = replace(_ask(3, 2), postal_code="44600", tax_regime="626")
    for arrival in itertools.permutations([bare, b, c]):
        [row] = fold_requests(arrival)
        assert row.lead.id == bare.id and row.repeats == () and row.data_differs is True
    # Hecha on the bare row leaves B (its postal code and regime) as the check's row, and C,
    # which disagrees with B, still says the data differs
    [row] = fold_requests([replace(bare, done=True), b, c])
    assert (row.lead.id, row.repeats, row.data_differs) == (b.id, (), True)
    # a factura made without a postal code does not hide a later request that gives one
    [row] = fold_requests([replace(bare, done=True), b])
    assert (row.lead.id, row.data_differs) == (b.id, False)
    # while one with less than the row is its repeat
    less = _ask(4, 3)
    [row] = fold_requests([b, less])
    assert (row.lead.id, [a.id for a in row.repeats], row.data_differs) == (b.id, [less.id], False)


def test_two_mailboxes_that_casefold_alike_are_not_the_same() -> None:
    first = _ask(1, 0, email="straße@correo.example")
    other = _ask(2, 1, email="strasse@correo.example")
    [row] = fold_requests([first, other])
    assert (row.repeats, row.data_differs) == ((), True)


def test_a_check_is_placed_by_its_earliest_pending_request() -> None:
    made = replace(_ask(1, 0), done=True)
    hidden = _ask(2, 1)  # repeats the factura made: not listed
    other = _ask(3, 5, rfc=OTHER_RFC)
    [row] = fold_requests([other, made, hidden])
    assert row.lead.id == other.id
    assert row.first == (hidden.requested_at, str(hidden.id))


def test_two_checks_and_two_orders_are_rows_of_their_own_oldest_first() -> None:
    rows = fold_requests(
        [
            _ask(1, 4, check_id=uid(1, 2)),
            _ask(2, 2, order_id=OTHER_ORDER),
            _ask(3, 3, check_id=None),
            _ask(4, 1),
        ]
    )
    assert [r.lead.id for r in rows] == [UUID(int=n) for n in (504, 502, 503, 501)]
    assert all(r.repeats == () for r in rows)


def test_a_repeat_of_a_factura_already_made_is_not_pending_one_with_other_data_is() -> None:
    made = _ask(1, 0, done=True)
    late_same = _ask(2, 9)  # a tablet that was offline asked too, with the same data
    assert fold_requests([made, late_same]) == []
    late_other = _ask(3, 10, rfc=OTHER_RFC)
    [row] = fold_requests([late_same, made, late_other])
    assert row.lead.id == late_other.id
    assert row.repeats == ()
    assert row.data_differs is True  # a factura of this check was made with other data


def test_a_row_done_and_nothing_else_lists_nothing() -> None:
    assert fold_requests([_ask(1, 0, done=True), _ask(2, 1, done=True)]) == []
