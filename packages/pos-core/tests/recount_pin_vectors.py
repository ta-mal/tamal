"""Builds `packages/api-contracts/vectors/recount_pin.json`: who must allow a new count of a closed
drawer, and whose PIN does (#175, proposed, "recontar-pin"), for every implementation.

    uv run python packages/pos-core/tests/recount_pin_vectors.py

Each case is a recount by a person of one role, who closed the shift or not, and the person
named as allowing it (none, the closer, or another person of one role). `approval` is what the
server's `tamal_pos_core.recount_pin.recount_approval` answers; the tablet
(`apps/app/src/local/recountPin.ts`) must answer the same, so it asks for the PIN exactly when the
server needs it and offers only the people whose PIN the server takes.
"""

import datetime as dt
import json
from pathlib import Path
from typing import Any
from uuid import UUID

from tamal_contracts import pos as p
from tamal_contracts.permissions import Role, pin_session_permissions
from tamal_pos_core.recount_pin import needs_manager, recount_approval

TARGET = Path(__file__).resolve().parents[2] / "api-contracts" / "vectors" / "recount_pin.json"
CLOSER, OTHER, APPROVER = UUID(int=1), UUID(int=2), UUID(int=3)
AT = dt.datetime(2026, 12, 26, 21, 0, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
ABOUT = (
    "Contract 03 section 5.1 rule 6, the recount PIN (#175, proposed, recommended default "
    '"recontar-pin"; design 08 section 6.2). The person who closed a shift saw the expected cash '
    "and the difference, so their new count stands only when someone else who may reopen "
    "(`pos.reopen`) allowed it with their PIN; a manager counting their own shift is its closer "
    "too. A recount by anyone else is judged as before (`approval` `not_needed`). `permissions` "
    "are what a PIN session of the role holds (`pin_session_permissions`). `approver` null: "
    "nobody named; `is_closer`: the closer named themselves (TM-2264, proposed, "
    '"recuento-marcado": `self_approved` when the closer may reopen; it stands only when no '
    "other active person of the location with a PIN may reopen, which the server checks from its "
    "own staff records as it arrives and refuses the recount otherwise). The server "
    "(`tamal_pos_core.recount_pin.recount_approval`) and the tablet "
    "(`apps/app/src/local/recountPin.ts`) answer every case alike. Written by "
    "packages/pos-core/tests/recount_pin_vectors.py."
)


def _permissions(role: Role) -> list[str]:
    return [permission.value for permission in pin_session_permissions(role)]


def _case(role: Role, is_closer: bool, approver: tuple[Role, bool] | None) -> dict[str, Any]:
    by = CLOSER if is_closer else OTHER
    staff = {by: pin_session_permissions(role)}
    named: UUID | None = None
    if approver is not None:
        approver_role, approver_is_closer = approver
        named = CLOSER if approver_is_closer else APPROVER
        staff[named] = pin_session_permissions(approver_role)
    close = p.ShiftClose(
        at=AT,
        by=by,
        counted_cash=0,
        expected_cash=0,
        difference=0,
        recount_reason="Conté otra vez",
        authorized_by=named,
    )
    return {
        "role": role.value,
        "permissions": _permissions(role),
        "is_closer": is_closer,
        "approver": None
        if approver is None
        else {
            "role": approver[0].value,
            "permissions": _permissions(approver[0]),
            "is_closer": approver[1],
        },
        "needs_manager": needs_manager(by, CLOSER),
        "approval": recount_approval(close, CLOSER, staff).value,
    }


def cases() -> list[dict[str, Any]]:
    found = []
    for role in Role:
        found.append(_case(role, True, None))
        found.append(_case(role, True, (role, True)))  # the closer allows their own
        found.extend(_case(role, True, (other, False)) for other in Role)
        found.append(_case(role, False, None))
        found.append(_case(role, False, (Role.manager, False)))
    return found


def document() -> dict[str, Any]:
    return {"about": ABOUT, "cases": cases()}


if __name__ == "__main__":
    TARGET.write_text(json.dumps(document(), indent=1, ensure_ascii=False) + "\n")
    print(f"wrote {TARGET}")
