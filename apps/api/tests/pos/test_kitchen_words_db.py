"""#1838 (proposed, recommended default "nota-en-cortesia"): the note, the allergy marks, the seat
and the free options of an unsent line change in place and the server keeps them (migration
20261228120000). The document answers them with their clock `changed_at.note`; a push from a
tablet that never saw the change leaves it; two tablets end the same in either order of arrival.
Every clock is fixed (`at(minutes)` from `T0`)."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at
from sales_rig import edited

from tamal_contracts import pos as p
from tamal_contracts.catalog import Allergen
from tamal_contracts.sync import PushOutcome

pytestmark = pytest.mark.db


def _table(rig: Rig, tablet: UUID, by: UUID) -> p.Order:
    check = uuid4()
    return rig.order(tablet, by, [rig.line(tablet, check, by, t=1)], check=check)


def _words(order: p.Order, when: dt.datetime, **changes: object) -> p.Order:
    (one,) = order.lines
    clocks = one.changed_at.model_copy(update={"note": when})
    return edited(
        order, lines=[one.model_copy(update={**changes, "changed_at": clocks})], updated_at=when
    )


def _push(rig: Rig, tablet: UUID, order: p.Order) -> list[p.SyncFlag]:
    rig.prove = True  # the PIN sessions behind the order go first: no `identity_unverified`
    answer = rig.push(tablet, orders=[order], sent=order.updated_at)
    assert answer.results[0].outcome is not PushOutcome.rejected, answer.results[0]
    return answer.results[0].flags


def test_the_words_are_stored_and_answered(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("waiter")
    base = _table(rig, tablet, waiter)
    assert _push(rig, tablet, base) == []
    milk = p.LineAllergy(allergens=[Allergen.milk])
    assert _push(rig, tablet, _words(base, at(5), note="Con una vela", allergy=milk, seat=2)) == []

    stored = rig.stored(base.id)
    assert stored is not None
    (kept,) = stored.lines
    assert (kept.id, kept.note, kept.allergy, kept.seat) == (
        base.lines[0].id,
        "Con una vela",
        milk,
        2,
    )
    assert kept.changed_at.note == at(5)


def test_a_tablet_that_never_saw_the_note_keeps_it(rig: Rig) -> None:
    tablet, other, waiter = rig.device(), rig.device(), rig.person("waiter")
    base = _table(rig, tablet, waiter)
    _push(rig, tablet, base)
    _push(rig, tablet, _words(base, at(5), note="Con una vela"))
    _push(rig, other, edited(base, updated_at=at(8)))

    stored = rig.stored(base.id)
    assert stored is not None
    assert stored.lines[0].note == "Con una vela"


@pytest.mark.parametrize("first", ["early", "late"])
def test_two_notes_end_the_same_in_either_order(rig: Rig, first: str) -> None:
    a, b, waiter = rig.device(), rig.device(), rig.person("waiter")
    base = _table(rig, a, waiter)
    _push(rig, a, base)
    early = (a, _words(base, at(5), note="Con vela"))
    late = (b, _words(base, at(6), note="Con vela y canción"))
    for tablet, doc in [early, late] if first == "early" else [late, early]:
        _push(rig, tablet, doc)

    stored = rig.stored(base.id)
    assert stored is not None
    assert stored.lines[0].note == "Con vela y canción"
    assert stored.lines[0].changed_at.note == at(6)


def test_a_free_option_written_in_place_is_stored(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("waiter")
    base = _table(rig, tablet, waiter)
    _push(rig, tablet, base)
    free = p.LineModifier(group_id=uuid4(), option_id=uuid4(), name="Sin cebolla", price_delta=0)
    _push(rig, tablet, _words(base, at(5), modifiers=[free]))  # not on the menu: flagged, kept

    stored = rig.stored(base.id)
    assert stored is not None
    assert stored.lines[0].modifiers == [free]


def test_a_note_that_crossed_the_send_is_kept_with_the_words_it_was_sent_with(rig: Rig) -> None:
    a, b, waiter = rig.device(), rig.device(), rig.person("waiter")
    base = _table(rig, a, waiter)
    _push(rig, a, base)
    line = base.lines[0].model_copy(update={"sent_at": at(5)})
    _push(rig, b, edited(base, lines=[line], updated_at=at(5)))
    flags = _push(rig, a, _words(base, at(6), note="Con una vela"))

    stored = rig.stored(base.id)
    assert stored is not None
    assert stored.lines[0].note == "Con una vela"
    assert stored.lines[0].sent_words_at == base.lines[0].created_at
    assert p.SyncFlag.sync_conflict in flags
