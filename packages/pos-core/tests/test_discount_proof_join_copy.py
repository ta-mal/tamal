"""#850: a joined dish is a new line, so a discount that goes with it needs a proof of its own.

A manager's proof of a line discount is bound to the line's id (contract 5.7). The tablet makes a
new proof for the copy when it joins an order; a copy that kept the old proof is stored and flagged
`identity_unverified` (never refused). This pins both sides of that rule on the server.
"""

from dataclasses import replace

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
OLD = line(1)
COPY = line(2)


def flags_of(copy_discount: p.Discount) -> list[SyncFlag]:
    document = order([COPY.model_copy(update={"discount": copy_discount})])
    merged = merge_order(None, document, CHECKED)
    assert merged.result.outcome is not PushOutcome.rejected
    return merged.result.flags


def test_a_copy_with_a_proof_made_for_the_copy_goes_through_clean() -> None:
    given = discount("10", authorized_by=MANAGER, by=WAITER)
    proof = authorization(MANAGER, "line_discount", COPY.id, allowed=given)
    assert flags_of(given.model_copy(update={"authorization_proof": proof})) == []


def test_a_copy_that_kept_the_proof_of_the_old_line_is_flagged_not_refused() -> None:
    given = discount("10", authorized_by=MANAGER, by=WAITER)
    old = authorization(MANAGER, "line_discount", OLD.id, allowed=given)
    flagged = flags_of(given.model_copy(update={"authorization_proof": old}))
    assert flagged == [SyncFlag.identity_unverified]
