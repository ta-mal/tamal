"""TM-535: a push gives each order it writes one number of the location's sync sequence.

The order's own row takes the number when it is written (`touch_sync`). Its checks, lines,
payments and events are written right after it, in the same transaction, and each of those
statements used to renumber the order again (`touch_sync_order`): about four numbers, four
updates of the location's one `sync_counter` row and four new versions of the order's row for
every order of a push. Those extra numbers told no device anything: the order commits whole,
with its parts, at its first number, which no pull can have read yet. A part written in a later
transaction still renumbers the order, so a device that pulled it before sees the change.
"""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import found, on, paid_order
from test_push_refusals_db import refusing

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushResponse

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)


def pushed(rig: Rig, tablet: UUID, orders: list[p.Order]) -> tuple[int, PushResponse]:
    """The numbers one push of `orders` took (the PIN sessions behind them pushed first)."""
    rig.push(tablet, sessions=rig._sessions_behind(tablet, orders), sent=max(
        o.updated_at for o in orders))  # fmt: skip
    rig.prove = False
    try:
        before = rig.head()
        answer = rig.push(tablet, orders=orders)
        return rig.head() - before, answer
    finally:
        rig.prove = True


def seq_of(rig: Rig, order_id: UUID) -> int:
    return rig.count("select change_seq from public.pos_order where id = %s", order_id)


def test_a_push_takes_one_sync_number_per_order_it_writes(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    orders = [paid_order(rig, tablet, cashier, on(DAY, 13), 2800, 4500) for _ in range(10)]
    head = rig.head()

    taken, answer = pushed(rig, tablet, orders)

    assert {r.outcome for r in answer.results} == {PushOutcome.applied}
    assert taken == len(orders), f"10 orders took {taken} sync numbers"
    seqs = [seq_of(rig, o.id) for o in orders]
    assert seqs == sorted(seqs) and seqs[-1] == rig.head() and seqs[0] > head, seqs
    assert all(found(rig, o.id)["status"] == "paid" for o in orders), "facts written"


def test_an_order_pushed_again_with_a_new_line_takes_no_number_for_its_parts(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    first = paid_order(rig, tablet, cashier, on(DAY, 13), 2800)
    pushed(rig, tablet, [first])
    was = seq_of(rig, first.id)
    more = rig.line(tablet, first.checks[0].id, cashier, price=1500).model_copy(
        update={"created_at": on(DAY, 14)}
    )
    again = paid_order(rig, tablet, cashier, on(DAY, 13), 2800).model_copy(
        update={
            "id": first.id,
            "folio": first.folio,
            "checks": first.checks,
            "lines": [*first.lines, more],
            "payments": first.payments,
            "updated_at": on(DAY, 15),
        }
    )

    taken, answer = pushed(rig, tablet, [again])

    assert answer.results[0].outcome is not PushOutcome.rejected, answer.results[0]
    stored = rig.stored(first.id)
    assert stored is not None and {x.id for x in stored.lines} == {
        *(x.id for x in first.lines),
        more.id,
    }
    # the upsert of the order's row takes two (its insert's trigger, then its update's), its
    # checks, lines, payments and events none
    assert taken == 2, f"the order took {taken} sync numbers"
    assert seq_of(rig, first.id) == rig.head() > was


def test_an_order_refused_mid_push_gives_its_number_back_and_the_rest_keep_one_each(
    rig: Rig, db_url: str
) -> None:
    """The refused order took a number in its own subtransaction before the database refused
    it; the rollback gives that number back, and with it the counter's note of which numbers
    the push took, so the orders after it still keep one number each and stay renumbered by a
    later transaction."""
    tablet = rig.device()
    cashier = rig.person("cashier")
    good = paid_order(rig, tablet, cashier, on(DAY, 13), 2800)
    bad = paid_order(rig, tablet, cashier, on(DAY, 13), 2800).model_copy(
        update={"note": "rechazar"}
    )
    later = paid_order(rig, tablet, cashier, on(DAY, 13), 4500)
    head = rig.head()
    rule = (
        "alter table public.pos_order add constraint push_test_refuses"
        " check (note is distinct from 'rechazar') not valid"
    )
    with refusing(db_url, rule):
        taken, answer = pushed(rig, tablet, [good, bad, later])

    assert [r.outcome for r in answer.results] == [
        PushOutcome.applied, PushOutcome.rejected, PushOutcome.applied
    ]  # fmt: skip
    assert taken == 2, f"two stored orders took {taken} sync numbers"
    assert [seq_of(rig, good.id), seq_of(rig, later.id)] == [head + 1, head + 2]
    assert rig.stored(bad.id) is None

    rig.conn.execute("set local role postgres")
    rig.conn.execute(
        """insert into public.pos_order_event
             (id, tenant_id, location_id, order_id, kind, at, by, device_id)
           values (%s, %s, %s, %s, 'receipt_printed', %s, %s, %s)""",
        (uuid4(), rig.tenant, rig.here, good.id, on(DAY, 16), cashier, tablet),
    )
    rig.conn.commit()
    assert seq_of(rig, good.id) == rig.head() == head + 3


def test_a_part_written_in_a_later_transaction_still_renumbers_the_order(rig: Rig) -> None:
    """Only the parts written after the order's number in the same transaction keep it."""
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY, 13), 2800)
    pushed(rig, tablet, [order])
    was = seq_of(rig, order.id)

    rig.conn.execute("set local role postgres")
    rig.conn.execute(
        """insert into public.pos_order_event
             (id, tenant_id, location_id, order_id, kind, at, by, device_id)
           values (%s, %s, %s, %s, 'receipt_printed', %s, %s, %s)""",
        (uuid4(), rig.tenant, rig.here, order.id, on(DAY, 16), cashier, tablet),
    )
    rig.conn.commit()

    assert seq_of(rig, order.id) == rig.head() > was
