"""TM-2264 (proposed, recommended default "recuento-marcado", blind loop r152): the contract says
how a sole manager's own recount travels. A refused one comes back `rejected` with code
`needs_second_manager` (never a sale: nothing of the shift was stored), and the shared recount
vectors name the closer who may reopen allowing her own as `self_approved`, for the server and the
tablet alike."""

import json
from pathlib import Path
from uuid import uuid4

from tamal_contracts.permissions import Role
from tamal_contracts.sync import PushEntity, PushOutcome, PushRejection, PushResult

VECTORS = Path(__file__).resolve().parents[1] / "vectors" / "recount_pin.json"


def test_a_refused_self_recount_has_its_own_code() -> None:
    result = PushResult(
        entity=PushEntity.shift,
        id=uuid4(),
        outcome=PushOutcome.rejected,
        code=PushRejection.needs_second_manager,
        message="the closer allowed her own recount",
    )
    back = PushResult.model_validate_json(result.model_dump_json())
    assert back.code is PushRejection.needs_second_manager
    assert json.loads(result.model_dump_json())["code"] == "needs_second_manager"


def test_the_vectors_say_who_may_allow_her_own_recount() -> None:
    cases = json.loads(VECTORS.read_text())["cases"]
    own = {
        c["role"]: c["approval"]
        for c in cases
        if c["is_closer"] and c["approver"] is not None and c["approver"]["is_closer"]
    }
    reopen = {Role.owner.value, Role.admin.value, Role.manager.value}
    assert own == {
        role.value: "self_approved" if role in reopen else "not_allowed" for role in Role
    }
