"""Stray payments (#292): the live payments of a location's orders of a shift's business date that
name no shift of the location. In no number of a shift report.

A report lists at most `SHIFT_REPORT_LIST_MAX` of them, the biggest (`amount` + `tip`) first, then
the earliest (#384). A device sets every amount, so a faulty or stolen tablet can push big fake
strays for free and push a real one out of that list. `stray_payments_page` (#416, since v0.26)
lists them all, page by page, in that same order (biggest first, then the earliest `created_at`,
then the payment id): its first page of 50 is the report's 50, and the next pages hold the ones the
report left out. A page starts after a cursor that is the last row's place in that order
(keyset), so a stray that arrives between two reads never repeats a row; one that ranks before
the cursor is on a fresh first page.
"""

import base64
import binascii
import datetime as dt
from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.pos import Order, Payment, Shift, StrayPayment


@dataclass(frozen=True, slots=True)
class StrayKey:
    """A stray's place in the page order: the biggest `size` (`amount` + `tip`) first, then the
    earliest `at` (`created_at`), then the lowest `payment_id`."""

    size: int
    at: dt.datetime
    payment_id: UUID

    def rank(self) -> tuple[int, dt.datetime, UUID]:
        return (-self.size, self.at, self.payment_id)


def _found(shift: Shift, orders: Iterable[Order], known: set[UUID]) -> list[tuple[Payment, Order]]:
    """The shift's strays with their orders, by `created_at`, then the payment id: the report's
    own order (`ShiftReport.stray_payments`)."""
    found = [
        (pay, order)
        for order in orders
        if order.location_id == shift.location_id and order.business_date == shift.business_date
        for pay in order.payments
        if pay.reversal is None and pay.shift_id not in known
    ]
    found.sort(key=lambda found_one: (found_one[0].created_at, found_one[0].id))
    return found


def _row(pay: Payment, order: Order) -> StrayPayment:
    return StrayPayment(
        order_id=order.id, folio=order.folio, payment_id=pay.id, method=pay.method,
        amount=pay.amount, tip=pay.tip, shift_id=pay.shift_id,
    )  # fmt: skip


def stray_payments(shift: Shift, orders: Iterable[Order], known: set[UUID]) -> list[StrayPayment]:
    """Every stray of `shift`, by `created_at`: `known` holds the ids of the location's shifts the
    caller holds (a payment into any other shift is a stray)."""
    return [_row(pay, order) for pay, order in _found(shift, orders, known)]


def known_shifts(shift: Shift, shifts: Iterable[Shift]) -> set[UUID]:
    """The ids of `shift` and of the shifts of its location among `shifts`, as the report reads
    them (`shift_report`'s `shifts`)."""
    return {s.id for s in shifts if s.location_id == shift.location_id} | {shift.id}


def stray_payments_page(
    shift: Shift,
    orders: Iterable[Order],
    *,
    shifts: Iterable[Shift],
    after: StrayKey | None,
    limit: int,
) -> tuple[list[StrayPayment], StrayKey | None]:
    """At most `limit` strays of `shift` after `after` (from the first when None), biggest first
    (the order above), and the place of the last one when there are more, else None. `orders` and
    `shifts` are what `shift_report` takes: the same strays."""
    if limit < 1:
        raise ValueError("limit must be at least 1")
    keyed = [
        (StrayKey(size=pay.amount + pay.tip, at=pay.created_at, payment_id=pay.id), pay, order)
        for pay, order in _found(shift, orders, known_shifts(shift, shifts))
    ]
    keyed.sort(key=lambda k: k[0].rank())
    if after is not None:
        start = after.rank()
        keyed = [k for k in keyed if k[0].rank() > start]
    page = keyed[:limit]
    more = len(keyed) > limit
    return [_row(pay, order) for _, pay, order in page], (page[-1][0] if more else None)


_SEP = "|"
MAX_CURSOR = 200
"""The longest cursor `decode_stray_cursor` reads (one the server writes is about 110)."""


def encode_stray_cursor(key: StrayKey) -> str:
    """The opaque cursor of a stray's place (base64url, no padding)."""
    text = _SEP.join((str(key.size), key.at.isoformat(), str(key.payment_id)))
    return base64.urlsafe_b64encode(text.encode()).rstrip(b"=").decode()


def decode_stray_cursor(cursor: str) -> StrayKey:
    """The place a cursor of `encode_stray_cursor` names. A malformed one raises `ValueError`:
    too long, not base64url, not three parts, a size outside 0 to `2 * MAX_CENTS` (what an
    `amount` and a `tip` can add up to, inside a Postgres bigint), a time with no zone. The
    cursor is not signed: a well-formed one the server did not write only moves where the page
    starts among the caller's own rows."""
    if len(cursor) > MAX_CURSOR:
        raise ValueError("not a stray payments cursor")
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        size, at, payment_id = raw.split(_SEP)
        key = StrayKey(
            size=int(size), at=dt.datetime.fromisoformat(at), payment_id=UUID(payment_id)
        )
    except (binascii.Error, UnicodeDecodeError, ValueError) as exc:
        raise ValueError("not a stray payments cursor") from exc
    if not 0 <= key.size <= 2 * MAX_CENTS or key.at.utcoffset() is None:
        raise ValueError("not a stray payments cursor")
    return key
