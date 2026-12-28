"""#1923 (proposed, "apartar-mesa"): a table's hold and service as `public.pos_table_mark` holds
them, read into the contract's models (contract section 5.15)."""

from collections.abc import Sequence
from typing import Any

from tamal_contracts.catalog import TableHold, TableService


def table_hold(row: Sequence[Any]) -> TableHold | None:
    """`held, held_for, hold_name, hold_changed_at, hold_by`; None: never held."""
    held, held_for, name, changed_at, by = row
    # TODO: #1939 a hold ends by itself at the business-day cutoff (#1938: a reservations book)
    if held is None or changed_at is None:
        return None
    return TableHold(held=held, held_for=held_for, name=name, changed_at=changed_at, by=by)


def table_service(row: Sequence[Any]) -> TableService | None:
    """`out_of_service, service_changed_at, service_by`; None: never marked."""
    out, changed_at, by = row
    if out is None or changed_at is None:
        return None
    return TableService(out_of_service=out, changed_at=changed_at, by=by)
