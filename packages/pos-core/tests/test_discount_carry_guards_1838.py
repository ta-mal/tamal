"""#1838 (review round 1): where a carried discount is no carry.

A new version carries the discount of the line it replaces only when the chain of versions ends
at a discount the server checks. A modified tablet cannot make two lines name each other, start
from a dish already sent or voided, or reuse an id, to get a courtesy with no manager's proof: the
order is stored as sent and flagged `identity_unverified`. Two tablets crossing (one takes the
courtesy off, the other changes the note) end the same in either order of arrival, flagged
`sync_conflict` for a person.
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
