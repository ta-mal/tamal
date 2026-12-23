"""#1445 (proposed, recommended default): what a fold writes since #1440 holds no bill where
nothing is in doubt, and of two unsent changes of one dish the latest counts on the bill that
stays.

1. A dish rung at $110 and changed to 2, then the menu price goes to $120: the fold's copy of the
   superseded version is backed by the line it copies, so no `price_changed`.
2. A version sent and taken off by a manager on one tablet's bill while another tablet's fold
   held its copy sent on the bill that stays: the fold carries the manager's void (`#1444`).
   When the server never held that earlier fold's bill merged, nothing ties the copy to a fold
   it held, so the bill that stays is held `permission_missing` and both voids count (#1444
   review round 2).
3. Two tablets each changed C's unsent dish and each folded it: the change born last counts,
   whatever instant each fold copied it at (`data.copy_of[].at`)."""

from dataclasses import replace

from fold_world_docs import (
    KNOWS,
    A,
    C,
    bill,
    carried,
    copy,
    entry,
    gone,
    live,
    merged_in,
    moved,
    out_events,
    push,
    sent,
)
from pos_documents import ITEMS, MANAGER, at, authorization, line, void
from test_flags_price import FISH, PRICES

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.shifts import kitchen_voids

FOLD = 300
A1 = line(1, price=12000, t=1, item=0)
PRICED = replace(KNOWS, menu_item_ids=ITEMS, menu_prices=replace(PRICES, price_on=lambda *_: 12000))
FLOORED = replace(KNOWS, menu_item_ids=ITEMS, menu_prices=replace(PRICES, min_price={FISH: 15000}))


def test_the_copy_of_a_superseded_version_is_no_price_change() -> None:
    v1 = line(3, price=11000, t=61, item=0)
    v2 = line(4, price=11000, qty="2", t=70, item=0).model_copy(update={"replaces_line_id": v1.id})
    held = {A: bill(1, [A1], [], id=A), C: bill(3, [v1, v2], [], id=C)}
    v1_a = copy(v1, A, FOLD)
    v2_a = copy(v2, A, FOLD, replaces_line_id=v1_a.id)
    folded_c = bill(
        3, [moved(v1, FOLD), moved(v2, FOLD)], out_events(3, FOLD, A), id=C, **gone(3, FOLD, A)
    )
    entries = [entry(v1_a.id, v1.id, v1.id, at(61)), entry(v2_a.id, v1.id, v2.id, at(70))]
    folded_a = bill(1, [A1, v1_a, v2_a], [merged_in(1, FOLD, C, entries)], id=A)
    flags, after = push([folded_a, folded_c], held, PRICED)
    assert SyncFlag.price_changed not in flags[A]
    assert [x.id for x in live(after[A])] == [A1.id, v2_a.id]


def test_a_carried_void_with_no_held_fold_behind_its_copy_is_held_and_counted() -> None:
    v1 = sent(3, 61, item=2)
    v2 = sent(4, 70, "2", item=2).model_copy(update={"replaces_line_id": v1.id})
    # Another tablet folded C into A while it knew only V1: A holds V1's copy, sent.
    early = 200
    v1_a = copy(v1, A, early)
    held = {
        A: bill(1, [A1, v1_a], [merged_in(1, early, C, [entry(v1_a.id, v1.id, v1.id)])], id=A),
        C: bill(3, [v1.model_copy(update={"void": void(80, authorized_by=MANAGER)}), v2], [], id=C),
    }
    v2_a = copy(v2, A, FOLD, replaces_line_id=v1_a.id)
    folded_c = bill(
        3,
        [held[C].lines[0], moved(v2, FOLD)],
        out_events(3, FOLD, A),
        id=C,
        **gone(3, FOLD, A),
    )
    lines = [A1, carried(v1_a, FOLD), v2_a]
    events = [*held[A].events, merged_in(5, FOLD, C, [entry(v2_a.id, v1.id, v2.id)])]
    flags, after = push([bill(1, lines, events, id=A), folded_c], held)
    # The early fold's C never reached the server merged: A's copy is no fold copy it held.
    assert SyncFlag.permission_missing in flags[A]
    assert flags[C] == []
    assert [x.id for x in live(after[A])] == [A1.id, v2_a.id]
    # V1's void and the move of V2, on C, and A's carried void: counted, not hidden.
    assert kitchen_voids([after[A], after[C]])[0] == 3


def _two_changes(first: int, second: int) -> list[p.Order]:
    """A after Z's fold (C's dish changed to 3 at :02, folded at :06) and Y's (changed to 2 at
    :01, folded at :07), pushed one after the other in the order given."""
    d = line(3, t=60, item=2)
    y2 = line(4, qty="2", t=90, item=2).model_copy(update={"replaces_line_id": d.id})
    z3 = line(5, qty="3", t=120, item=2).model_copy(update={"replaces_line_id": d.id})
    d_a = copy(d, A, 360)
    z3_a = copy(z3, A, 360, replaces_line_id=d_a.id)
    y2_a = copy(y2, A, 420, replaces_line_id=d_a.id)
    z_fold = merged_in(
        5, 360, C, [entry(d_a.id, d.id, d.id, at(60)), entry(z3_a.id, d.id, z3.id, at(120))]
    )
    y_fold = merged_in(
        6, 420, C, [entry(d_a.id, d.id, d.id, at(60)), entry(y2_a.id, d.id, y2.id, at(90))]
    )
    by_z = bill(1, [A1, d_a, z3_a], [z_fold], id=A)
    by_y = bill(1, [A1, d_a.model_copy(update={"created_at": at(420)}), y2_a], [y_fold], id=A)
    return [by_z, by_y][first : first + 1] + [by_z, by_y][second : second + 1]


def test_of_two_unsent_changes_folded_apart_the_one_born_last_counts() -> None:
    for order_of_pushes in ((0, 1), (1, 0)):
        first, second = _two_changes(*order_of_pushes)
        _, held = push([first], {})
        flags, after = push([second], held)
        counting = [x for x in live(after[A]) if x.menu_item_id == ITEMS[2]]
        assert [str(x.qty) for x in counting] == ["3"], order_of_pushes
        assert SyncFlag.sync_conflict not in flags[A]


def test_the_unsent_copy_of_a_version_taken_off_holds_nothing_after_a_price_change() -> None:
    """X sent V1 ($110); Y changed it to 2 and sent; a manager took V1 off; the menu is now $120;
    a waiter folds C into A: the copy of V1 goes taken off and unsent, backed by V1 (no
    `price_changed`, no `permission_missing`), and the corte counts V1's void once, on C."""
    v1 = sent(3, 61, item=0).model_copy(update={"price": 11000})
    v2 = sent(4, 70, "2", item=0).model_copy(update={"price": 11000, "replaces_line_id": v1.id})
    v1_off = v1.model_copy(update={"void": void(80, authorized_by=MANAGER)})
    held = {A: bill(1, [A1], [], id=A), C: bill(3, [v1_off, v2], [], id=C)}
    v1_a = carried(copy(v1, A, FOLD, sent_at=None), FOLD)
    v2_a = copy(v2, A, FOLD, replaces_line_id=v1_a.id)
    folded_c = bill(3, [v1_off, moved(v2, FOLD)], out_events(3, FOLD, A), id=C, **gone(3, FOLD, A))
    entries = [entry(v1_a.id, v1.id, v1.id, at(61)), entry(v2_a.id, v1.id, v2.id, at(70))]
    folded_a = bill(1, [A1, v1_a, v2_a], [merged_in(1, FOLD, C, entries)], id=A)
    flags, after = push([folded_a, folded_c], held, PRICED)
    assert flags[A] == []
    assert flags[C] == []
    assert kitchen_voids([after[A], after[C]])[0] == 2  # V1's void and the move of V2, on C


def test_of_two_like_dishes_one_taken_off_the_charging_copy_is_backed_first() -> None:
    """C holds two $110 tacos, sent as two lines; a manager takes one off; the menu is now $120;
    C is folded into A. The live taco's copy is backed by its line whatever ids the copies drew."""
    for n in range(3, 23, 2):
        t1 = sent(n, 61, item=0).model_copy(update={"price": 11000})
        t2 = sent(n + 1, 62, item=0).model_copy(update={"price": 11000})
        t2_off = t2.model_copy(update={"void": void(80, authorized_by=MANAGER)})
        held = {A: bill(1, [A1], [], id=A), C: bill(3, [t1, t2_off], [], id=C)}
        t1_a = copy(t1, A, FOLD)
        t2_a = carried(copy(t2, A, FOLD, sent_at=None), FOLD)
        folded_c = bill(
            3, [moved(t1, FOLD), t2_off], out_events(3, FOLD, A), id=C, **gone(3, FOLD, A)
        )
        entries = [entry(t1_a.id, t1.id, t1.id, at(61)), entry(t2_a.id, t2.id, t2.id, at(62))]
        folded_a = bill(1, [A1, t1_a, t2_a], [merged_in(1, FOLD, C, entries)], id=A)
        flags, _ = push([folded_a, folded_c], held, PRICED)
        assert SyncFlag.price_changed not in flags[A], n


def _changed_twice(late_at: float, forged: dict[str, object], *more: p.OrderLine) -> list[str]:
    d = line(3, t=60, item=2)
    late = line(5, qty="3", t=late_at, item=2).model_copy(update={"replaces_line_id": d.id})
    doc = bill(1, [A1, d, *more, late], [merged_in(6, 400, C, [forged])], id=A)
    _, after = push([doc], {})
    return [str(x.qty) for x in live(after[A]) if x.menu_item_id == ITEMS[2]]


def test_a_birth_counts_only_for_a_copy_and_never_after_its_fold() -> None:
    """Two changes of A's unsent dish, the one made last counts. A `copy_of` entry that names a
    line no fold made (its id is not the version's on A), or that gives a birth later than its
    own fold, changes nothing."""
    d_id = line(3, t=60, item=2).id
    early = line(4, qty="2", t=90, item=2).model_copy(update={"replaces_line_id": d_id})
    no_copy = entry(early.id, d_id, early.id, at(300))
    assert _changed_twice(120, no_copy, early) == ["3"]
    early_a = copy(early, A, 400, replaces_line_id=d_id)
    too_late = entry(early_a.id, d_id, early.id, at(400 + 301))  # past the clock tolerance
    assert _changed_twice(450, too_late, early_a) == ["3"]


def test_a_birth_on_a_fast_clock_folded_by_a_slower_one_still_counts() -> None:
    """Tablet X (100 s fast) changes C's dish to 3 at its 200; Z changes it to 2 at 170; Y folds
    X's change at 150, Z folds its own at 180. X's change was made last: it counts. A birth up to
    the clock tolerance after its fold is a fast clock's, not a forgery."""
    d = line(3, t=60, item=2)
    x3 = line(4, qty="3", t=200, item=2).model_copy(update={"replaces_line_id": d.id})
    z2 = line(5, qty="2", t=170, item=2).model_copy(update={"replaces_line_id": d.id})
    d_a = copy(d, A, 150)
    x3_a = copy(x3, A, 150, replaces_line_id=d_a.id)
    z2_a = copy(z2, A, 180, replaces_line_id=d_a.id)
    y_fold = merged_in(
        5, 150, C, [entry(d_a.id, d.id, d.id, at(60)), entry(x3_a.id, d.id, x3.id, at(200))]
    )
    z_fold = merged_in(
        6, 180, C, [entry(d_a.id, d.id, d.id, at(60)), entry(z2_a.id, d.id, z2.id, at(170))]
    )
    by_y = bill(1, [A1, d_a, x3_a], [y_fold], id=A)
    by_z = bill(1, [A1, d_a.model_copy(update={"created_at": at(180)}), z2_a], [z_fold], id=A)
    for first, second in ((by_y, by_z), (by_z, by_y)):
        _, held = push([first], {})
        _, after = push([second], held)
        assert [str(x.qty) for x in live(after[A]) if x.menu_item_id == ITEMS[2]] == ["3"]


def test_a_dish_priced_by_a_manager_and_taken_off_backs_its_copy_taken_off() -> None:
    """An open-price fish rung under its floor with a manager's approval, sent, then taken off by
    a manager; C is folded into A: the copy goes taken off and unsent. It charges nothing, so the
    approval need not be proved again: no `price_changed`."""
    fish = sent(3, 61, item=1)
    approval = p.LinePriceApproval(
        at=at(61),
        authorized_by=MANAGER,
        authorization_proof=authorization(MANAGER, "line_price", fish.id, t=61, price=10000),
    )
    fish = fish.model_copy(update={"price": 10000, "price_approval": approval})
    fish_off = fish.model_copy(update={"void": void(80, authorized_by=MANAGER)})
    held = {A: bill(1, [A1], [], id=A), C: bill(3, [fish_off], [], id=C)}
    _, held = push([held[A], held[C]], {}, FLOORED)
    fish_a = carried(copy(fish, A, FOLD, sent_at=None, price_approval=None), FOLD)
    folded_c = bill(3, [fish_off], out_events(3, FOLD, A), id=C, **gone(3, FOLD, A))
    folded_a = bill(
        1, [A1, fish_a], [merged_in(1, FOLD, C, [entry(fish_a.id, fish.id, fish.id, at(61))])], id=A
    )
    flags, _ = push([folded_a, folded_c], held, FLOORED)
    assert SyncFlag.price_changed not in flags[A]
