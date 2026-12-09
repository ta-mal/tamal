"""Roles and what each one may do: the single source for the API and for the app's navigation.

The app shows a module when the user holds one of its permissions; the API checks the same
list on every endpoint. A role's set is fixed in the MVP (no per-user overrides).
"""

from enum import StrEnum


class Role(StrEnum):
    owner = "owner"
    admin = "admin"
    manager = "manager"
    cashier = "cashier"
    waiter = "waiter"
    kitchen = "kitchen"
    support = "support"  # Tamal staff helping a restaurant: reads, never approves or sells


class Permission(StrEnum):
    # POS
    pos_sell = "pos.sell"  # open orders, add lines, send to the kitchen
    pos_pay = "pos.pay"  # take payments and close checks
    pos_void = "pos.void"  # void a sent line, cancel an order, reverse a payment
    pos_discount = "pos.discount"  # discounts and courtesies
    pos_reopen = "pos.reopen"  # reopen a closed order
    pos_shift = "pos.shift"  # open and close a cash shift
    pos_cash_movement = "pos.cash_movement"  # cash in, cash out, withdrawals, corrections
    # Back office
    catalog_read = "catalog.read"
    catalog_write = "catalog.write"  # menu, modifiers, floor, stations
    staff_manage = "staff.manage"
    devices_manage = "devices.manage"
    settings_manage = "settings.manage"
    inventory_read = "inventory.read"
    inventory_write = "inventory.write"  # ingredients, recipes, production, adjustments
    inventory_count = "inventory.count"
    inventory_waste = "inventory.waste"
    purchasing_read = "purchasing.read"
    purchasing_write = "purchasing.write"
    costing_read = "costing.read"
    finance_read = "finance.read"  # expenses, payroll, income statement, profit
    finance_write = "finance.write"
    reports_read = "reports.read"  # sales reports, orders, shifts
    # Clear a held sale, acknowledge a merged-away order, set the Tamal start date (5.9). The role
    # rule (`ownerdate`) still decides who of these may do which; this is the first gate.
    sales_review = "sales.review"
    alerts_read = "alerts.read"


_ALL = frozenset(Permission)
_P = Permission

ROLE_PERMISSIONS: dict[Role, frozenset[Permission]] = {
    Role.owner: _ALL,
    Role.admin: _ALL,
    # A manager runs the floor and the storeroom but does not see profit or change settings.
    Role.manager: _ALL - {_P.finance_read, _P.finance_write, _P.settings_manage},
    Role.cashier: frozenset(
        {
            _P.pos_sell,
            _P.pos_pay,
            _P.pos_shift,
            _P.pos_cash_movement,
            _P.catalog_read,
            _P.inventory_waste,
        }
    ),
    Role.waiter: frozenset({_P.pos_sell, _P.catalog_read}),
    Role.kitchen: frozenset(
        {_P.catalog_read, _P.inventory_read, _P.inventory_count, _P.inventory_waste}
    ),
    Role.support: frozenset(
        {
            _P.catalog_read,
            _P.inventory_read,
            _P.purchasing_read,
            _P.costing_read,
            _P.reports_read,
            _P.alerts_read,
        }
    ),
}


# What a person who entered with a PIN on a shared device may NOT do, whatever their role:
# change who can do what (people, PINs, devices, settings) or see the money of the business.
# Those need the person's own account. A PIN is 4 to 6 digits typed where others can watch.
PIN_SESSION_EXCLUDED_PERMISSIONS = frozenset(
    {
        _P.staff_manage,
        _P.devices_manage,
        _P.settings_manage,
        _P.finance_read,
        _P.finance_write,
        _P.sales_review,  # the database records an account user, and a PIN is typed in view
    }
)


def pin_session_permissions(role: Role) -> list[Permission]:
    """What a PIN session of this role may call: the role's permissions, less the excluded."""
    return sorted(ROLE_PERMISSIONS[role] - PIN_SESSION_EXCLUDED_PERMISSIONS)


def permissions_of(role: Role) -> list[Permission]:
    """Sorted, so answers and tests are stable."""
    return sorted(ROLE_PERMISSIONS[role])
