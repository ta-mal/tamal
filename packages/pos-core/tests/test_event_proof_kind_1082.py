"""#1082 (proposed): a manager's proof of an order event signs the event's kind and the order.

A manager types a PIN to reopen a check. A modified tablet turns that reopen into a cancel (same
event id, same instant) and keeps the proof: it no longer checks, and the sale is stored and
flagged `identity_unverified`, never refused. The same goes for the proof of one order used on
another. An old tablet's proof (the message that signed no kind) is held the same way.
"""

from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    authorization,
    event,
    line,
    order,
    pin_session,
)

from tamal_contracts import pin
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

CHECKED = replace(
    CTX,
    device_id=DEVICE0,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    menu_item_ids=ITEMS,
    pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, CASHIER, t=0)],
)
KINDS = ["reopened", "cancelled"]


def flags_of(kind: str, proof: str | None, cycle: int | None = 0) -> list[SyncFlag]:
    """The flags of a push whose one event of `kind`, of `cycle` (#1090), carries `proof` as the
    manager's."""
    done = event(5, kind, t=9, by=WAITER, authorized_by=MANAGER, cycle=cycle).model_copy(
        update={"authorization_proof": proof}
    )
    document = order([line(1)], events=[done])
    merged = merge_order(None, document, CHECKED)
    assert merged.result.outcome is not PushOutcome.rejected
    return merged.result.flags


def proof_of(kind: str, order_id: UUID | None = None, cycle: int = 0) -> str:
    done = event(5, kind, t=9)
    return authorization(
        MANAGER,
        "event",
        done.id,
        t=9,
        event_kind=kind,
        order_id=order([line(1)]).id if order_id is None else order_id,
        cycle=cycle,
    )


@pytest.mark.parametrize("kind", KINDS)
def test_the_proof_of_the_same_kind_on_the_same_order_checks(kind: str) -> None:
    assert flags_of(kind, proof_of(kind)) == []


@pytest.mark.parametrize("signed,used", [("reopened", "cancelled"), ("cancelled", "reopened")])
def test_a_proof_of_one_kind_does_not_pass_for_another(signed: str, used: str) -> None:
    assert flags_of(used, proof_of(signed)) == [SyncFlag.identity_unverified]


def test_a_proof_of_one_order_does_not_pass_for_another() -> None:
    assert flags_of("cancelled", proof_of("cancelled", UUID(int=777))) == [
        SyncFlag.identity_unverified
    ]


@pytest.mark.parametrize("kind", KINDS)
def test_an_old_tablets_proof_is_held_never_refused(kind: str) -> None:
    done = event(5, kind, t=9)
    # What a tablet before #1082 signed: the message with no kind and no order.
    old = authorization(MANAGER, "event", done.id, t=9, v1=True)
    assert flags_of(kind, old) == [SyncFlag.identity_unverified]


# #1090 (proposed, v0.57.0): the proof signs the event's cycle too.


@pytest.mark.parametrize("kind", KINDS)
def test_a_proof_of_one_cycle_does_not_pass_for_another(kind: str) -> None:
    assert flags_of(kind, proof_of(kind, cycle=1), cycle=1) == []
    assert flags_of(kind, proof_of(kind, cycle=0), cycle=1) == [SyncFlag.identity_unverified]


@pytest.mark.parametrize("kind", KINDS)
def test_an_event_with_no_cycle_is_held_never_refused(kind: str) -> None:
    assert flags_of(kind, proof_of(kind), cycle=None) == [SyncFlag.identity_unverified]


@pytest.mark.parametrize("kind", KINDS)
def test_a_v2_proof_with_no_cycle_is_held_never_refused(kind: str) -> None:
    """What a tablet of v0.56 signed: the kind and the order, no cycle."""
    done = event(5, kind, t=9)
    parts = ["tamal/pin-authorization/v2", str(MANAGER), str(DEVICE0), "event", str(done.id)]
    parts += [str(pin.instant_ms(at(9))), kind, str(order([line(1)]).id)]
    old = pin.prove(PROOF_KEYS[MANAGER], "\n".join(parts).encode("ascii"))
    assert flags_of(kind, old) == [SyncFlag.identity_unverified]
