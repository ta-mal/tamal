"""#1444, review round 1: a tablet writes line ids and `copy_of`, and a modified one can write any.
The carried-void exemption (`carried_voids`) trusts only what ties the copy to the dish taken off:
the same dish, a version the bill's own ids back, a bill of the same table the server held open
and unmerged, a take-off the server holds or this push proves, and a void new with the push that
joins the bills. Each attack below leaves the take-off held `permission_missing` on the bill that
stays, and counted in the corte (`shifts.kitchen_voids`)."""

from dataclasses import replace
from typing import Any
from uuid import UUID

import pytest
from fold_world_docs import (
    KNOWS,
    A,
    B,
    C,
    bill,
    carried,
    copy,
    entry,
    gone,
    merged_in,
    out_events,
    push,
    sent,
    stable,
)
from pos_documents import (
    CASHIER,
    MANAGER,
    OTHER_TABLE,
    PROOF_KEYS,
    WAITER,
    at,
    authorization,
    pin_session,
    uid,
    void,
)
from test_flags_price import KNOWS as PRICED  # catalog, prices and staff known

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.context import PushContext
from tamal_pos_core.shifts import kitchen_voids

S, T = uid(9, 7), 400
A1 = sent(1, 1, item=0)
SODA = sent(2, 31, item=1)
OFF = SODA.model_copy(update={"void": void(100, authorized_by=MANAGER)})  # a manager's take-off
MISSING = SyncFlag.permission_missing


def _held(x: p.OrderLine, s_lines: list[p.OrderLine], **s: Any) -> dict[UUID, p.Order]:
    return {A: bill(1, [A1, x], [], id=A), S: bill(2, s_lines, [], id=S).model_copy(update=s)}


def _joined(
    held: dict[UUID, p.Order], x: p.OrderLine, s_lines: list[p.OrderLine], **s: Any
) -> list[p.Order]:
    """S joined into A at T, A's line `x` taken off there by the waiter joining, nobody's PIN."""
    events = [*held.get(S, bill(2, [], [], id=S)).events, *out_events(5, T, A)]
    after_s = bill(2, s_lines, events, id=S, **gone(2, T, A)).model_copy(update=s)
    after_a = bill(1, [A1, carried(x, T)], [*held[A].events, merged_in(7, T, S, [])], id=A)
    return [after_a, after_s]


def test_a_line_given_the_copy_id_of_another_dish_is_held() -> None:
    steak = sent(5, 10, item=5).model_copy(update={"id": stable("line", SODA.id, A)})
    held = _held(steak, [OFF])
    flags, after = push(_joined(held, steak, [OFF]), held)
    assert MISSING in flags[A]
    assert kitchen_voids([after[A], after[S]])[0] == 2  # the soda on S and the steak on A
    flags, _ = push([after[A]], after)
    assert MISSING in flags[A]


def test_a_copy_of_a_dish_taken_off_on_a_bill_of_another_table_is_held() -> None:
    soda_a = copy(SODA, A, 10)
    held = _held(soda_a, [OFF], table_id=OTHER_TABLE)
    flags, _ = push(_joined(held, soda_a, [OFF], table_id=OTHER_TABLE), held)
    assert MISSING in flags[A]


def test_a_bill_the_server_held_ended_backs_no_carried_void() -> None:
    soda_a = copy(SODA, A, 10)
    ended = {"status": p.OrderStatus.cancelled, "cancelled_at": OFF.created_at}
    held = _held(soda_a, [OFF], **ended)
    flags, _ = push(_joined(held, soda_a, [OFF]), held)
    assert MISSING in flags[A]


def test_a_copy_of_written_on_the_joined_bill_names_no_version_its_ids_do_not_back() -> None:
    """A holds a sent copy of C's dish; B never held it, only another dish a manager took off. B's
    joining tablet writes on B a `merged_in` whose `copy_of` says B's line carries C's dish."""
    c1 = sent(3, 61, item=2)
    c_a = copy(c1, A, 330)
    b1_off = sent(2, 31, item=1).model_copy(update={"void": void(360, authorized_by=MANAGER)})
    held = {
        A: bill(1, [c_a], [merged_in(1, 330, C, [entry(c_a.id, c1.id, c1.id)])], id=A),
        B: bill(2, [b1_off], [], id=B),
    }
    forged = merged_in(9, 100, C, [entry(b1_off.id, c1.id, c1.id)])
    joined_b = bill(2, [b1_off], [forged, *out_events(5, T, A)], id=B, **gone(2, T, A))
    joined_a = bill(1, [carried(c_a, T)], [*held[A].events, merged_in(7, T, B, [])], id=A)
    flags, _ = push([joined_a, joined_b], held)
    assert MISSING in flags[A]


def test_a_take_off_nobody_proved_holds_the_bill_that_stays_too() -> None:
    """The joined bill reaches the server with the join, its take-off naming a manager with no
    proof: it is held `identity_unverified`, and the copy's void is held on A too."""
    checked = replace(
        KNOWS,
        proof_keys=PROOF_KEYS,
        pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, CASHIER, t=0)],
    )
    soda_a = copy(SODA, A, 10)
    held = {A: bill(1, [A1, soda_a], [], id=A)}
    flags, _ = push(_joined(held, soda_a, [OFF]), held, checked)
    assert SyncFlag.identity_unverified in flags[S]
    assert MISSING in flags[A]


def test_a_bill_held_for_a_carried_void_stays_held_when_its_join_arrives_later() -> None:
    soda_a = copy(SODA, A, 10)
    held = _held(soda_a, [OFF])
    alone, _ = _joined(held, soda_a, [OFF])
    flags, after = push([alone], held)
    assert MISSING in flags[A]
    flags, after = push([after[A], _joined(held, soda_a, [OFF])[1]], after)
    assert MISSING in flags[A]
    assert kitchen_voids([after[A], after[S]])[0] == 2  # held: A's void counts too


def test_a_void_at_a_join_nothing_backs_is_counted_in_the_corte() -> None:
    steak = sent(5, 10, item=5)
    held = {A: bill(1, [A1, steak], [], id=A)}
    nowhere = uid(9, 99)
    doc = bill(1, [A1, carried(steak, T)], [merged_in(7, T, nowhere, [])], id=A)
    flags, after = push([doc], held)
    assert MISSING in flags[A]
    assert kitchen_voids([after[A]])[0] == 1


def test_a_take_off_of_a_dish_unsent_on_its_bill_with_no_fold_behind_the_copy_is_held() -> None:
    """With a fold the server held behind A's copy it is carried
    (`test_merge_fold_void_carry_held_1444`); without one, held."""
    soda_a = copy(SODA, A, 10)
    unsent_off = OFF.model_copy(update={"sent_at": None})
    held = _held(soda_a, [unsent_off])
    flags, after = push(_joined(held, soda_a, [unsent_off]), held)
    assert MISSING in flags[A]
    assert kitchen_voids([after[A], after[S]])[0] == 1  # on A: S's dish was never cooked


CHECKED = replace(PRICED, proof_keys=PROOF_KEYS, pin_sessions=[pin_session(1, WAITER, t=0)])


@pytest.mark.parametrize(
    ("ctx", "born", "received"),
    [(PRICED, 350, None), (PRICED, 150, None), (PRICED, 350, 1000), (CHECKED, 350, 1000)],
    ids=["rung-after", "backdated", "server-clock", "pin-checked"],
)
def test_a_dish_rung_after_a_take_off_with_its_copy_id_and_a_made_up_fold_is_held(
    ctx: PushContext, born: float, received: float | None
) -> None:
    """Security round 4: after a manager takes an ordinary taco L off S, a modified tablet rings X
    on A with the id of L's copy there and L's `sent_at`, and pushes a made-up bill C merged into
    S whose `copy_of` names X as L's copy; then S joins A. L is no fold copy (S's `copy_of` names
    no version for it), so the join's void on X is held and counted: two tacos cooked."""
    if received is not None:
        ctx = replace(ctx, received_at=at(received), sent_at=at(received))
    a1 = sent(1, 1, item=0, price=12000)
    taco = sent(40, 100, item=0, price=12000)
    _, held = push([bill(1, [a1], [], id=A), bill(2, [taco], [], id=S)], {}, ctx)
    take = void(300, authorized_by=MANAGER)
    if ctx.proof_keys:  # PINs checked: the manager's take-off carries its proof
        proof = authorization(MANAGER, "void", taco.id, t=300)
        take = take.model_copy(update={"authorization_proof": proof})
    off = taco.model_copy(update={"void": take})
    flags, held = push([bill(2, [off], [], id=S)], held, ctx)
    assert flags[S] == []
    x = taco.model_copy(update={"id": stable("line", taco.id, A), "created_at": at(born)})
    y = x.model_copy(update={"id": stable("line", taco.id, C), "sent_at": None})
    made_up = merged_in(3, born, uid(9, 98), [entry(y.id, taco.id, taco.id)])
    c = bill(3, [y], [made_up, *out_events(4, born, S)], id=C, **gone(3, born, S))
    a = bill(1, [a1, x], [merged_in(6, born, C, [entry(x.id, taco.id, taco.id)])], id=A)
    flags, held = push([c, a], held, ctx)
    assert flags[A] == [] and flags[C] == []
    s_after = bill(2, [off], [*out_events(5, T, A)], id=S, **gone(2, T, A))
    a_lines = [carried(v, T) if v.id == x.id else v for v in held[A].lines]
    a_after = bill(1, a_lines, [*held[A].events, merged_in(7, T, S, [])], id=A)
    flags, after = push([a_after, s_after], held, ctx)
    assert MISSING in flags[A]
    assert kitchen_voids([after[A], after[S], after[C]])[0] == 2
