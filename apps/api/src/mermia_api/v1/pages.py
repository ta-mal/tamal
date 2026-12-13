"""Lists (contract section 2): `{"items": [...], "next_cursor": "..."}`, `limit` at most 200.

Keyset pages over the row id (UUIDv7, so in creation order). A list route reads `limit + 1`
rows after `after(cursor)` and hands them to `page(...)`:

    rows = conn.execute("... where id > %s order by id limit %s", (after(cursor), limit + 1))
"""

import base64
import binascii
from collections.abc import Callable, Sequence
from typing import Annotated
from uuid import UUID

from fastapi import Query

from tamal_contracts.common import ErrorCode, ErrorDetail, Page

from .errors import ApiError

Limit = Annotated[int, Query(ge=1, le=200)]
CursorParam = Annotated[str | None, Query(description="`next_cursor` of the previous page.")]

_FIRST = UUID(int=0)


def after(cursor: str | None) -> UUID:
    """The id the page starts after. A cursor the server did not write answers 422."""
    if cursor is None:
        return _FIRST
    try:
        return UUID(bytes=base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except (binascii.Error, ValueError) as exc:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "The cursor is not one this API wrote.",
            "Revisa los datos e intenta de nuevo.",
            [ErrorDetail(field="cursor", message="unknown cursor")],
        ) from exc


def page[T](rows: Sequence[T], limit: int, id_of: Callable[[T], UUID]) -> Page[T]:
    """`rows` holds up to `limit + 1` rows: the extra one only says there is a next page."""
    items = list(rows[:limit])
    more = len(rows) > limit
    cursor = (
        base64.urlsafe_b64encode(id_of(items[-1]).bytes).rstrip(b"=").decode() if more else None
    )
    return Page[T](items=items, next_cursor=cursor)
