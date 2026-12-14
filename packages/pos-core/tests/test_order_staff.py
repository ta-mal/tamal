"""#312: `order_staff` names every person an order names, so "took part in the order" (the
back office's own-hold rule, `mermia_api.pos.sales_rules`) can't drift from the flags that hold
it: `unknown_staff` and `permission_missing` read the same list, and every act the PIN check
(`identity_unverified`) looks at is in it.

The guard is structural: an order with every staff field filled, each with its own id, is walked
as JSON. A new staff field in the contract (a `*_by` or `assigned_to` anywhere in the order) that
`order_staff` misses fails here.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID

from pos_documents import (
    at,
    discount,
    event,
    line,
    order,
    payment,
    reversal,
    uid,
    void,
)

from tamal_contracts import pos as p
from tamal_pos_core.flags import order_staff
from tamal_pos_core.identity import new_acts_of_order

STAFF_KEYS = ("by", "assigned_to")
"""A key names a person when it is one of these or ends in `_by`, except these: a line's
`superseded_by` is a line, and `changed_at` holds the clock of each field, not a person."""
NOT_STAFF = {("OrderLine", "superseded_by"), ("OrderChangedAt", "assigned_to")}


def _person(n: int) -> UUID:
    return uid(50, n)


def _full_order() -> p.Order:
    """An order in which each staff field of each part holds a different person."""
    first = line(1, 1000, by=_person(1)).model_copy(
        update={
            "void": void(5, by=_person(2), authorized_by=_person(3)),
            "discount": discount(by=_person(4), authorized_by=_person(5)),
        }
    )
    pay = payment(1, 500, t=10).model_copy(
        update={
            "created_by": _person(6),
            "tip_approval": p.TipApproval(
                authorized_by=_person(17), authorization_proof="A" * 42 + "A="
            ),
            "reversal": reversal(20, by=_person(7), authorized_by=_person(8)),
        }
    )
    return order(
        [
            first,
            line(2, 500, by=_person(9)).model_copy(
                update={
                    "price_approval": p.LinePriceApproval(
                        at=at(0), authorized_by=_person(16), authorization_proof="A" * 42 + "A="
                    )
                }
            ),
        ],
        payments=[pay],
        events=[event(1, "reopened", by=_person(10), authorized_by=_person(11))],
        opened_by=_person(12),
        assigned_to=_person(13),
        discount=discount(by=_person(14), authorized_by=_person(15)),
    )


def _staff_values(doc: Any) -> Iterator[UUID]:
    if isinstance(doc, dict):
        for key, value in doc.items():
            if key in ("superseded_by", "changed_at"):
                continue
            if (key in STAFF_KEYS or key.endswith("_by")) and isinstance(value, str):
                yield UUID(value)
            else:
                yield from _staff_values(value)
    elif isinstance(doc, list):
        for item in doc:
            yield from _staff_values(item)


def _staff_fields(schema: dict[str, Any]) -> set[tuple[str, str]]:
    """(model, field) of every staff-named field of the order's JSON Schema."""
    found: set[tuple[str, str]] = set()
    for name, model in schema.get("$defs", {}).items():
        for field in model.get("properties", {}):
            if field in STAFF_KEYS or field.endswith("_by"):
                found.add((name, field))
    for field in schema.get("properties", {}):
        if field in STAFF_KEYS or field.endswith("_by"):
            found.add(("Order", field))
    return found - NOT_STAFF


def test_order_staff_names_every_person_the_order_names() -> None:
    doc = _full_order()
    named = set(_staff_values(doc.model_dump(mode="json")))
    assert named == {_person(n) for n in range(1, 18)}  # the fixture fills every field
    assert {x for x in order_staff(doc) if x is not None} == named


def test_the_fixture_fills_every_staff_field_of_the_contract() -> None:
    """A new staff field in the order schema must be added to `_full_order` (and so be checked
    against `order_staff` above)."""
    assert _staff_fields(p.Order.model_json_schema()) == {
        ("Order", "opened_by"),
        ("Order", "assigned_to"),
        ("OrderLine", "created_by"),
        ("LinePriceApproval", "authorized_by"),
        ("LineVoid", "by"),
        ("LineVoid", "authorized_by"),
        ("Discount", "by"),
        ("Discount", "authorized_by"),
        ("Payment", "created_by"),
        ("TipApproval", "authorized_by"),
        ("PaymentReversal", "by"),
        ("PaymentReversal", "authorized_by"),
        ("OrderEvent", "by"),
        ("OrderEvent", "authorized_by"),
    }


def test_every_act_the_pin_check_reads_is_in_order_staff() -> None:
    doc = _full_order()
    staff = set(order_staff(doc))
    for act in new_acts_of_order(None, doc):
        assert act.by in staff
        assert act.authorized_by is None or act.authorized_by in staff
