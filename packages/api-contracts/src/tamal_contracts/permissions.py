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
    # Since v0.80.0 (TM-1441, proposed): see the Cocina screen and tap "Listo" / "Deshacer" on a
    # ticket (a `kitchen_ready` event). Nothing else: no orders, payments, voids or drawer.
    pos_kitchen = "pos.kitchen"
    # Since v0.145.0 (#1664, proposed, recommended default "cocina-agota"): mark a dish sold out
    # ("agotado") and back at the device's location with no manager's PIN, in one's own PIN
    # session (Cocina's "Agotar"); and the permission a manager's PIN needs for the same mark.
    pos_sold_out = "pos.sold_out"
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
            _P.pos_kitchen,
            _P.catalog_read,
            _P.inventory_waste,
        }
    ),
    Role.waiter: frozenset({_P.pos_sell, _P.pos_kitchen, _P.catalog_read}),
    # A cook signs in with their own PIN and sees the Cocina screen (TM-1441): `pos.kitchen`,
    # and no `pos.sell`, so a cook's PIN never takes an order. #1664: the cook knows first when a
    # dish runs out, so `pos.sold_out` marks it from Cocina. Waiters and cashiers still need a
    # manager's PIN for that (decision D4).
    Role.kitchen: frozenset(
        {
            _P.pos_kitchen,
            _P.pos_sold_out,
            _P.catalog_read,
            _P.inventory_read,
            _P.inventory_count,
            _P.inventory_waste,
        }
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
        # #643 (proposed): what each dish costs and earns. A PIN session's token lasts 10 minutes
        # on a shared tablet, so whoever stands there could read the margins.
        _P.costing_read,
        # #648 (proposed): purchases carry what each ingredient was bought for, and a price
        # change in percent. The same tablet, the same 10 minutes.
        # #659 (proposed): the database also keeps a count's expected cost (costing.read) and
        # every alert but low_stock (alerts.read and costing.read) from a PIN session.
        # TODO: #1010 the food cost in daily_location_metrics (reports.read): nothing writes or
        # reads it yet; the route that first does gates that column on costing.read.
        _P.purchasing_read,
    }
)


# #593 (proposed): a PIN session token reads (contract section 5.7): outside `/v1/pos/*` every
# write answers `403`. These are the back-office permissions whose only use there is a write, so a
# PIN session's list leaves them out too and the app shows no edit button that would answer `403`.
# Unlike the excluded ones, the database does not hold them back: its writers already refuse a
# session without an account (`app.api_caller`). The POS permissions stay: the device does those
# through `/v1/pos/*` with its own token. `inventory.count` stays too: it also opens the counts'
# reads (`GET /v1/inventory/counts`); only entering a count needs an account.
PIN_SESSION_HELD_WRITES = frozenset(
    {
        _P.catalog_write,
        _P.inventory_write,
        _P.inventory_waste,
        _P.purchasing_write,
    }
)


PIN_SESSION_WRITES = frozenset({("PUT", "/v1/locations/{id}/dollar-rate")})
"""TM-2105 (proposed): the writes outside `/v1/pos/*` a PIN session token makes all the same
(method, path as the contract writes it): a manager setting today's US dollar rate from Caja. The
route checks its permission (`pos.reopen`) itself."""


def pin_session_permissions(role: Role) -> list[Permission]:
    """What a PIN session of this role may call: the role's permissions, less the excluded and
    the back-office writes it does not make."""
    held = PIN_SESSION_EXCLUDED_PERMISSIONS | PIN_SESSION_HELD_WRITES
    return sorted(ROLE_PERMISSIONS[role] - held)


def permissions_of(role: Role) -> list[Permission]:
    """Sorted, so answers and tests are stable."""
    return sorted(ROLE_PERMISSIONS[role])
