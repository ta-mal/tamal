"""TM-1760 (proposed, recommended default "corrige-su-cajon", skeptic review round 1), against the
database: a cash out's expense follows the drawer. A correction counts in a drawer only when its
chain of corrections reaches a movement of that drawer, so only the corrections in the cash out's
own shift, through corrections of that shift, change its expense (`app.sync_cash_out_expense`,
migration `20261227200000_pos_expense_own_drawer.sql`). A correction filed in another drawer
changes neither the drawer nor the expense, whichever arrives first."""

from uuid import uuid4

import pytest
from expenses_rig import World, world_fixture  # noqa: F401  (the fixture `w`)

pytestmark = pytest.mark.db


def test_a_correction_in_another_drawer_leaves_the_expense(w: World) -> None:
    out = w.cash("cash_out", 1000)
    w.cash("correction", 300, corrects=out, shift=uuid4())
    assert w.expense_of(out)[3] == 1000  # type: ignore[index]
    w.cash("correction", 300, corrects=out)  # the same in its own drawer counts
    assert w.expense_of(out)[3] == 700  # type: ignore[index]


def test_a_correction_of_another_location_naming_the_drawer_leaves_the_expense(w: World) -> None:
    # security review round 2: a shift is one location's, so a correction of another location
    # that names the cash out's shift (one the server does not hold yet) is not that drawer's
    out = w.cash("cash_out", 1000)
    w.cash("correction", 300, corrects=out, loc=w.loc2)
    assert w.expense_of(out)[3] == 1000  # type: ignore[index]


def test_a_chain_through_another_drawer_leaves_the_expense(w: World) -> None:
    out = w.cash("cash_out", 1000)
    away = w.cash("correction", 200, corrects=out, shift=uuid4())
    w.cash("correction", 500, corrects=away)  # in the cash out's drawer, through the other one
    assert w.expense_of(out)[3] == 1000  # type: ignore[index]


def test_a_correction_in_another_drawer_that_came_first_is_left_out_too(w: World) -> None:
    out = uuid4()
    w.cash("correction", 900, corrects=out, shift=uuid4())  # the push delivered it first
    w.admin.execute(
        """insert into public.pos_cash_movement (id, tenant_id, location_id, shift_id, kind,
             amount, reason_code, created_at_device, created_by, device_id, change_seq)
           values (%s, %s, %s, %s, 'cash_out', 1000, 'otro', now(), %s, %s, 0)""",
        (out, w.mine.tenant, w.loc, w.shift, uuid4(), uuid4()),
    )  # fmt: skip
    assert w.expense_of(out)[3] == 1000  # type: ignore[index]
