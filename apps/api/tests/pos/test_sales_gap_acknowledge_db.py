"""TM-338: a `merged_away` row leaves the reconcile once a manager has accounted for it.

A `merged_away` gap is informational: the order's ticket is whole (its voids, no sale), and the
row only says where the voids are. Nothing could clear it, so it stayed in the reconcile for good.
Now an owner, admin or manager of the order's location acknowledges it for the `change_seq` the
reconcile showed them (`sales_approvals.acknowledge`, audit-logged), as with a cleared hold:
the reconcile stops listing it, a re-project writes nothing and does not bring it back, and the
next change of the order lists it again. Only `merged_away` rows can be acknowledged; a held or
not-whole order is cleared or fixed, never acknowledged.
"""

import datetime as dt
from uuid import uuid4

import pytest
from merge_rig import listed, merged, reopened, reversed_, void
from push_rig import Rig
from sales_rig import (
    IVAN,
    LUPITA,
    admin,
    audited,
    edited,
    found,
    gap,
    held_seq,
    on,
    paid_order,
    ticket,
)

from mermia_api.pos import sales_approvals, sales_reproject
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 6, 23)


def _merged_away(rig: Rig, day: dt.date) -> p.Order:
    """A paid order emptied (lines voided, card reversed), then merged into another in a later
    push: its ticket keeps the voids and the reconcile lists it `merged_away`."""
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    a = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    b = paid_order(rig, tablet, cashier, on(day, 15), 3100)
    rig.push(tablet, orders=[a, b])
    late = on(day, 18)
    emptied = reopened(
        a,
        manager,
        tablet,
        late,
        lines=[void(x, manager, late, "cliente_cambio") for x in a.lines],
        payments=[reversed_(a.payments[0], manager, late)],
    )
    rig.push(tablet, orders=[emptied])
    out = merged(emptied, b.id, manager, tablet, on(day, 19))
    rig.push(tablet, orders=[out])
    assert gap(rig, a.id) == "merged_away"
    return out


def test_an_acknowledged_merged_away_row_leaves_the_reconcile(rig: Rig) -> None:
    a = _merged_away(rig, DAY)
    seq = held_seq(rig, a.id)
    [(_, detail)] = listed(rig, a.id)
    kept = found(rig, a.id)
    ack = sales_approvals.acknowledge

    # only an owner, admin or manager of the order's location, for the version they saw
    assert ack(rig.conn, rig.tenant, a.id, change_seq=seq, user_id=IVAN).code == "forbidden"
    assert ack(rig.conn, rig.tenant, a.id, change_seq=seq, user_id=uuid4()).code == "not_found"
    assert ack(rig.conn, rig.tenant, a.id, change_seq=seq - 1, user_id=LUPITA).code == "changed"
    assert gap(rig, a.id) == "merged_away"
    refused = audited(rig, "pos_sales.gap_acknowledge_refused", a.id)
    assert refused == [(IVAN, "user", None, {"reason": "location"})]  # Iván's try is on record

    done = ack(rig.conn, rig.tenant, a.id, change_seq=seq, user_id=LUPITA)
    assert (done.code, done.reprojection) == ("acknowledged", None)
    assert (gap(rig, a.id), listed(rig, a.id)) == (None, [])
    assert found(rig, a.id) == kept  # the ticket and its voids are untouched
    [(actor, kind, before, after)] = audited(rig, "pos_sales.gap_acknowledged", a.id)
    assert (actor, kind) == (LUPITA, "user")
    assert before == {"reason": "merged_away", "detail": detail}
    assert after == {"change_seq": seq}

    # a re-project writes nothing and does not bring it back
    assert sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id).held == {
        a.id: "merged_away"
    }
    assert (found(rig, a.id), listed(rig, a.id)) == (kept, [])


def test_a_change_of_its_money_lists_an_acknowledged_order_again(rig: Rig) -> None:
    """#460 (as #317, ERMO 2026-12-10, "Only if money changes"; proposed for this row): a change
    that leaves the money as the person saw it (a receipt printed, a table move) keeps it seen,
    with an audit row; a change of its money lists it again."""
    day = DAY + dt.timedelta(days=1)
    a = _merged_away(rig, day)
    seq = held_seq(rig, a.id)
    done = sales_approvals.acknowledge(rig.conn, rig.tenant, a.id, change_seq=seq, user_id=LUPITA)
    assert done.code == "acknowledged"

    printed = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.receipt_printed, at=on(day, 20), by=a.opened_by,
        device_id=a.device_id,
    )  # fmt: skip
    rig.push(rig.device(), orders=[edited(a, events=[*a.events, printed])])
    at = on(day, 21)
    moved = edited(a, table_label="Mesa 9", changed_at=p.OrderChangedAt(table=at), updated_at=at)
    rig.push(rig.device(), orders=[moved])
    stored = rig.stored(a.id)
    assert stored is not None and stored.table_label == "Mesa 9"
    assert (gap(rig, a.id), listed(rig, a.id)) == (None, [])  # still seen
    carried = audited(rig, "pos_sales.gap_ack_carried", a.id)
    assert [(who, kind) for who, kind, _, _ in carried] == [(None, "system"), (None, "system")]
    assert carried[-1][3]["acknowledged_by"] == str(LUPITA)
    assert carried[-1][3]["change_seq"] > seq

    admin(
        rig,
        "update public.pos_order set tip = tip + 500 where tenant_id = %s and id = %s",
        rig.tenant,
        a.id,
    )
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)
    assert gap(rig, a.id) == "merged_away"  # its money moved: listed again
    assert held_seq(rig, a.id) > seq


def test_only_a_merged_away_row_can_be_acknowledged(rig: Rig) -> None:
    """A held order is cleared (with its money in sight), never acknowledged away."""
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY + dt.timedelta(days=2)), 2800)
    rig.prove = False  # no PIN session: held `identity_unverified`
    rig.push(tablet, orders=[order])
    rig.prove = True
    seq = held_seq(rig, order.id)

    done = sales_approvals.acknowledge(
        rig.conn, rig.tenant, order.id, change_seq=seq, user_id=LUPITA
    )
    assert (done.code, done.reprojection) == ("not_informational", None)
    assert gap(rig, order.id) == "held: identity_unverified"
    assert ticket(rig, order.id) is None
    assert audited(rig, "pos_sales.gap_acknowledged", order.id) == []
