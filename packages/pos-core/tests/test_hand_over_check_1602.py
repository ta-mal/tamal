"""#1602 (proposed, recommended default): the server checks each table hand-over before it decides
whose card tips are whose.

A hand-over (`waiter_changed`) counts only when the server could verify it: its maker had a PIN
session (#1575) and was its giver, its receiver or a manager (`pos.reopen`), else the server marks
it `unproven` when it arrives; and its `from` held the table by the hand-overs counted before it
(a chain from who opened the order). One that does not count is stored and the order flagged
`hand_over_unverified`, never refused, and it moves no tip; so is an `assigned_to` no counted
hand-over backs. A manager's vouch makes a hand-over count. Fixed clocks: `at(seconds)`.

Pedro (WAITER) opened the table; Ana and Beto are waiters; Carla (CASHIER); Marisol (MANAGER).
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import CASHIER, CTX, ITEMS, MANAGER, STAFF, WAITER, at, edit, event, order, uid
from test_waiter_tips_1576 import CARD, _pay_id, _payout

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.tip_payout import payout_flags, tips_paid_of, waiter_at

ANA, BETO = UUID(int=15), UUID(int=16)
PEOPLE = {**STAFF, ANA: ROLE_PERMISSIONS[Role.waiter], BETO: ROLE_PERMISSIONS[Role.waiter]}
KNOWS = replace(CTX, staff=PEOPLE, menu_item_ids=ITEMS)
TABLE = order()
FLAG = SyncFlag.hand_over_unverified


def _move(n: int, t: float, frm: UUID, to: UUID, *, by: UUID | None = None, device: int = 0,
          authorized_by: UUID | None = None) -> p.OrderEvent:  # fmt: skip
    """A hand-over typed at second `t` on device `device`; `by` is the giver unless named."""
    return p.OrderEvent(
        id=uid(5, n, device),
        kind=p.OrderEventKind.waiter_changed,
        at=at(t),
        by=by or frm,
        authorized_by=authorized_by,
        device_id=UUID(int=20 + device),
        data={"from": str(frm), "to": str(to)},
    )


def _handed(doc: p.Order, *moves: p.OrderEvent) -> p.Order:
    """What the app writes: each hand-over sets `assigned_to` to its `to`."""
    for move in moves:
        t = (move.at - at(0)).total_seconds()
        doc = edit(doc, t, assigned_to=UUID(str(move.data["to"])), events=[*doc.events, move])
    return doc


def _stored(*pushes: p.Order) -> p.Order:
    """The server's order after each push arrives in turn."""
    held: p.Order | None = None
    for pushed in pushes:
        held = merge_order(held, pushed, KNOWS).document
    assert held is not None
    return held


def _tip(t: float, *moves: p.OrderEvent) -> p.Order:
    """Pedro's table with a card tip paid at second `t`, then `moves`, as the server stores it."""
    pay = CARD.payments[0].model_copy(update={"created_at": at(t)})
    return _stored(_handed(CARD.model_copy(update={"payments": [pay]}), *moves))


def _doubted(order: p.Order, staff: UUID) -> bool:
    """Whether the server flags `tip_not_theirs` a payout to `staff` of the order's card tip."""
    pay = _payout(1, 3683, [_pay_id(order)]).model_copy(update={"from_staff_id": staff})
    ctx = replace(KNOWS, tip_orders={_pay_id(order): order})
    return SyncFlag.tip_not_theirs in payout_flags(pay, ctx)


def test_an_honest_hand_over_moves_her_tips_and_raises_no_flag() -> None:
    # by the giver, by the receiver on her own tablet, or by a manager
    for by in (WAITER, ANA, MANAGER):
        held = _stored(_handed(TABLE, _move(1, 20, WAITER, ANA, by=by)))
        assert not held.events[-1].unproven
        assert FLAG not in held.flags
        assert waiter_at(held, at(10)) == WAITER
        assert waiter_at(held, at(30)) == ANA
    # and "Deshacer" by Pedro, now the receiver, gives it back
    back = _stored(_handed(TABLE, _move(1, 20, WAITER, ANA), _move(2, 25, ANA, WAITER, by=WAITER)))
    assert FLAG not in back.flags
    assert (waiter_at(back, at(22)), waiter_at(back, at(30))) == (ANA, WAITER)
    # Ana hands it to Beto right after she got it, on a slower tablet (clock 47 < 50); Beto
    # serves it until he hands it to Carla at 60: a card tip at 55 is his
    quick = (_move(1, 50, WAITER, ANA), _move(2, 47, ANA, BETO), _move(3, 60, BETO, CASHIER))
    chained = _stored(_handed(TABLE, *quick))
    assert FLAG not in chained.flags
    assert waiter_at(chained, at(55)) == BETO
    # a payout of her tip to whoever held the table then is not flagged
    assert not _doubted(_tip(30, _move(1, 20, WAITER, ANA, by=ANA)), ANA)
    assert not _doubted(_tip(10, _move(1, 20, WAITER, ANA)), WAITER)


def test_a_hand_over_by_a_third_waiter_is_kept_flagged_and_moves_no_tip() -> None:
    # item 4: Beto hands Pedro's table to Ana from his tablet
    forged = _handed(TABLE, _move(1, 20, WAITER, ANA, by=BETO))
    merged = merge_order(None, forged, KNOWS)
    assert merged.document is not None and merged.result.outcome is PushOutcome.applied
    held = merged.document
    assert held.events[-1].unproven
    assert FLAG in held.flags and held.assigned_to == ANA
    assert waiter_at(held, at(30)) == WAITER
    # a card tip of the table after it stays Pedro's, but the server flags a payout of it to him
    # (review round 2: never nobody's, which any tablet could cause); so is one before it while
    # the floor shows Ana (round 3)
    tip = _tip(30, _move(1, 20, WAITER, ANA, by=BETO))
    to_pedro = _payout(1, 3683, [_pay_id(tip)])
    to_ana = _payout(2, 3683, [_pay_id(tip)]).model_copy(update={"from_staff_id": ANA})
    assert tips_paid_of([to_ana, to_pedro], orders=[tip]) == {_pay_id(tip): to_pedro.id}
    assert _doubted(tip, WAITER) and _doubted(tip, ANA)
    before = _tip(10, _move(1, 20, WAITER, ANA, by=BETO))
    assert _doubted(before, WAITER)
    # skeptic review round 2: Beto's hand-over flags no payout of Pedro's tips from before it
    # once the floor shows Pedro again
    assert not _doubted(_stored(edit(before, 25, assigned_to=WAITER)), WAITER)
    # with a manager's authorization it counts; with no staff list nobody is checked
    authorized = _stored(_handed(TABLE, _move(1, 20, WAITER, ANA, by=BETO, authorized_by=MANAGER)))
    assert FLAG not in authorized.flags and waiter_at(authorized, at(30)) == ANA
    blind = merge_order(None, forged, replace(KNOWS, staff=None)).document
    assert blind is not None and not blind.events[-1].unproven


def test_a_reassign_with_no_hand_over_is_flagged_and_moves_no_tip() -> None:
    # item 2: a modified tablet sets the table to Ana with no hand-over
    held = _stored(edit(TABLE, 20, assigned_to=ANA))
    assert FLAG in held.flags
    assert waiter_at(held, at(30)) == WAITER
    # skeptic review round 2: a payout to Pedro of a tip while it shows Ana's is flagged
    reassigned = _stored(edit(_tip(30), 40, assigned_to=ANA))
    assert _doubted(reassigned, WAITER)
    # security review round 3: a marked hand-over to Ana from someone else does not hide it
    junk = _stored(reassigned, _handed(reassigned, _move(2, 45, BETO, ANA, by=CASHIER)))
    assert junk.events[-1].unproven and _doubted(junk, WAITER)


def test_two_quick_hand_overs_with_reversed_clocks_chain_in_their_real_order() -> None:
    # item 1 (#1275): Pedro to Ana on a fast tablet (clock 50), Ana to Beto (clock 47). Ana's
    # `from` held the table by Pedro's hand-over, so both count and Beto holds it
    held = _stored(_handed(TABLE, _move(1, 50, WAITER, ANA), _move(2, 47, ANA, BETO)))
    assert FLAG not in held.flags
    assert waiter_at(held, at(60)) == BETO
    # Ana's hand-over takes effect no earlier than the one that gave her the table: a payment
    # between the two clocks is Pedro's (no tablet clock can tell; the safe side)
    assert waiter_at(held, at(48)) == WAITER


def test_two_tablets_handing_the_table_on_at_once_end_the_same_in_any_order() -> None:
    # item 3: offline, Pedro's tablet hands it to Ana (40), another of his to Beto (41)
    to_ana = _handed(TABLE, _move(1, 40, WAITER, ANA, device=1))
    to_beto = _handed(TABLE, _move(2, 41, WAITER, BETO, device=2))
    one, two = _stored(to_ana, to_beto), _stored(to_beto, to_ana)
    assert one == two
    # the earlier counts; the other's `from` no longer held the table: flagged, no tip moves
    assert FLAG in one.flags
    assert waiter_at(one, at(50)) == ANA
    # review round 2: a payout to Ana of a tip after it is flagged for a manager
    both = _tip(50, _move(1, 40, WAITER, ANA, device=1), _move(2, 41, WAITER, BETO, device=2))
    assert _doubted(both, ANA)
    # Beto's next hand-over from the table he thinks is his counts neither
    on = _stored(one, _handed(one, _move(3, 60, BETO, CASHIER, by=BETO)))
    assert waiter_at(on, at(70)) == ANA
    # a manager vouches for the hand-over to Beto: it counts, the flag goes, in any order
    vouch = event(9, "event_vouched", t=80, by=MANAGER, authorized_by=MANAGER)
    vouch = vouch.model_copy(update={"data": {"event_id": str(uid(5, 2, 2)), "cycle": 0}})
    vouched = edit(on, 80, events=[*on.events, vouch])
    fixed = _stored(on, vouched)
    assert FLAG not in fixed.flags
    assert (waiter_at(fixed, at(50)), waiter_at(fixed, at(70))) == (BETO, CASHIER)
    assert _stored(to_beto, vouched, to_ana) == _stored(to_ana, vouched, to_beto)


def test_a_backdated_hand_over_never_reaches_into_an_earlier_holders_time() -> None:
    # item 4: Pedro hands to Ana at 10; Beto's modified tablet backdates Ana's hand-over to him
    # to clock 5, before Pedro's card payment at 7
    held = _stored(_handed(TABLE, _move(1, 10, WAITER, ANA), _move(2, 5, ANA, BETO, by=BETO)))
    assert waiter_at(held, at(7)) == WAITER
    assert waiter_at(held, at(20)) == BETO


def test_a_hand_over_from_someone_who_never_held_the_table_moves_no_tip() -> None:
    # item 4: Ana, who never held Pedro's table, hands it to Beto with her own PIN
    held = _stored(_handed(TABLE, _move(1, 20, ANA, BETO, by=ANA)))
    assert not held.events[-1].unproven
    assert FLAG in held.flags
    assert waiter_at(held, at(30)) == WAITER


def test_a_silent_reassign_then_the_apps_hand_overs_there_and_back_are_flagged() -> None:
    # item 5: Pedro opens; the table is set to Ana with no hand-over; the app writes Ana to Beto
    # and Beto back to Ana. Neither `from` held the table: both flagged, no tip moves
    moved = edit(TABLE, 30, assigned_to=ANA)
    held = _stored(_handed(moved, _move(1, 40, ANA, BETO), _move(2, 41, BETO, ANA)))
    assert FLAG in held.flags
    assert waiter_at(held, at(50)) == WAITER


def test_a_hand_over_the_server_could_not_prove_counts_only_once_vouched() -> None:
    # #1575: no PIN session of its maker on the tablet that pushed it
    move = _move(1, 20, WAITER, ANA).model_copy(update={"unproven": True})
    marked = _handed(TABLE, move)
    assert (waiter_at(marked, at(10)), waiter_at(marked, at(30))) == (WAITER, WAITER)
    vouch = event(9, "event_vouched", t=25, by=MANAGER, authorized_by=MANAGER)
    vouch = vouch.model_copy(update={"data": {"event_id": str(move.id), "cycle": 0}})
    assert waiter_at(edit(marked, 25, events=[*marked.events, vouch]), at(30)) == ANA
    # Ana's next hand-over in the app does not count: she never held the table
    on = _handed(marked, _move(2, 40, ANA, BETO, by=BETO))
    assert waiter_at(on, at(50)) == WAITER
    # security review round 2: a forged hand-over from Ana that the server marks (Beto's, to
    # Carla) never makes her tips nobody's; it only flags a payout of them
    grief = _tip(30, _move(1, 10, WAITER, ANA), _move(3, 15, ANA, CASHIER, by=BETO))
    assert grief.events[-1].unproven
    assert waiter_at(grief, at(30)) == ANA
    assert _doubted(grief, ANA)


def test_a_take_that_clashes_with_a_later_hand_over_of_the_giver_is_flagged_on_its_payout() -> None:
    # review round 2: offline, Ana takes Pedro's table on her own tablet at 1 h; Pedro, who
    # never saw it, hands it to Carla at 3 h. Which of the two is right no clock can tell: the
    # earlier counts, in any order, and a payout of its tips to Ana is flagged for a manager
    h = 3600
    take, give = _move(1, h, WAITER, ANA, by=ANA, device=1), _move(2, 3 * h, WAITER, CASHIER)
    one = _stored(_tip(2 * h, take), _tip(2 * h, give))
    assert one == _stored(_tip(2 * h, give), _tip(2 * h, take))
    assert [waiter_at(one, at(n * h)) for n in (2, 4)] == [ANA, ANA]
    assert FLAG in one.flags
    assert _doubted(one, ANA)
    # skeptic review round 1: the same when Ana's tablet backdates her take before Pedro's
    # hand-over to Carla: she gets Carla's tip, but her payout of it is flagged
    honest = _tip(40, _move(3, 30, WAITER, CASHIER))
    held = _stored(honest, _handed(honest, _move(4, 10, WAITER, ANA, by=ANA)))
    assert waiter_at(held, at(40)) == ANA
    assert FLAG in held.flags and _doubted(held, ANA)
    # security review round 2: a hand-over of Pedro to himself after her take leaves her the
    # tip (it only flags her payout while the floor shows him, round 3)
    own = _tip(40, _move(1, 20, WAITER, ANA, by=ANA), _move(2, 30, WAITER, WAITER))
    assert waiter_at(own, at(40)) == ANA
    assert not _doubted(_stored(edit(own, 45, assigned_to=ANA)), ANA)
    # a take with Pedro's hand-over in another time with the table raises nothing: Ana takes it
    # at 20 and gives it back at 30; Pedro hands it to Beto at 40
    cycle = (
        _move(3, 20, WAITER, ANA, by=ANA),
        _move(4, 30, ANA, WAITER),
        _move(5, 40, WAITER, BETO),
    )
    again = _stored(_handed(TABLE, *cycle))
    assert FLAG not in again.flags
    assert [waiter_at(again, at(t)) for t in (25, 35, 45)] == [ANA, WAITER, BETO]
    assert not _doubted(_tip(25, *cycle), ANA)
    assert not _doubted(_tip(45, *cycle), BETO)
    # skeptic review round 3: after Ana takes it at 20 and a tip is paid at 25, Pedro's tablet
    # pushes Pedro to Beto dated 15 and Beto back to Pedro dated 30, both his: they count and
    # push Ana's take to 30, so the tip reads as Beto's; his payout of it is flagged
    cycled = _tip(25, _move(1, 20, WAITER, ANA, by=ANA), _move(6, 15, WAITER, BETO),
                  _move(7, 30, BETO, WAITER, by=WAITER))  # fmt: skip
    assert waiter_at(cycled, at(25)) == BETO
    assert _doubted(cycled, BETO)


def test_a_hand_over_dated_ahead_of_the_server_is_marked_and_its_payout_flagged() -> None:
    # security review round 1: Pedro's tablet dates his hand-over to Ana 12 hours ahead, so the
    # tips Ana earns would read as his until then
    ahead = _handed(CARD, _move(1, 43200, WAITER, ANA))
    received = replace(KNOWS, received_at=at(20))
    held = merge_order(None, ahead, received).document
    assert held is not None and held.events[-1].unproven
    # within the clock skew tolerance it is not
    near = merge_order(None, _handed(CARD, _move(1, 21, WAITER, ANA)), received).document
    assert near is not None and not near.events[-1].unproven
    # a payout to Pedro of a tip of the table is flagged
    pay = _payout(1, 3683, [_pay_id(CARD)])
    ctx = replace(KNOWS, tip_orders={_pay_id(CARD): held})
    assert SyncFlag.tip_not_theirs in payout_flags(pay, ctx)
    assert SyncFlag.tip_not_theirs not in payout_flags(
        pay, replace(KNOWS, tip_orders={_pay_id(CARD): near})
    )
