"""#1666 (proposed, recommended default "conteo-ciego"; design 08 section 6.2): the blind count.

At shift change the cashier counts the drawer without knowing what it should hold, so the count
is hers and not a copy of the screen. While a shift is open, what its drawer should hold (the
expected cash: Caja's "Efectivo en caja ahora", the close's "Debía haber", and the shift report
it is summed in) is shown only to someone who may reopen (`pos.reopen`: an owner, an admin or a
manager). Once the shift is counted (it has its `close`) the figure is no secret: the close
shows it beside what was counted.

The server answers by this rule (`GET /v1/pos/shifts/{id}/report` names nobody, so an open
shift's report is never a device's; `GET /v1/shifts/{id}` checks the caller's permissions) and
the tablet shows by it (`apps/app/src/local/blindCount.ts`); both test themselves against the
contract's cases (`packages/api-contracts/vectors/blind_count.json`).
"""

from collections.abc import Iterable
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import CashMovement, CashMovementKind
from tamal_pos_core.safe_drop import is_safe_drop

SEES_OPEN_DRAWER = Permission.pos_reopen
"""The permission that shows an open drawer's expected cash: whoever may reopen."""


def may_see_drawer_cash(permissions: Iterable[Permission | str], *, counted: bool) -> bool:
    """True when a holder of `permissions` may see what a shift's drawer should hold: always once
    the shift is counted (`counted`: it has its close), else only with `pos.reopen`. An empty
    list is nobody (a device's own token)."""
    if counted:
        return True
    return any(str(p) == SEES_OPEN_DRAWER.value for p in permissions)


def may_see_drop_amount(
    permissions: Iterable[Permission | str], *, counted: bool, own: bool
) -> bool:
    """#1669 (proposed, recommended default "retiro-contado"): True when a holder of
    `permissions` may see the amount of a drop to the safe in a shift's drawer. A drop of "all
    but the float" (only offered to who may see the drawer) tells what the drawer held, so a drop
    someone else made (`own` false) is shown by `may_see_drawer_cash`; her own drop she chose
    herself, so it tells her nothing and she always sees it. Its corrections follow it
    (`hidden_drop_amounts`). No server route lists cash movements to a POS person today: one that
    does must apply this rule."""
    return own or may_see_drawer_cash(permissions, counted=counted)


def hidden_drop_amounts(
    movements: Iterable[CashMovement],
    viewer: UUID | None,
    permissions: Iterable[Permission | str],
) -> set[UUID]:
    """The ids of an open drawer's movements whose amount `viewer` (None: nobody) may not see:
    each drop to the safe someone else made (`may_see_drop_amount`), and each correction of such
    a drop (its signed amount would give the drop's back). The app's `hiddenDropAmounts`."""
    held = list(permissions)
    ours = list(movements)
    hidden = {
        m.id
        for m in ours
        if is_safe_drop(m)
        and not may_see_drop_amount(held, counted=False, own=m.created_by == viewer)
    }
    return hidden | {
        m.id for m in ours if m.kind == CashMovementKind.correction and m.corrects_id in hidden
    }
