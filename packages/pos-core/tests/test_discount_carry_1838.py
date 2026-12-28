"""#1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55): a note on a courtesy.

Don Chuy makes a birthday flan a courtesy with Marisol's PIN, then writes the kitchen's note "Cantar
Las Mañanitas". The tablet changes an unsent line by a new line that replaces it, carrying the
courtesy as it was. The manager's proof signs the first line's id, so before #1838 the server
held the new version as unproven. Now a version that keeps the price carries the discount clean,
from the same tablet or another one, in any order of arrival; one that charges something else
(another count, dish, price or priced option: an older or modified tablet) is stored as sent and
flagged `identity_unverified`, never refused and never repriced. The rule is shared with the
tablet (`packages/api-contracts/vectors/discount_carry.json`,
`apps/app/src/local/discountCarry.vectors.test.ts`).
"""

import json
from dataclasses import replace
from decimal import Decimal as D
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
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
)

from tamal_contracts import pos as p
from tamal_contracts.catalog import Allergen
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.discount_carry import keeps_price

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[2] / "api-contracts" / "vectors" / "discount_carry.json").read_text(
        encoding="utf-8"
    )
)
CASES = VECTORS["cases"]
DEVICE1 = UUID(int=21)
CHECKED = replace(CTX, proof_keys=PROOF_KEYS, staff=STAFF, menu_item_ids=ITEMS)
ONE = replace(CHECKED, device_id=DEVICE0, pin_sessions=[pin_session(1, WAITER)])
"""The tablet that gave the courtesy: Ana's PIN session on it."""
OTHER = replace(
    CHECKED,
    device_id=DEVICE1,
    pin_sessions=[pin_session(2, WAITER, device_id=DEVICE1)],
)
"""Another tablet, where Ana opens the same table later."""


def shaped(n: int, shape: dict[str, Any], *, t: float = 0) -> p.OrderLine:
    """A line of the vectors' shape, its id `n`."""
    base = line(n, shape["price"], shape["qty"], t=t)
    approval = (
        p.LinePriceApproval(
            at=at(t),
            authorized_by=MANAGER,
            authorization_proof=authorization(MANAGER, "line_price", base.id, price=shape["price"]),
        )
        if shape["approved"]
        else None
    )
    return base.model_copy(
        update={
            "menu_item_id": UUID(int=shape["item"]),
            "sold_by_weight": shape["sold_by_weight"],
            "tax_rate": D(shape["tax_rate"]),
            "note": shape["note"],
            "seat": shape["seat"],
            "allergy": None
            if shape["allergy"] is None
            else p.LineAllergy(allergens=[Allergen(a) for a in shape["allergy"]]),
            "modifiers": [
                p.LineModifier(
                    group_id=UUID(int=50),
                    option_id=UUID(int=option),
                    name=f"Opción {option}",
                    price_delta=delta,
                    qty=times,
                )
                for option, delta, times in shape["modifiers"]
            ],
            "price_approval": approval,
        }
    )


def courtesy_on(target: p.OrderLine) -> p.Discount:
    """Ana's courtesy on `target`, with Marisol's PIN typed on the first tablet for that line."""
    given = p.Discount(
        kind=p.DiscountKind.courtesy,
        reason_code="cumpleanos",
        at=at(5),
        by=WAITER,
        authorized_by=MANAGER,
    )
    proof = authorization(MANAGER, "line_discount", target.id, t=5, allowed=given)
    return given.model_copy(update={"authorization_proof": proof})


def pair(case: dict[str, Any]) -> tuple[p.OrderLine, p.OrderLine]:
    """The line with the courtesy, and the version that replaces it carrying the courtesy."""
    before_shape = VECTORS["base"] | case["before"]
    first = shaped(1, before_shape)
    first = first.model_copy(update={"discount": courtesy_on(first)})
    second = shaped(2, before_shape | case["after"], t=10).model_copy(
        update={"replaces_line_id": first.id, "discount": first.discount}
    )
    return first, second


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_shared_rule_says_which_change_keeps_the_price(case: dict[str, Any]) -> None:
    first, second = pair(case)
    assert keeps_price(first, second) is case["keeps"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_a_change_that_keeps_the_price_carries_the_courtesy_clean(case: dict[str, Any]) -> None:
    """One tablet pushes the courtesy, then the change: clean when the price is kept; otherwise
    the new version's courtesy has no proof of its own and the order is held, as sent."""
    first, second = pair(case)
    given = merge_order(None, order([first]), ONE)
    assert given.document is not None
    assert SyncFlag.identity_unverified not in given.result.flags
    changed = merge_order(given.document, order([first, second], t=10), ONE)
    assert changed.result.outcome is not PushOutcome.rejected
    assert changed.document is not None
    assert (SyncFlag.identity_unverified in changed.result.flags) is not case["keeps"]
    # Stored as sent: the version counts and keeps the courtesy, never repriced or dropped.
    kept = {x.id: x for x in changed.document.lines}
    assert kept[second.id].discount == second.discount
    assert kept[first.id].superseded_by == second.id


def test_the_birthday_note_in_one_push_is_clean() -> None:
    """The courtesy and the note reach the server together (the tablet was offline)."""
    first, second = pair(CASES[0])
    merged = merge_order(None, order([first, second], t=10), ONE)
    assert merged.document is not None
    assert merged.result.flags == []
    assert merged.document.totals.total == 0
    assert [x.note for x in merged.document.lines if x.superseded_by is None] == [
        "Cantar Las Mañanitas"
    ]


def test_the_note_from_another_tablet_is_clean_and_both_orders_of_arrival_end_the_same() -> None:
    """Marisol's PIN was typed on the first tablet; Ana writes the note on another one. The
    server ends with the same order whichever push it gets first."""
    first, second = pair(CASES[0])
    one = order([first])
    other = order([first, second], t=10)
    a = merge_order(None, one, ONE)
    assert a.document is not None
    ab = merge_order(a.document, other, OTHER)
    assert ab.document is not None and ab.result.flags == []
    b = merge_order(None, other, OTHER)
    assert b.document is not None
    ba = merge_order(b.document, one, ONE)
    assert ba.document is not None

    def facts(o: p.Order) -> list[tuple[UUID, p.Discount | None, UUID | None, str | None]]:
        return sorted((x.id, x.discount, x.superseded_by, x.note) for x in o.lines)

    assert facts(ab.document) == facts(ba.document)
    assert ab.document.totals == ba.document.totals
    assert ab.document.totals.total == 0


def test_a_carried_courtesy_the_replaced_line_never_had_is_no_carry() -> None:
    """A modified tablet puts a courtesy on the new version of a line that had none: it still
    needs a manager's proof for that line."""
    first, second = pair(CASES[0])
    plain = first.model_copy(update={"discount": None})
    stored = merge_order(None, order([plain]), ONE)
    assert stored.document is not None
    pushed = merge_order(stored.document, order([plain, second], t=10), ONE)
    assert SyncFlag.identity_unverified in pushed.result.flags


def test_a_bigger_discount_on_the_new_version_is_no_carry() -> None:
    """The new version's discount must be the replaced line's own, not a larger one."""
    first, second = pair(CASES[0])
    stored = merge_order(None, order([first.model_copy(update={"discount": None})]), ONE)
    assert stored.document is not None
    five = p.Discount(
        kind=p.DiscountKind.percent,
        percent=D("5"),
        reason_code="promo",
        at=at(5),
        by=WAITER,
        authorized_by=MANAGER,
    )
    proven_five = five.model_copy(
        update={
            "authorization_proof": authorization(
                MANAGER, "line_discount", first.id, t=5, allowed=five
            )
        }
    )
    given = merge_order(
        stored.document, order([first.model_copy(update={"discount": proven_five})]), ONE
    )
    assert given.document is not None
    assert SyncFlag.identity_unverified not in given.result.flags
    pushed = merge_order(
        given.document,
        order([first.model_copy(update={"discount": proven_five}), second], t=10),
        ONE,
    )
    assert SyncFlag.identity_unverified in pushed.result.flags
