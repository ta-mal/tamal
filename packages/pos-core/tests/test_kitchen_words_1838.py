"""#1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55): a note on a courtesy.

Don Chuy makes a birthday flan a courtesy with Marisol's PIN, then writes the kitchen's note "Con
una vela". The manager's proof signs the flan's line id, so the tablet changes the note, the
allergy marks, the seat and the free options of that very line, in place, under the clock
`changed_at.note` (contract v0.209.0, `tamal_pos_core.kitchen_words`). The courtesy never moves to
another id, so a removal, a void or a send on another tablet merges with the note like any two
facts of one line, in any order of arrival. What the line charges never changes in place.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    authorization,
    line,
    order,
    pin_session,
    void,
)

from tamal_contracts import pos as p
from tamal_contracts.catalog import Allergen
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.context import MenuPrices

DEVICE1 = UUID(int=21)
CHECKED = replace(CTX, proof_keys=PROOF_KEYS, staff=STAFF, menu_item_ids=ITEMS)
ONE = replace(CHECKED, device_id=DEVICE0, pin_sessions=[pin_session(1, WAITER)])
"""The tablet that gave the courtesy: Ana's PIN session on it."""
OTHER = replace(
    CHECKED, device_id=DEVICE1, pin_sessions=[pin_session(2, WAITER, device_id=DEVICE1)]
)
"""Another tablet, where Ana opens the same table later."""
EXTRAS, CINNAMON, ICE_CREAM = UUID(int=620), UUID(int=621), UUID(int=622)


def option(option_id: UUID, delta: int) -> p.LineModifier:
    return p.LineModifier(
        group_id=EXTRAS, option_id=option_id, name=f"Opción {option_id.int}", price_delta=delta
    )


def flan() -> p.OrderLine:
    """The flan (45 pesos), made a courtesy with Marisol's PIN for its own id."""
    plain = line(1, 4500)
    given = p.Discount(
        kind=p.DiscountKind.courtesy,
        reason_code="cumpleanos",
        at=at(5),
        by=WAITER,
        authorized_by=MANAGER,
    )
    proof = authorization(MANAGER, "line_discount", plain.id, t=5, allowed=given)
    return plain.model_copy(
        update={
            "discount": given.model_copy(update={"authorization_proof": proof}),
            "changed_at": p.LineChangedAt(discount=at(5)),
        }
    )


def words(target: p.OrderLine, t: float, **changes: object) -> p.OrderLine:
    """The tablet's change in place at second `t`: the fields and the clock `changed_at.note`."""
    clocks = target.changed_at.model_copy(update={"note": at(t)})
    return target.model_copy(update={**changes, "changed_at": clocks})


def run(*steps: tuple[p.Order, object]) -> tuple[p.Order, list[SyncFlag]]:
    """Each push in turn; the stored order and the last push's flags."""
    stored: p.Order | None = None
    last: list[SyncFlag] = []
    for document, ctx in steps:
        merged = merge_order(stored, document, ctx)  # type: ignore[arg-type]
        assert merged.result.outcome is not PushOutcome.rejected
        assert merged.document is not None
        stored, last = merged.document, merged.result.flags
    assert stored is not None
    return stored, last


def test_the_birthday_note_is_saved_on_the_courtesy_line_with_no_flag() -> None:
    first = flan()
    noted = words(first, 10, note="Con una vela")
    stored, flags = run((order([first]), ONE), (order([noted], t=10), ONE))
    assert flags == []
    assert [(x.id, x.note) for x in stored.lines] == [(first.id, "Con una vela")]
    assert stored.lines[0].discount == first.discount
    assert stored.totals.total == 0


def test_note_allergy_seat_and_a_free_option_from_another_tablet_in_any_order() -> None:
    first = flan()
    changed = words(
        first,
        10,
        note="Con una vela",
        allergy=p.LineAllergy(allergens=[Allergen.milk]),
        seat=2,
        modifiers=[option(CINNAMON, 0)],
    )
    ab, flags = run((order([first]), ONE), (order([changed], t=10), OTHER))
    assert flags == []
    ba, _ = run((order([changed], t=10), OTHER), (order([first]), ONE))
    for stored in (ab, ba):
        (kept,) = stored.lines
        assert (kept.note, kept.seat, kept.modifiers) == ("Con una vela", 2, [option(CINNAMON, 0)])
        assert kept.allergy is not None and kept.allergy.allergens == [Allergen.milk]
        assert kept.discount == first.discount
    assert ab.lines == ba.lines and ab.totals == ba.totals


def test_an_older_push_without_the_clock_never_takes_the_note_back() -> None:
    first = flan()
    noted = words(first, 10, note="Con una vela")
    stored, _ = run((order([noted], t=10), ONE), (order([first]), OTHER))
    assert stored.lines[0].note == "Con una vela"


def test_a_courtesy_taken_off_while_another_tablet_wrote_the_note_ends_the_same() -> None:
    """Rounds 1 and 4: the removal and the note are two facts of one line. Either order of
    arrival, the courtesy is off, the note stays and nothing asks a person."""
    first = flan()
    taken = first.model_copy(
        update={"discount": None, "changed_at": p.LineChangedAt(discount=at(8))}
    )
    removal = p.OrderEvent(
        id=UUID(int=8800),
        kind=p.OrderEventKind.discount_removed,
        at=at(8),
        by=WAITER,
        device_id=DEVICE1,
        data={"line_id": str(first.id), "kind": "courtesy", "reason_code": "cumpleanos"},
    )
    off = order([taken], events=[removal], t=8)
    noted = order([words(first, 10, note="Con una vela")], t=10)
    ab, _ = run((order([first]), ONE), (off, OTHER), (noted, ONE))
    ba, _ = run((order([first]), ONE), (noted, ONE), (off, OTHER))
    for stored in (ab, ba):
        assert [(x.discount, x.note) for x in stored.lines] == [(None, "Con una vela")]
        assert stored.totals.total == 4500
    assert ab.flags == ba.flags


def test_a_voided_courtesy_never_comes_back_free() -> None:
    """Rounds 3 and 4: one tablet takes the flan off, the other writes its note. The void is set
    once on the very line the note is on: the flan stays off, in either order."""
    first = flan()
    gone = order([first.model_copy(update={"void": void(8, by=MANAGER)})], t=8)
    noted = order([words(first, 10, note="Con una vela")], t=10)
    ab, _ = run((order([first]), ONE), (gone, OTHER), (noted, ONE))
    ba, _ = run((order([first]), ONE), (noted, ONE), (gone, OTHER))
    for stored in (ab, ba):
        (kept,) = stored.lines
        assert kept.void is not None
        assert stored.totals.gross == 0
    assert ab.lines == ba.lines


def test_a_priced_option_changed_in_place_is_not_taken_and_is_flagged() -> None:
    first = flan()
    sneaky = words(first, 10, note="x", modifiers=[option(ICE_CREAM, 1500)])
    stored, flags = run((order([first]), ONE), (order([sneaky], t=10), ONE))
    assert stored.lines[0].modifiers == []
    assert stored.lines[0].note == "x"
    assert SyncFlag.totals_mismatch in flags
    # and the free part of a change that also drops a priced option is taken, the priced kept
    priced = first.model_copy(update={"modifiers": [option(ICE_CREAM, 1500)]})
    dropped = words(priced, 10, modifiers=[option(CINNAMON, 0)])
    kept, _ = run((order([priced]), ONE), (order([dropped], t=10), ONE))
    assert kept.lines[0].modifiers == [option(ICE_CREAM, 1500), option(CINNAMON, 0)]


def test_a_free_option_the_menu_charges_for_is_checked_against_the_menu() -> None:
    """A modified tablet adds the ice cream in place as if it cost nothing."""
    prices = MenuPrices(
        price_on=lambda item, day: 4500,
        option_deltas={CINNAMON: 0, ICE_CREAM: 1500},
        option_groups={CINNAMON: EXTRAS, ICE_CREAM: EXTRAS},
        item_groups={ITEMS[0]: [EXTRAS]},
    )
    ctx = replace(ONE, menu_prices=prices)
    first = flan()
    honest = words(first, 10, modifiers=[option(CINNAMON, 0)])
    _, clean = run((order([first]), ctx), (order([honest], t=10), ctx))
    assert SyncFlag.price_changed not in clean
    free_ice = words(first, 10, modifiers=[option(ICE_CREAM, 0)])
    _, flags = run((order([first]), ctx), (order([free_ice], t=10), ctx))
    assert SyncFlag.price_changed in flags


def test_a_note_that_crossed_the_send_asks_a_person_whatever_the_clocks() -> None:
    """Review round 5: the other tablet sends the flan without the note, whichever tablet's
    clock says what. The kitchen has other words than the line: `sync_conflict`, in any order
    of arrival, and it stays on later pushes."""
    first = flan()
    sent = order([first.model_copy(update={"sent_at": at(8)})], t=8)
    for t in (6, 10):  # the note clocked before the send (a slow clock), or after it
        noted = order([words(first, t, note="Con una vela")], t=t)
        ab, _ = run((order([first]), ONE), (sent, OTHER), (noted, ONE))
        ba, _ = run((order([first]), ONE), (noted, ONE), (sent, OTHER))
        again, _ = run((order([first]), ONE), (noted, ONE), (sent, OTHER), (sent, OTHER))
        for stored in (ab, ba, again):
            assert SyncFlag.sync_conflict in stored.flags
            assert stored.lines[0].sent_words_at == first.created_at
        assert ab.lines == ba.lines


def test_a_send_that_had_the_note_is_clean_whatever_the_clocks() -> None:
    """The other tablet pulled the note before it sent, though its clock is behind the note's
    (a fast clock wrote the note): the kitchen got the note, so nothing asks a person."""
    first = flan()
    noted = words(first, 10, note="Con una vela")
    sent = order([noted.model_copy(update={"sent_at": at(8)})], t=10)
    for steps in (
        ((order([first]), ONE), (order([noted], t=10), ONE), (sent, OTHER)),
        ((order([first]), ONE), (sent, OTHER), (order([noted], t=10), ONE)),
    ):
        stored, _ = run(*steps)
        assert SyncFlag.sync_conflict not in stored.flags
        assert stored.lines[0].sent_words_at is None


def test_a_push_claiming_an_earlier_send_never_clears_the_conflict() -> None:
    """Review round 6: a tablet sent the flan without the note and the server flagged it; a
    push of the noted line claiming it was sent earlier still leaves the kitchen with other
    words."""
    first = flan()
    sent = order([first.model_copy(update={"sent_at": at(8)})], t=8)
    noted = order([words(first, 10, note="Con una vela")], t=10)
    earlier = words(first, 12, note="Con dos velas").model_copy(update={"sent_at": at(7)})
    for steps in (
        ((order([first]), ONE), (sent, OTHER), (noted, ONE), (order([earlier], t=12), ONE)),
        ((order([first]), ONE), (order([earlier], t=12), ONE), (noted, ONE), (sent, OTHER)),
    ):
        stored, _ = run(*steps)
        assert SyncFlag.sync_conflict in stored.flags
        assert stored.lines[0].sent_words_at == first.created_at


def test_a_device_never_hides_a_conflict_with_its_own_sent_words() -> None:
    """A device that writes `sent_words_at` (it should leave it as it got it) can only add a
    conflict a person looks at, never clear the one the server holds."""
    first = flan()
    sent = order([first.model_copy(update={"sent_at": at(8)})], t=8)
    noted = words(first, 10, note="Con una vela")
    hidden = noted.model_copy(update={"sent_words_at": at(10)})
    stored, _ = run((order([first]), ONE), (sent, OTHER), (order([hidden], t=10), ONE))
    assert stored.lines[0].sent_words_at == first.created_at
    assert SyncFlag.sync_conflict in stored.flags


def test_a_change_clocked_before_the_line_was_born_never_replaces_its_words() -> None:
    """Review round 7: a tablet whose clock is behind (or a modified one) writes and sends
    other words clocked before the line's birth, while another sent it as created. The words
    as created stay, and since one ticket had other words, a person looks."""
    first = flan()
    sent = order([first.model_copy(update={"sent_at": at(8)})], t=8)
    behind = words(first, -1, note="Sin alergia").model_copy(update={"sent_at": at(9)})
    for steps in (
        ((order([first]), ONE), (sent, OTHER), (order([behind], t=9), ONE)),
        ((order([first]), ONE), (order([behind], t=9), ONE), (sent, OTHER)),
    ):
        stored, _ = run(*steps)
        assert stored.lines[0].note == first.note
        assert stored.lines[0].changed_at.note is None
        assert SyncFlag.sync_conflict in stored.flags
    alone, _ = run((order([first]), ONE), (order([words(first, -1, note="x")], t=9), ONE))
    assert alone.lines[0].note == first.note


def test_a_device_never_hides_a_new_conflict_with_its_own_sent_words() -> None:
    """Review round 8: the note is stored unsent; a modified tablet pushes the line sent with
    the words as created and `sent_words_at` set to the note's clock. Its own words count, so
    a person looks."""
    first = flan()
    noted = order([words(first, 10, note="Con una vela")], t=10)
    forged = first.model_copy(update={"sent_at": at(12), "sent_words_at": at(10)})
    for steps in (
        ((order([first]), ONE), (noted, ONE), (order([forged], t=12), OTHER)),
        ((order([first]), ONE), (order([forged], t=12), OTHER), (noted, ONE)),
    ):
        stored, _ = run(*steps)
        assert stored.lines[0].note == "Con una vela"
        assert SyncFlag.sync_conflict in stored.flags


def test_a_device_cannot_move_the_birth_to_change_a_sent_line() -> None:
    """Review round 9: a modified tablet pushes the sent line with an earlier `created_at` and
    other words clocked between that and the real birth. The birth is the server's: the words
    as created stay, and its ticket had other words, so a person looks."""
    first = flan()
    sent = order([first.model_copy(update={"sent_at": at(8)})], t=8)
    moved = words(first, -30, allergy=None, note="Sin alergia").model_copy(
        update={"created_at": at(-60), "sent_at": at(9)}
    )
    stored, _ = run((order([first]), ONE), (sent, OTHER), (order([moved], t=9), ONE))
    assert stored.lines[0].note == first.note
    assert stored.lines[0].changed_at.note is None
    assert SyncFlag.sync_conflict in stored.flags


def test_a_sent_copy_born_at_two_instants_is_clean_in_any_order() -> None:
    """Review round 9: two tablets wrote one sent copy id (#1440) at their own instants, with
    no note: no conflict whichever arrives first."""
    first = flan().model_copy(update={"sent_at": at(30)})
    later_born = first.model_copy(update={"created_at": at(20)})
    for steps in (
        ((order([later_born], t=30), OTHER), (order([first], t=30), ONE)),
        ((order([first], t=30), ONE), (order([later_born], t=30), OTHER)),
    ):
        stored, _ = run(*steps)
        assert SyncFlag.sync_conflict not in stored.flags
        assert stored.lines[0].sent_words_at is None


def test_a_priced_option_swapped_for_another_of_the_same_price_is_flagged() -> None:
    first = flan().model_copy(update={"modifiers": [option(ICE_CREAM, 1500)]})
    swapped = words(first, 10, modifiers=[option(CINNAMON, 1500)])
    stored, flags = run((order([first]), ONE), (order([swapped], t=10), ONE))
    assert stored.lines[0].modifiers == [option(ICE_CREAM, 1500)]
    assert SyncFlag.totals_mismatch in flags


def test_a_new_version_carrying_the_courtesy_still_needs_its_own_proof() -> None:
    """An older or modified tablet replaces the line by a new one that carries the courtesy:
    the proof is for the first line's id, so it is stored as sent and flagged (#169)."""
    first = flan()
    second = line(2, 4500, t=10).model_copy(
        update={"replaces_line_id": first.id, "discount": first.discount, "note": "Con vela"}
    )
    stored, flags = run((order([first]), ONE), (order([first, second], t=10), ONE))
    assert SyncFlag.identity_unverified in flags
    assert {x.id for x in stored.lines} == {first.id, second.id}
