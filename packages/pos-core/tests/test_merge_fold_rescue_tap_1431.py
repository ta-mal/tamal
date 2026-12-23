"""#1431 (proposed, recommended default): the fold rescue of #1393 after another tablet's tap.

Bills A, B, C of one table, as in `test_merge_fold_rescue_1393`. C's tablet folded C into B
(JOIN_C) and went away; after 20 seconds A's tablet's tap folded C into A (TAP), with the copy's
id made from C's dish and A; B went into A (JOIN_B). When C's tablet comes back, A already holds
C's dish, so it does not move its copy on B again (`foldRescue.ts`). The copy stays live on the
cancelled B, which is held `permission_missing` for a manager to clear (a known limit, DECISION):
nothing is refused and C's dish counts once on A.
"""

from pos_documents import priced
from test_merge_fold_rescue_1393 import (
    A1,
    A_HELD,
    B1,
    B1_ON_A,
    B_HELD,
    C1,
    C1_ON_B,
    C_DOC,
    JOIN_B,
    JOIN_C,
    A,
    B,
    C,
    _bill,
    _cancelled,
    _copy,
    _ev,
    _gone,
    _moved,
    _push,
)

from tamal_contracts.pos import OrderStatus, SyncFlag

TAP = 330
C1_ON_A = _copy(C1, 15, TAP)

# What the server holds after A's tablet pushed its tap.
A_TAPPED = priced(
    A_HELD.model_copy(
        update={
            "lines": [*A_HELD.lines, C1_ON_A],
            "events": [*A_HELD.events, _ev("merged_in", 9, TAP, from_order_id=str(C))],
        }
    )
)
C_TAPPED = _bill(
    3,
    [_moved(C1, TAP)],
    [_ev("merged_out", 10, TAP, into_order_id=str(A)), _cancelled(11, TAP, A)],
    id=C,
    **_gone(A, TAP),
)
# C's tablet: its fold into B, and its copy on B left where it is.
B_SKIPPED = _bill(
    2,
    [_moved(B1, JOIN_B), C1_ON_B],
    [
        _ev("merged_out", 2, JOIN_B, into_order_id=str(A)),
        _cancelled(3, JOIN_B, A),
        _ev("merged_in", 6, JOIN_C, from_order_id=str(C)),
    ],
    id=B,
    **_gone(A, JOIN_B),
)


def test_the_copy_left_on_b_is_held_for_a_manager_and_the_dish_counts_once() -> None:
    flags, held = _push([B_SKIPPED, C_DOC], {A: A_TAPPED, B: B_HELD, C: C_TAPPED})
    assert SyncFlag.permission_missing in flags[B]
    # A keeps its own dish, B's and the one copy of C's dish: nothing lost, nothing twice.
    live = [x.id for x in held[A].lines if x.void is None]
    assert sorted(live) == sorted([A1.id, B1_ON_A.id, C1_ON_A.id])
    assert held[A].totals.total == 3 * priced(_bill(1, [A1], [], id=A)).totals.total
    # C's copy on B stays live on a cancelled bill: it charges nothing.
    assert held[B].status is OrderStatus.cancelled
    assert [x.id for x in held[B].lines if x.void is None] == [C1_ON_B.id]
