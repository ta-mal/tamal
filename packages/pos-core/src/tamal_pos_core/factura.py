"""TM-2325 (proposed, recommended default "factura-unica", waiter loop r168): a factura asked for
a check is one request, whatever tablet asked and however many times.

1. Every tablet knows a check was asked for: the tablet that saves "Pide factura" also adds a bare
   `factura_requested` event to the order (`data` `{check_id}`; no RFC, no email: contract 5.16
   item 5). Events are added by id, so two tablets that both ask end the same in any order of
   arrival; the check was asked for from the earliest event that names it (set once), and
   nothing takes it back.
2. Caja lists each check once. The requests (with the personal data) still have their own route
   and table, each stored by its own id and never refused; `fold_requests` groups the pending
   ones by check (location, order, `check_id`): the earliest (`requested_at`, then id) is the row
   and its data wins; the repeats with the same data ride along and are marked done with it. A
   request whose data differs from the row's (another RFC or email, or another name, postal code
   or regime where both gave one) makes the row say "Datos distintos, revisa"; it is never
   closed with the row (nobody saw its data), so once the row is done it is the check's row. A
   request with the same data as one of its check already marked done is not pending: that
   factura was made.

Pure functions: the mock and the real API read the same rules. The rules never log, print or
raise with the data they compare.
"""

import datetime as dt
import re
from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind

__all__ = ["FacturaAsk", "FacturaRow", "factura_asked_at", "fold_requests", "same_data"]

_CANONICAL = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_SPACES = re.compile(r"\s+")


def factura_asked_at(order: Order) -> dict[UUID | None, dt.datetime]:
    """Each check of `order` a factura was asked for (None: the whole order) and when: the
    earliest `factura_requested` event that names it. An event whose `data.check_id` is neither
    null, left out nor an id in canonical form asks for nothing (it is kept, as every event)."""
    # TODO: #2336 flag a `factura_requested` event whose data holds more than `check_id`.
    asked: dict[UUID | None, dt.datetime] = {}
    for event in order.events:
        if event.kind is not OrderEventKind.factura_requested:
            continue
        raw = event.data.get("check_id")
        if raw is None:
            key: UUID | None = None
        elif isinstance(raw, str) and _CANONICAL.fullmatch(raw):
            key = UUID(raw)
        else:
            continue
        held = asked.get(key)
        if held is None or event.at < held:
            asked[key] = event.at
    return asked


@dataclass(frozen=True, slots=True)
class FacturaAsk:
    """A stored request as the fold reads it. The text fields are personal data: compared here,
    never shown by this module."""

    id: UUID
    location_id: UUID
    order_id: UUID
    check_id: UUID | None
    requested_at: dt.datetime
    rfc: str
    email: str
    name: str | None
    postal_code: str | None
    tax_regime: str | None
    done: bool

    def __repr__(self) -> str:  # never the personal data in a trace or an assertion message
        return f"FacturaAsk(id={self.id}, done={self.done})"


@dataclass(frozen=True, slots=True)
class FacturaRow:
    """One check's row in Caja: the request whose data wins and the ones that ride along."""

    lead: FacturaAsk
    repeats: tuple[FacturaAsk, ...]
    """The check's other pending requests with the row's own data (`same_data`), oldest first:
    marked done with the row. A pending request with other data is not one of them."""
    data_differs: bool
    """Some request of the check (pending, or already done) has data that is not the row's."""


def _plain(value: str | None) -> str | None:
    if value is None:
        return None
    clean = _SPACES.sub(" ", value).strip().casefold()
    return clean or None


def same_data(a: FacturaAsk, b: FacturaAsk) -> bool:
    """The same RFC and email (case and spaces aside), and no optional field that both gave and
    that differs: a guest who gave the name once and not again asked for the same factura."""
    if _SPACES.sub("", a.rfc).upper() != _SPACES.sub("", b.rfc).upper():
        return False
    if _plain(a.email) != _plain(b.email):
        return False
    for x, y in (
        (a.name, b.name),
        (a.postal_code, b.postal_code),
        (a.tax_regime, b.tax_regime),
    ):
        px, py = _plain(x), _plain(y)
        if px is not None and py is not None and px != py:
            return False
    return True


def _order_key(ask: FacturaAsk) -> tuple[dt.datetime, str]:
    return (ask.requested_at, str(ask.id))


def fold_requests(asks: Iterable[FacturaAsk]) -> list[FacturaRow]:
    """The pending rows of Caja, one per check, oldest row first. `asks` holds the requests of
    the checks to list: the pending ones and, to tell a factura already made, the done ones of
    the same checks. The same set in any order gives the same rows."""
    groups: dict[tuple[UUID, UUID, UUID | None], list[FacturaAsk]] = {}
    for ask in asks:
        groups.setdefault((ask.location_id, ask.order_id, ask.check_id), []).append(ask)
    rows: list[FacturaRow] = []
    for members in groups.values():
        made = [a for a in members if a.done]
        pending = sorted(
            (a for a in members if not a.done and not any(same_data(a, d) for d in made)),
            key=_order_key,
        )
        if not pending:
            continue
        lead = pending[0]
        rows.append(
            FacturaRow(
                lead=lead,
                # only a repeat of the row's own data closes with it: a request with other data
                # is never closed unseen, it is the check's row once this one is done
                repeats=tuple(a for a in pending[1:] if same_data(lead, a)),
                data_differs=any(not same_data(lead, other) for other in members),
            )
        )
    rows.sort(key=lambda row: _order_key(row.lead))
    return rows
