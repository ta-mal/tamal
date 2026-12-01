"""Tamal POS rules that need no database and no HTTP.

Today: how the server merges what POS devices push (docs/tamal/03-api-contract.md section 5).

    merge_push(request, stored, ctx)         one whole PushRequest
    merge_order(stored, pushed, ctx)         one document at a time
    merge_shift(stored, pushed, ctx)
    merge_cash_movement(stored, pushed, ctx, shift)
"""

from tamal_pos_core.context import DEFAULT_CLOCK_SKEW_TOLERANCE, PushContext, business_date
from tamal_pos_core.merge import Merged, merge_cash_movement, merge_order, merge_shift
from tamal_pos_core.push import PushMerge, StoredDocuments, merge_push

__all__ = [
    "DEFAULT_CLOCK_SKEW_TOLERANCE",
    "Merged",
    "PushContext",
    "PushMerge",
    "StoredDocuments",
    "business_date",
    "merge_cash_movement",
    "merge_order",
    "merge_push",
    "merge_shift",
]
