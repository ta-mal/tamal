"""The real Tamal API under `/v1` (docs/tamal/03-api-contract.md). One module per domain."""

import os

from fastapi import APIRouter

from . import (
    alerts,
    closed_shifts,
    core,
    costing,
    dashboard,
    device_admin,
    devices,
    factura_requests,
    files,
    finance,
    floor,
    ingredient_import,
    inventory,
    location_tablets,
    losses,
    menu,
    menu_categories,
    menu_modifier_groups,
    menu_reads,
    orders_shifts,
    pos_availability,
    pos_config,
    pos_push,
    pos_report,
    pos_sessions,
    pos_sync,
    pos_tables,
    purchase_orders,
    purchases,
    recipes,
    reorder,
    sales_report,
    sales_review,
    staff,
    staff_today,
    stock,
    stock_entries,
    suppliers,
    voids_report,
)

# At startup: a malformed POS setting or an ambiguous secret version stops the service here.
pos_config.check_environment(os.environ)

router = APIRouter(prefix="/v1")
router.include_router(core.router)
router.include_router(devices.router)  # TM-141: pairing by QR (Guillermo's, mounted here)
router.include_router(device_admin.router)  # TM-159: list and un-pair devices
router.include_router(pos_sync.router)
router.include_router(pos_push.router)  # its own router: a push is never answered 426
router.include_router(pos_availability.router)  # #1244: a manager's "agotado" from a tablet
router.include_router(pos_tables.router)  # #1923: a table held, or out of service (no 426)
router.include_router(factura_requests.device_router)  # #1904: a guest asks for a factura (no 426)
router.include_router(factura_requests.office_router)  # #1904: a manager reads them in Caja
router.include_router(pos_report.router)  # TM-176: a tablet's shift report (no 426 either)
router.include_router(pos_sessions.router)  # #590: a PIN session's back-office token (no 426)
router.include_router(orders_shifts.router)  # TM-176: the back office reads orders and shifts
router.include_router(closed_shifts.router)  # #2000: "Cortes anteriores", a corte read again
router.include_router(sales_review.router)  # #312: held sales and the Tamal start date
router.include_router(menu.router)  # #462 the marks, #463 the menu item writes
router.include_router(menu_reads.router)  # #463: the back office reads menu items
router.include_router(menu_categories.router)  # TM-154: menu categories
router.include_router(menu_modifier_groups.router)  # TM-155: modifier groups
router.include_router(floor.router)  # TM-156: floor areas, tables and prep stations
router.include_router(staff.router)  # TM-157: staff, roles and PINs
router.include_router(staff_today.router)  # #1736: who works today, for a manager's Caja
router.include_router(location_tablets.router)  # #1927: every tablet's sync, for a manager
router.include_router(inventory.router)  # TM-179: ingredients and storage areas
router.include_router(ingredient_import.router)  # TM-186: ingredients and recipes from a file
router.include_router(ingredient_import.upload)
router.include_router(recipes.router)  # TM-180: recipes and sub-recipes
router.include_router(stock.router)  # TM-181: stock on hand, the ledger and adjustments
router.include_router(stock_entries.router)  # TM-184: goods in, waste and quick counts
router.include_router(purchases.router)  # TM-202: purchases and a supplier's CFDI
router.include_router(purchases.upload)
router.include_router(purchase_orders.router)  # TM-2069: what was ordered and is still to come
router.include_router(suppliers.router)  # TM-2223: who sells the ingredients
router.include_router(reorder.router)  # TM-204: what to order from each supplier
router.include_router(costing.router)  # TM-188: what each dish costs
router.include_router(alerts.router)  # TM-212: what needs a look
router.include_router(dashboard.router)  # TM-1111: the owner's dashboard
router.include_router(losses.router)  # TM-210: the money lost
router.include_router(sales_report.router)  # #1757: a business day's sales by hour and waiter
router.include_router(voids_report.router)  # #1970: a business day's voids, who and who allowed
router.include_router(finance.router)  # TM-193: expense categories and expenses
router.include_router(files.router)  # TM-1116: a receipt photo, private, with short-lived links
