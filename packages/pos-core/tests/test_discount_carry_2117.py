"""TM-2117 (proposed, recommended default, waiter loop r120): changing a dish that has a discount.

Ana gives 20 % off a $65.00 dish with Marisol's PIN, then the guest changes it. The changed dish is
a new line (`replaces_line_id`), and a manager's proof is bound to a line's id (contract 5.7):

- the same dish, count and price (a note, a seat, an extra of the same price): the discount goes
  with it as it was, the same fact with the same proof, and nobody types a PIN again;
- another price: the manager's PIN again, one proof for the new line, the same percent and reason;
- another price with no new proof (the old one kept, or none at all): stored and flagged for the
  manager, never refused.

The audit is one discount re-approved: the old version keeps its discount, the new one carries
the re-approval, no `discount_removed`, and the corte lists one discount for the dish.
"""

from dataclasses import replace
from decimal import Decimal as D
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    authorization,
    discount,
    line,
    order,
    pin_session,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import OrderEventKind, SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.corte_discounts import discount_items

CHECKED = replace(
    CTX,
    device_id=DEVICE0,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    menu_item_ids=ITEMS,
    pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, CASHIER, t=0)],
)
PRICE = 6500
OLD = line(1, PRICE)


def proven(given: p.Discount, line_id: UUID, t: float) -> p.Discount:
    """`given` with Marisol's proof for the line `line_id` at second `t`."""
    proof = authorization(MANAGER, "line_discount", line_id, t=t, allowed=given)
    return given.model_copy(update={"authorization_proof": proof})


FIRST = proven(discount("20", t=0, by=WAITER, authorized_by=MANAGER), OLD.id, 0)
GIVEN = OLD.model_copy(update={"discount": FIRST})


def changed(
    *, qty: str = "1", item: int = 0, price: int = PRICE, note: str | None = "sin cebolla"
) -> p.OrderLine:
    """The new version of the dish, born at second 1, naming the old one."""
    return line(2, price, qty, t=1, item=item).model_copy(
        update={"replaces_line_id": OLD.id, "note": note}
    )


def push(new: p.OrderLine, *, stored: p.Order | None = None) -> tuple[list[SyncFlag], p.Order]:
    merged = merge_order(stored, order([GIVEN, new]), CHECKED)
    assert merged.result.outcome is not PushOutcome.rejected, "a sale is never refused"
    assert merged.document is not None
    return merged.result.flags, merged.document


def held_first() -> p.Order:
    """The server already has the dish with its discount, stored clean."""
    stored = merge_order(None, order([GIVEN]), CHECKED)
    assert stored.document is not None and stored.result.flags == []
    return stored.document


def test_same_dish_count_and_price_keeps_the_discount_with_no_new_pin() -> None:
    note_only = changed().model_copy(update={"discount": FIRST})
    flags, document = push(note_only)
    assert flags == []
    kept = next(x for x in document.lines if x.id == note_only.id)
    assert kept.discount == FIRST
    assert kept.amounts.discount == 1300


def test_same_price_kept_on_a_dish_the_server_already_had_is_no_new_act() -> None:
    note_only = changed().model_copy(update={"discount": FIRST})
    flags, _ = push(note_only, stored=held_first())
    assert flags == []


def test_a_new_price_with_the_managers_pin_for_the_new_line_carries_the_discount() -> None:
    two = changed(qty="2")
    again = proven(discount("20", t=1, by=WAITER, authorized_by=MANAGER), two.id, 1)
    flags, document = push(two.model_copy(update={"discount": again}), stored=held_first())
    assert flags == []
    now = next(x for x in document.lines if x.id == two.id)
    assert (now.discount, now.amounts.gross, now.amounts.discount) == (again, 13000, 2600)


def test_the_audit_is_one_discount_re_approved_not_removed_and_added() -> None:
    two = changed(qty="2")
    again = proven(discount("20", t=1, by=WAITER, authorized_by=MANAGER), two.id, 1)
    _, document = push(two.model_copy(update={"discount": again}), stored=held_first())
    assert not [e for e in document.events if e.kind is OrderEventKind.discount_removed]
    old = next(x for x in document.lines if x.id == OLD.id)
    assert old.superseded_by == two.id and old.discount == FIRST, "the old version keeps its own"
    rows = discount_items([document])
    assert [(r.line_id, r.authorized_by, r.at, r.amount) for r in rows] == [
        (two.id, MANAGER, again.at, 2600)
    ]


def test_a_new_price_that_kept_the_old_proof_is_flagged_not_refused() -> None:
    two = changed(qty="2").model_copy(update={"discount": FIRST})
    flags, document = push(two, stored=held_first())
    assert flags == [SyncFlag.identity_unverified]
    assert next(x for x in document.lines if x.id == two.id).discount == FIRST, "stored as sent"


def test_a_new_price_with_no_pin_is_flagged_for_the_manager() -> None:
    two = changed(qty="2").model_copy(update={"discount": discount("20", t=1, by=WAITER)})
    flags, _ = push(two, stored=held_first())
    assert SyncFlag.permission_missing in flags


def test_another_dish_at_the_same_price_needs_its_own_proof() -> None:
    other = changed(item=1).model_copy(update={"discount": FIRST})
    flags, _ = push(other, stored=held_first())
    assert flags == [SyncFlag.identity_unverified]


def test_a_chain_of_changes_in_one_push_carries_from_its_first_proven_version() -> None:
    # Sold, discounted and changed twice before the first push (an offline tablet): clean.
    note = changed().model_copy(update={"discount": FIRST})
    seat = line(3, PRICE, t=2).model_copy(
        update={"replaces_line_id": note.id, "note": "sin cebolla", "seat": 2, "discount": FIRST}
    )
    merged = merge_order(None, order([GIVEN, note, seat]), CHECKED)
    assert merged.result.flags == []


FORGED = discount("100", t=1, by=WAITER, authorized_by=MANAGER).model_copy(
    update={"authorization_proof": "A" * 43 + "="}
)


def test_a_line_that_names_itself_is_no_carry() -> None:
    selfish = line(2, PRICE, t=1)
    selfish = selfish.model_copy(update={"replaces_line_id": selfish.id, "discount": FORGED})
    merged = merge_order(None, order([selfish]), CHECKED)
    assert merged.result.flags == [SyncFlag.identity_unverified]


def test_two_new_lines_that_name_each_other_are_no_carry() -> None:
    a, b = line(2, PRICE, t=1), line(3, PRICE, t=1)
    a = a.model_copy(update={"replaces_line_id": b.id, "discount": FORGED})
    b = b.model_copy(update={"replaces_line_id": a.id, "discount": FORGED})
    merged = merge_order(None, order([a, b]), CHECKED)
    assert merged.result.flags == [SyncFlag.identity_unverified]


def test_what_the_server_holds_wins_over_a_pushed_copy_of_it() -> None:
    # The push claims the stored dish was two all along, so two with its proof would "carry".
    stored = held_first()
    claimed = GIVEN.model_copy(update={"qty": D("2")})
    two = changed(qty="2").model_copy(update={"discount": FIRST})
    merged = merge_order(stored, order([claimed, two]), CHECKED)
    assert merged.document is not None
    assert SyncFlag.identity_unverified in merged.result.flags


def test_an_id_pushed_twice_is_read_as_the_copy_the_merge_keeps() -> None:
    # The merge keeps the first copy of an id: a plain dish. A second copy that "carries" from
    # the stored dish must not let a third line ride on it with the stored dish's proof.
    plain = line(2, PRICE, t=1)
    twin = plain.model_copy(update={"replaces_line_id": OLD.id, "discount": FIRST})
    rider = line(3, PRICE, t=2).model_copy(update={"replaces_line_id": plain.id, "discount": FIRST})
    merged = merge_order(held_first(), order([GIVEN, plain, twin, rider]), CHECKED)
    assert merged.document is not None
    assert SyncFlag.identity_unverified in merged.result.flags


def test_a_discount_the_newer_version_dropped_does_not_come_back_from_the_old_one() -> None:
    # The server holds the dish and a newer version of it with the discount taken off; a line
    # that names the old version again, with its discount, is a new discount (contract 5.7).
    dropped = line(2, PRICE, t=1).model_copy(update={"replaces_line_id": OLD.id, "note": "a"})
    stored = merge_order(None, order([GIVEN, dropped]), CHECKED)
    assert stored.document is not None
    back = line(3, PRICE, t=2).model_copy(
        update={"replaces_line_id": OLD.id, "note": "b", "discount": FIRST}
    )
    merged = merge_order(stored.document, order([GIVEN, dropped, back]), CHECKED)
    assert merged.document is not None
    assert SyncFlag.identity_unverified in merged.result.flags


def test_a_discount_is_carried_only_from_a_dish_nobody_sent_or_voided() -> None:
    sent = GIVEN.model_copy(update={"sent_at": GIVEN.created_at})
    copy = changed().model_copy(update={"discount": FIRST})
    merged = merge_order(None, order([sent, copy]), CHECKED)
    assert merged.document is not None
    assert SyncFlag.identity_unverified in merged.result.flags


def test_the_same_charge_from_another_count_needs_its_own_proof() -> None:
    # One dish with a $65.00 extra charges what two plain ones do: a courtesy on some units, or
    # the count itself, is not the same thing, so the discount is not carried as it was.
    extra = p.LineModifier(group_id=ITEMS[9], option_id=ITEMS[8], name="Doble", price_delta=PRICE)
    old = GIVEN.model_copy(update={"modifiers": [extra]})
    two = changed(qty="2").model_copy(update={"discount": FIRST})
    merged = merge_order(None, order([old, two]), CHECKED)
    assert merged.document is not None
    assert next(x for x in merged.document.lines if x.id == two.id).qty == D("2")
    assert merged.result.flags == [SyncFlag.identity_unverified]
