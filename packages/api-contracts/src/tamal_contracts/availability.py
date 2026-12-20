"""#1244 (proposed, v0.58.0): marking a dish sold out ("agotado", 86) from a POS device.

`MenuItem.is_available` is per location. Until v0.58 only the back office wrote it (`PATCH
/v1/menu/items/{id}`, `catalog.write`, an account session). A waiter who learns the avocado ran
out has no manager's laptop at hand, so a manager types their PIN on the tablet instead
(decision D4: the PIN every time, no new waiter permission): `PUT
/v1/pos/menu-items/{menu_item_id}/availability`.

The write is one fact with its own clock, like the facts of an order (section 5): the change with
the latest `changed_at` wins, whatever the order of arrival, so a tablet that was offline can
send its mark hours later and a conflicting "hay de nuevo" from another tablet is settled by the
clocks, not by who arrived last. The back office's own `PATCH` counts as a change at the
server's clock.
"""

from uuid import UUID

from pydantic import AwareDatetime, Field

from tamal_contracts.common import Model
from tamal_contracts.pos import Proof

SOLD_OUT_PROOF_SUBJECT = "item_sold_out"
"""The manager's PIN proof of a mark signs `tamal_contracts.pin.authorization_message(manager,
device, "item_sold_out", menu_item_id, changed_at)`: its own subject, so no other proof (a
void's, a discount's) marks a dish and no mark's proof does anything else."""
AVAILABLE_PROOF_SUBJECT = "item_available"
"""The same for undoing it ("Hay de nuevo"): a proof that marked a dish sold out cannot put it
back, nor the other way round, since the subject says which."""
AVAILABILITY_PROOF_SUBJECTS = (SOLD_OUT_PROOF_SUBJECT, AVAILABLE_PROOF_SUBJECT)


def proof_subject(is_available: bool) -> str:
    """The subject the proof of this change signs."""
    return AVAILABLE_PROOF_SUBJECT if is_available else SOLD_OUT_PROOF_SUBJECT


class ItemAvailabilityRequest(Model):
    """A manager's mark of one dish at the device's location. The manager types their PIN on the
    tablet that asks: `authorization_proof` signs `authorization_message(authorized_by, device,
    proof_subject(is_available), menu_item_id, changed_at)`. The person needs `pos.void`, as for
    every other thing a manager's PIN allows."""

    is_available: bool = Field(description="False: sold out ('agotado'). True: back ('hay').")
    changed_at: AwareDatetime = Field(
        description="When the PIN was typed, by the device's clock: the fact's own clock. The "
        "change with the latest one wins. At an equal "
        "clock, sold out wins. An instant ahead of the server's clock by more than the clock "
        "skew tolerance is refused (422), never moved, so a wrong tablet clock cannot pin a "
        "dish for good."
    )
    authorized_by: UUID
    authorization_proof: Proof


class ItemAvailability(Model):
    """What the server holds for the dish at the location after the request, which may not be
    what the request asked for: a later change already stood."""

    menu_item_id: UUID
    is_available: bool
    changed_at: AwareDatetime | None = Field(
        description="The clock of the change that stands; null when the back office set it "
        "before the server kept one (v0.58)."
    )
    applied: bool = Field(
        description="True: this request is the change that stands. False: a change with a "
        "later `changed_at` stands and this one was kept out; the tablet shows `is_available`."
    )
