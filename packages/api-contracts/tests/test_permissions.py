"""TM-149: the role and permission matrix, written out by hand.

ROLE_PERMISSIONS is the single source; this grid is its second copy on purpose, so giving or
taking a permission is a visible two-line change in review, never a side effect of a set
operation. Every role and every permission must appear here.
"""

from tamal_contracts.permissions import (
    PIN_SESSION_EXCLUDED_PERMISSIONS,
    ROLE_PERMISSIONS,
    Permission,
    Role,
    permissions_of,
    pin_session_permissions,
)

ROLES = ["owner", "admin", "manager", "cashier", "waiter", "kitchen", "support"]
GRID = """
pos.sell           x x x x x . .
pos.pay            x x x x . . .
pos.void           x x x . . . .
pos.discount       x x x . . . .
pos.reopen         x x x . . . .
pos.shift          x x x x . . .
pos.cash_movement  x x x x . . .
pos.kitchen        x x x x x x .
pos.sold_out       x x x . . x .
catalog.read       x x x x x x x
catalog.write      x x x . . . .
staff.manage       x x x . . . .
devices.manage     x x x . . . .
settings.manage    x x . . . . .
inventory.read     x x x . . x x
inventory.write    x x x . . . .
inventory.count    x x x . . x .
inventory.waste    x x x x . x .
purchasing.read    x x x . . . x
purchasing.write   x x x . . . .
costing.read       x x x . . . x
finance.read       x x . . . . .
finance.write      x x . . . . .
reports.read       x x x . . . x
sales.review       x x x . . . .
alerts.read        x x x . . . x
"""


def _grid() -> dict[tuple[str, str], bool]:
    cells: dict[tuple[str, str], bool] = {}
    for line in GRID.strip().splitlines():
        permission, *marks = line.split()
        assert len(marks) == len(ROLES), line
        for role, mark in zip(ROLES, marks, strict=True):
            cells[(role, permission)] = mark == "x"
    return cells


def test_the_grid_names_every_role_and_every_permission() -> None:
    grid = _grid()
    assert set(ROLES) == {r.value for r in Role}
    assert {p for _, p in grid} == {p.value for p in Permission}


def test_every_role_and_permission_pair_is_as_the_grid_says() -> None:
    grid = _grid()
    actual = {
        (role.value, p.value): p in ROLE_PERMISSIONS[role] for role in Role for p in Permission
    }
    assert actual == grid


def test_a_pin_session_never_reads_purchase_prices() -> None:
    """#648 (proposed): purchase lines carry what each ingredient was bought for and its price
    change in percent, so `purchasing.read` needs the person's own account, like `costing.read`
    (#643). The account keeps it."""
    assert Permission.purchasing_read in PIN_SESSION_EXCLUDED_PERMISSIONS
    for role in Role:
        assert Permission.purchasing_read not in pin_session_permissions(role), role
    for role in (Role.owner, Role.admin, Role.manager, Role.support):
        assert Permission.purchasing_read in permissions_of(role), role


def test_a_roles_permissions_are_listed_sorted() -> None:
    for role in Role:
        listed = permissions_of(role)
        assert listed == sorted(listed) == sorted(ROLE_PERMISSIONS[role])
