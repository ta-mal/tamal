"""#1445 (proposed, recommended default): what a fold writes since #1440 holds no bill where
nothing is in doubt, and of two unsent changes of one dish the latest counts on the bill that
stays.

1. A dish rung at $110 and changed to 2, then the menu price goes to $120: the fold's copy of the
   superseded version is backed by the line it copies, so no `price_changed`.
2. A version sent and taken off by a manager on one tablet's bill while another tablet's fold
   held its copy sent on the bill that stays: the fold carries the manager's void (`#1444`).
   When the server already holds that bill merged into the same one, a second fold carries it
   only with marks of its own (#1539 item 6b) from the tablet that rang the dish (#1447);
   otherwise the bill that stays is held `permission_missing` (#1444 review round 3; #1447
   review round 1).
3. Two tablets each changed C's unsent dish and each folded it: the change born last counts,
   whatever instant each fold copied it at (`data.copy_of[].at`)."""

from dataclasses import replace
from uuid import UUID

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
from pos_documents import ITEMS, MANAGER, at, authorization, line, uid, void
from test_flags_price import FISH, PRICES

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.shifts import kitchen_voids

FOLD, FOLD2 = 300, 600
D = uid(9, 4)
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


def _second_fold(marks: int) -> tuple[dict[UUID, p.Order], list[p.Order]]:
    """X's tablet folded C into A (A's copy of V1 sent, live) before it saw a manager take V1
    off on Y's tablet; Y, offline, then folds C into A too, its copy taken off and unsent. Y's
    marks have ids from `marks` (X's are 1 and 3)."""
    v1 = sent(3, 61, item=2)
    v1_off = v1.model_copy(update={"void": void(80, authorized_by=MANAGER)})
    v1_a = copy(v1, A, 200)
    held = {
        A: bill(1, [A1, v1_a], [merged_in(1, 200, C, [entry(v1_a.id, v1.id, v1.id)])], id=A),
        C: bill(3, [v1_off], out_events(3, 200, A), id=C, **gone(3, 200, A)),
    }
    y_copy = carried(copy(v1, A, FOLD, sent_at=None), FOLD)
    entries = [entry(v1_a.id, v1.id, v1.id)]
    y_a = bill(1, [A1, y_copy], [merged_in(marks, FOLD, C, entries)], id=A)
    # the tablet keeps the `cancelled` event's id (X's, 4); only the two marks may change
    marked, _ = out_events(marks + 2, FOLD, A)
    cancelled = out_events(3, FOLD, A)[1]
    y_c = bill(3, [v1_off], [marked, cancelled], id=C, **gone(3, FOLD, A))
    return held, [y_a, y_c]


def test_a_second_fold_by_the_tablet_that_rang_the_dish_carries_its_take_off() -> None:
    """#1539 item 6b (proposed, recommended default): a fold that carries a take-off gives its
    marks ids of their own (`tableJoin.ts` `foldBill`: the copies it writes taken off are part of
    them), so the server stores Y's marks beside X's. From the tablet that rang V1 the carry is a
    raced take-off's (`carried_voids._raced_now`): V1 was taken off before X's fold, so A's copy
    goes off with no PIN and the corte counts one void. The server already took such marks; the
    test that fails without the tablet's change is `foldWorldRace.test.ts` ("a second fold of C
    into A that carries the take-off keeps marks of its own")."""
    held, pushed = _second_fold(marks=7)
    flags, after = push(pushed, held)
    assert flags[A] == []
    assert [x.id for x in live(after[A])] == [A1.id]
    assert len([e for e in after[A].events if e.kind is p.OrderEventKind.merged_in]) == 2
    assert kitchen_voids([after[A], after[C]])[0] == 1


def test_a_second_fold_by_another_tablet_or_with_the_first_folds_marks_is_held() -> None:
    """From a tablet that did not ring V1 the carry stays held for a manager (only the tablet that
    rang a dish carries a raced take-off on, #1447), and so does one whose marks have X's ids
    (an older tablet): the server keeps X's, so no mark is at Y's void (#1447 review round 1).
    The corte reads facts, not flags: with Y's marks stored it ties the carry to V1's take-off
    and counts one void; with no mark at it, both."""
    held, pushed = _second_fold(marks=7)
    flags, after = push(pushed, held, replace(KNOWS, device_id=uid(2, 99)))
    assert SyncFlag.permission_missing in flags[A]
    assert kitchen_voids([after[A], after[C]])[0] == 1
    held, pushed = _second_fold(marks=1)
    flags, after = push(pushed, held)
    assert SyncFlag.permission_missing in flags[A]
    assert [x.id for x in live(after[A])] == [A1.id]
    assert kitchen_voids([after[A], after[C]])[0] == 2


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


def _approved_fish_folded_off() -> tuple[
    p.OrderLine, dict[UUID, list[SyncFlag]], dict[UUID, p.Order]
]:
    """An open-price fish rung under its floor with a manager's approval, sent, then taken off by
    a manager; C is folded into A: the copy goes taken off and unsent, with no approval."""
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
    flags, held = push([folded_a, folded_c], held, FLOORED)
    return fish_a, flags, held


def test_a_dish_priced_by_a_manager_and_taken_off_backs_its_copy_taken_off() -> None:
    """The copy taken off charges nothing, so the approval need not be proved again: no
    `price_changed`."""
    _, flags, _ = _approved_fish_folded_off()
    assert SyncFlag.price_changed not in flags[A]


def test_a_copy_taken_off_backs_no_copy_that_could_charge_later() -> None:
    """Round 3 review: A, holding the approved fish's copy taken off, is folded into D, which gets
    a superseded copy of it at $100 with no approval and a newer version at $150; the waiter takes
    the newer, unsent one off, so the copy at $100 charges again. A line taken off backs only a
    copy taken off, so D is held `price_changed` (as a fish rung at $100 on D would be)."""
    fish_a, _, held = _approved_fish_folded_off()
    d0 = bill(4, [line(5, t=10, item=0, price=12000)], [], id=D)
    _, held = push([d0], held, FLOORED)
    fish_d = copy(fish_a, D, FOLD2, price_approval=None)
    newer = line(6, price=15000, t=FOLD2 + 1, item=1).model_copy(
        update={"replaces_line_id": fish_d.id}
    )
    a_out = bill(
        1,
        [A1.model_copy(update={"void": moved(A1, FOLD2).void}), fish_a],
        [*held[A].events, *out_events(5, FOLD2, D)],
        id=A,
        **gone(1, FOLD2, D),
    )
    d1 = bill(4, [*held[D].lines, copy(A1, D, FOLD2), fish_d, newer], [], id=D)
    d1 = d1.model_copy(update={"events": [merged_in(7, FOLD2, A, [])]})
    hop2, held = push([d1, a_out], held, FLOORED)
    lines = [
        x.model_copy(update={"void": void(FOLD2 + 60)}) if x.id == newer.id else x
        for x in held[D].lines
    ]
    hop3, held = push([bill(4, lines, held[D].events, id=D)], held, FLOORED)
    assert [(x.price, x.price_approval) for x in live(held[D]) if x.menu_item_id == FISH] == [
        (10000, None)
    ]
    assert SyncFlag.price_changed in hop2[D]
    assert SyncFlag.price_changed in hop3[D]
