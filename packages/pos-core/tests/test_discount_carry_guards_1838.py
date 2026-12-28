"""#1838 (review rounds 1 and 2): where a carried discount is no carry.

A new version carries the discount of the line it replaces only when the chain of versions ends
at a discount the server checks. A modified tablet cannot make two lines name each other, start
from a dish its own push shows sent or voided, or reuse an id, to get a courtesy with no manager's
proof: the order is stored as sent and flagged `identity_unverified`. Two tablets crossing (one
takes the courtesy or the dish off, or sends it, while the other changes the note) end the same
in either order of arrival, flagged `sync_conflict` for a person.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import CTX, DEVICE0, ITEMS, MANAGER, PROOF_KEYS, STAFF, WAITER, at, order
from pos_documents import pin_session as session
from test_discount_carry_1838 import CASES, pair

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order

CHECKED = replace(CTX, proof_keys=PROOF_KEYS, staff=STAFF, menu_item_ids=ITEMS)
ONE = replace(CHECKED, device_id=DEVICE0, pin_sessions=[session(1, WAITER)])
DEVICE1 = UUID(int=21)
OTHER = replace(CHECKED, device_id=DEVICE1, pin_sessions=[session(2, WAITER, device_id=DEVICE1)])


def flags_of(*documents: p.Order, ctx: object = ONE) -> list[SyncFlag]:
    """The flags of the last push, the documents pushed one after the other."""
    stored: p.Order | None = None
    flags: list[SyncFlag] = []
    for document in documents:
        merged = merge_order(stored, document, ctx)  # type: ignore[arg-type]
        assert merged.document is not None
        stored, flags = merged.document, merged.result.flags
    return flags


def test_two_lines_naming_each_other_carry_nothing() -> None:
    first, second = pair(CASES[0])
    forged = first.discount
    assert forged is not None
    fake = forged.model_copy(update={"authorization_proof": "AAAA" * 11})
    a = second.model_copy(update={"discount": fake, "replaces_line_id": first.id})
    b = first.model_copy(update={"discount": fake, "replaces_line_id": a.id, "created_at": at(20)})
    assert SyncFlag.identity_unverified in flags_of(order([a, b], t=20))


def test_three_lines_in_a_loop_carry_nothing() -> None:
    first, second = pair(CASES[0])
    fake = first.discount.model_copy(update={"authorization_proof": "AAAA" * 11})  # type: ignore[union-attr]
    a, b, c = (second.model_copy(update={"id": UUID(int=9000 + n)}) for n in range(3))
    a = a.model_copy(update={"discount": fake, "replaces_line_id": c.id, "created_at": at(10)})
    b = b.model_copy(update={"discount": fake, "replaces_line_id": a.id, "created_at": at(11)})
    c = c.model_copy(update={"discount": fake, "replaces_line_id": b.id, "created_at": at(12)})
    assert SyncFlag.identity_unverified in flags_of(order([a, b, c], t=20))


def test_a_version_of_a_voided_courtesy_carries_nothing() -> None:
    """The courtesy dish fell and a manager voided it; a new version cannot bring it back free."""
    first, second = pair(CASES[0])
    voided = first.model_copy(
        update={
            "sent_at": at(6),
            "void": p.LineVoid(at=at(8), by=MANAGER, reason_code="se_cayo", was_prepared=True),
        }
    )
    sent_again = second.model_copy(update={"sent_at": at(12)})
    # Marisol (who may void) typed her PIN on the tablet: the void itself is proven.
    both = replace(ONE, pin_sessions=[session(1, WAITER), session(3, MANAGER)])
    assert flags_of(order([first]), order([voided]), ctx=both) == []
    flags = flags_of(order([first]), order([voided]), order([voided, sent_again], t=12), ctx=both)
    assert SyncFlag.identity_unverified in flags


def test_a_version_of_a_sent_courtesy_carries_nothing() -> None:
    """A sent dish is voided and ordered again (client rule 2), never replaced."""
    first, second = pair(CASES[0])
    sent = first.model_copy(update={"sent_at": at(6)})
    assert SyncFlag.identity_unverified in flags_of(order([sent]), order([sent, second], t=10))


def crossed(other: p.Order, mine: p.Order) -> tuple[p.Order, p.Order]:
    """The courtesy, then the other tablet's push and this one's (offline) in both orders; each
    last push raises no identity flag. The two stored orders."""
    first, _ = pair(CASES[0])
    ends = []
    for steps in ([(other, OTHER), (mine, ONE)], [(mine, ONE), (other, OTHER)]):
        stored = merge_order(None, order([first]), ONE).document
        for document, ctx in steps:
            merged = merge_order(stored, document, ctx)
            assert merged.document is not None
            assert SyncFlag.identity_unverified not in merged.result.flags
            stored = merged.document
        assert stored is not None
        ends.append(stored)
    return ends[0], ends[1]


def test_a_dish_taken_off_on_another_tablet_while_its_note_changed_ends_the_same() -> None:
    """Another tablet takes the courtesy flan off (Quitar) while this one, offline, writes its
    note: the flan comes back free on the merge, so a person looks, in either order."""
    first, second = pair(CASES[0])
    gone = first.model_copy(
        update={"void": p.LineVoid(at=at(8), by=WAITER, reason_code="not_sent", was_prepared=False)}
    )
    ab, ba = crossed(order([gone], t=8), order([first, second], t=10))
    assert SyncFlag.sync_conflict in ab.flags and SyncFlag.sync_conflict in ba.flags
    assert sorted(ab.flags) == sorted(ba.flags)
    assert ab.totals == ba.totals


def test_a_dish_sent_on_another_tablet_while_its_note_changed_ends_the_same() -> None:
    """Another tablet sends the flan while this one, offline, writes its note and sends its
    version: the kitchen has both, so a person looks, in either order."""
    first, second = pair(CASES[0])
    sent = first.model_copy(update={"sent_at": at(8)})
    mine = second.model_copy(update={"sent_at": at(12)})
    ab, ba = crossed(order([sent], t=8), order([first, mine], t=12))
    assert SyncFlag.sync_conflict in ab.flags and SyncFlag.sync_conflict in ba.flags
    assert sorted(ab.flags) == sorted(ba.flags)
    assert ab.totals == ba.totals


def flags_after_void(lines: list[p.OrderLine], events: list[p.OrderEvent], ctx: object) -> set[str]:
    """The flan with its courtesy, taken off on the other tablet, then this push: the flags the
    push answered and the stored order holds."""
    first, _ = pair(CASES[0])
    stored = merge_order(None, order([first]), ONE).document
    gone = first.model_copy(
        update={"void": p.LineVoid(at=at(8), by=WAITER, reason_code="not_sent", was_prepared=False)}
    )
    stored = merge_order(stored, order([gone], t=8), OTHER).document
    merged = merge_order(stored, order(lines, events=events, t=10), ctx)  # type: ignore[arg-type]
    assert merged.document is not None
    return set(merged.result.flags) | set(merged.document.flags)


SEEN = {SyncFlag.sync_conflict, SyncFlag.identity_unverified}


def test_a_version_of_a_dish_the_server_holds_taken_off_is_flagged() -> None:
    """The push brings only the version carrying the courtesy (or the flan as it knew it too)."""
    first, second = pair(CASES[0])
    assert SyncFlag.sync_conflict in flags_after_void([second], [], ONE)
    assert SyncFlag.sync_conflict in flags_after_void([first, second], [], ONE)


def test_a_voided_courtesy_whose_discount_a_push_moves_still_lends_nothing_unseen() -> None:
    """Review round 3: a copy of the taken-off flan whose courtesy names someone else on a newer
    clock (the proof does not sign `by`; Marisol's PIN is live on the tablet), beside a version
    carrying the courtesy: the merged flan's discount differs from the version's."""
    first, second = pair(CASES[0])
    assert first.discount is not None
    moved = first.model_copy(
        update={
            "discount": first.discount.model_copy(update={"by": MANAGER}),
            "changed_at": p.LineChangedAt(discount=at(9)),
        }
    )
    both = replace(ONE, pin_sessions=[session(1, WAITER), session(3, MANAGER)])
    assert flags_after_void([moved, second], [], both) & SEEN


def test_a_voided_courtesy_taken_off_at_an_older_clock_still_lends_nothing_unseen() -> None:
    """Review round 3: a copy of the taken-off flan with its courtesy removed at a clock older
    than the courtesy (and the matching event), beside a version carrying the courtesy."""
    first, second = pair(CASES[0])
    bare = first.model_copy(
        update={"discount": None, "changed_at": p.LineChangedAt(discount=at(3))}
    )
    removal = p.OrderEvent(
        id=UUID(int=8801),
        kind=p.OrderEventKind.discount_removed,
        at=at(3),
        by=WAITER,
        device_id=DEVICE0,
        data={"line_id": str(first.id), "kind": "courtesy", "reason_code": "cumpleanos"},
    )
    assert flags_after_void([bare, second], [removal], ONE) & SEEN


def test_a_source_named_twice_lends_nothing_even_when_the_server_holds_it() -> None:
    """A push repeats the courtesy line's id (one copy voided) beside a new version."""
    first, second = pair(CASES[0])
    stored = merge_order(None, order([first]), ONE).document
    voided = first.model_copy(
        update={"void": p.LineVoid(at=at(8), by=WAITER, reason_code="not_sent", was_prepared=False)}
    )
    merged = merge_order(stored, order([voided, first, second], t=10), ONE)
    assert SyncFlag.identity_unverified in merged.result.flags


def test_an_id_named_twice_lends_nothing() -> None:
    first, second = pair(CASES[0])
    twice = order([first, first.model_copy(update={"note": "otra"}), second], t=10)
    assert SyncFlag.identity_unverified in flags_of(twice)


def test_two_notes_offline_in_one_push_are_clean() -> None:
    """Courtesy, a note, another note, all in one push: the chain ends at the proven courtesy."""
    first, second = pair(CASES[0])
    third = second.model_copy(
        update={
            "id": UUID(int=9100),
            "replaces_line_id": second.id,
            "note": "Cantar Las Mañanitas, con vela",
            "created_at": at(15),
        }
    )
    assert flags_of(order([first, second, third], t=15)) == []


def test_a_courtesy_taken_off_while_another_tablet_changed_the_note_ends_the_same() -> None:
    """The tablet that gave the courtesy goes offline and writes the note (carrying it); another
    tablet takes the courtesy off meanwhile. Either order of arrival: the same order,
    `sync_conflict` for a person, no identity flag."""
    first, second = pair(CASES[0])
    given = order([first])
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
    noted = order([first, second], t=10)

    def run(*steps: tuple[p.Order, object]) -> p.Order:
        stored: p.Order | None = None
        last: list[SyncFlag] = []
        for document, ctx in steps:
            merged = merge_order(stored, document, ctx)  # type: ignore[arg-type]
            assert merged.document is not None
            stored, last = merged.document, merged.result.flags
        assert stored is not None
        assert SyncFlag.identity_unverified not in last
        return stored

    ab = run((given, ONE), (off, OTHER), (noted, ONE))
    ba = run((given, ONE), (noted, ONE), (off, OTHER))
    assert sorted(ab.flags) == sorted(ba.flags)
    assert SyncFlag.sync_conflict in ab.flags
    assert ab.totals == ba.totals
    assert sorted((x.id, x.discount) for x in ab.lines) == sorted(
        (x.id, x.discount) for x in ba.lines
    )
