"""Tamal POS rules that need no database and no HTTP.

Today: how the server merges what POS devices push (docs/tamal/03-api-contract.md section 5).

    merge_push(request, stored, ctx)         one whole PushRequest
    check_push(request)                      each pushed document checked on its own
    merge_order(stored, pushed, ctx)         one document at a time
    merge_shift(stored, pushed, ctx)
    merge_cash_movement(stored, pushed, ctx, shift)

And the cash of a shift from its documents (`expected_cash_of`), which is what the snapshot of
a device that starts in the middle of a shift has to add up to.
"""

from tamal_pos_core.allergy import allergy_checked_at
from tamal_pos_core.combo_parts import part_of, part_stations, parts_of
from tamal_pos_core.context import (
    DEFAULT_CLOCK_SKEW_TOLERANCE,
    UNCHECKED,
    MenuPrices,
    PushContext,
    Unchecked,
    business_date,
)
from tamal_pos_core.kitchen_recall import (
    kitchen_ready_lines,
    kitchen_ready_parts,
    kitchen_ready_remakes,
    recalled_ready_events,
)
from tamal_pos_core.kitchen_tickets import ticket_lines
from tamal_pos_core.merge import (
    Merged,
    merge_cash_movement,
    merge_order,
    merge_pin_session,
    merge_shift,
)
from tamal_pos_core.push import CheckedPush, PushMerge, StoredDocuments, check_push, merge_push
from tamal_pos_core.remake_replaces import Replacements, replacements
from tamal_pos_core.served import served_at
from tamal_pos_core.server_facts import merge_server_facts, qr_shift_for
from tamal_pos_core.shift_values import values_of
from tamal_pos_core.shifts import (
    counted_payments_of,
    drawer_of,
    expected_cash_of,
    kitchen_voids,
    left_receipts,
    left_shifts,
    live_payments_of,
    orders_of_business_day,
    orders_of_open_shifts,
    orders_of_recent_days,
    payment_shifts,
    standing_count,
    standing_float,
)
from tamal_pos_core.table_allergy import (
    TableAllergy,
    TableAllergyCorrections,
    table_allergy,
    table_allergy_corrections,
)

__all__ = [
    "DEFAULT_CLOCK_SKEW_TOLERANCE",
    "UNCHECKED",
    "CheckedPush",
    "MenuPrices",
    "Merged",
    "PushContext",
    "PushMerge",
    "Replacements",
    "StoredDocuments",
    "TableAllergy",
    "TableAllergyCorrections",
    "Unchecked",
    "allergy_checked_at",
    "business_date",
    "check_push",
    "counted_payments_of",
    "drawer_of",
    "expected_cash_of",
    "kitchen_ready_lines",
    "kitchen_ready_parts",
    "kitchen_ready_remakes",
    "kitchen_voids",
    "left_receipts",
    "left_shifts",
    "live_payments_of",
    "merge_cash_movement",
    "merge_order",
    "merge_pin_session",
    "merge_push",
    "merge_server_facts",
    "merge_shift",
    "orders_of_business_day",
    "orders_of_open_shifts",
    "orders_of_recent_days",
    "part_of",
    "part_stations",
    "parts_of",
    "payment_shifts",
    "qr_shift_for",
    "recalled_ready_events",
    "replacements",
    "served_at",
    "standing_count",
    "standing_float",
    "table_allergy",
    "table_allergy_corrections",
    "ticket_lines",
    "values_of",
]
