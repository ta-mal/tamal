"""Documents of folds as the tablet writes them since #1440 (copy ids made from each dish's
version and the bill it goes into, `data.copy_of` on the `merged_in` event), for the tests of
#1444 and #1445. Bills A, B, C of one table, opened 30 seconds apart."""

import hashlib
from dataclasses import replace
from typing import Any
from uuid import UUID

from pos_documents import CTX, STAFF, TABLE, at, event, line, order, uid, void

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.context import PushContext

KNOWS = replace(CTX, staff=STAFF)
A, B, C = uid(9, 1), uid(9, 2), uid(9, 3)


def stable(*parts: object) -> UUID:
    """`foldIds.ts` `stableId`: SHA-256 of the parts, as a version 5 UUID."""
    text = "tamal-join:" + ":".join(str(x) for x in parts)
    digest = bytearray(hashlib.sha256(text.encode()).digest()[:16])
    digest[6] = (digest[6] & 0x0F) | 0x50
    digest[8] = (digest[8] & 0x3F) | 0x80
    return UUID(bytes=bytes(digest))


def sent(n: int, t: float, qty: str = "1", **more: Any) -> p.OrderLine:
    return line(n, qty=qty, t=t, **more).model_copy(update={"sent_at": at(t + 1)})


def copy(
    of: p.OrderLine, into: UUID, t: float, *, version: UUID | None = None, **more: Any
) -> p.OrderLine:
    """The fold's copy of `of` (version `version`, by default `of` itself) on bill `into`."""
    fields: dict[str, Any] = {
        "id": stable("line", version or of.id, into),
        "created_at": at(t),
        "void": None,
        "replaces_line_id": None,
        "superseded_by": None,
    }
    return of.model_copy(update=fields | more)


def moved(of: p.OrderLine, t: float) -> p.OrderLine:
    return of.model_copy(update={"void": void(t).model_copy(update={"reason_code": "merged"})})


def carried(of: p.OrderLine, t: float, reason: str = "wrong_item") -> p.OrderLine:
    """#1444: a person's void a join carries onto the copy of the same version (by the person
    joining, nobody's authorization, not prepared)."""
    return of.model_copy(update={"void": void(t).model_copy(update={"reason_code": reason})})


def ev(n: int, kind: str, t: float, **data: Any) -> p.OrderEvent:
    automatic = {"automatic": True} if kind != "cancelled" else {}
    return event(n, kind, t=t).model_copy(update={"data": {**data, **automatic}})


def merged_in(n: int, t: float, source: UUID, copies: list[dict[str, Any]]) -> p.OrderEvent:
    entries = [{k: str(v) for k, v in entry.items()} for entry in copies]
    data: dict[str, Any] = {"from_order_id": str(source), "line_count": len(entries)}
    return ev(n, "merged_in", t, **data, **({"copy_of": entries} if entries else {}))


def entry(copy_id: UUID, dish: UUID, version: UUID, born: Any = None) -> dict[str, Any]:
    return {"copy": copy_id, "dish": dish, "line": version} | (
        {} if born is None else {"at": born.isoformat()}
    )


def bill(n: int, lines: list[p.OrderLine], events: list[p.OrderEvent], **header: Any) -> p.Order:
    return order(
        lines,
        id=header.pop("id"),
        folio=f"A-000{n}",
        table_id=TABLE,
        opened_at=at(30 * (n - 1)),
        events=events,
        **header,
    )


def gone(n: int, t: float, into: UUID) -> dict[str, Any]:
    """The header and events of a bill folded into `into` at `t`."""
    return {
        "merged_into_order_id": into,
        "status": p.OrderStatus.cancelled,
        "cancelled_at": at(t + 1),
    }


def out_events(n: int, t: float, into: UUID) -> list[p.OrderEvent]:
    return [
        ev(n, "merged_out", t, into_order_id=str(into)),
        ev(n + 1, "cancelled", t + 1, reason="merged", into_order_id=str(into), cycle=0),
    ]


def push(
    orders: list[p.Order], held: dict[UUID, p.Order] | None = None, ctx: PushContext = KNOWS
) -> tuple[dict[UUID, list[SyncFlag]], dict[UUID, p.Order]]:
    request = PushRequest(
        device_id=ctx.device_id, location_id=ctx.location_id, sent_at=at(900),
        orders=as_json(orders),
    )  # fmt: skip
    done = merge_push(request, StoredDocuments(orders=dict(held or {})), ctx)
    assert all(r.outcome is not PushOutcome.rejected for r in done.results)
    return {r.id: r.flags for r in done.results}, (held or {}) | {o.id: o for o in done.orders}


def live(doc: p.Order) -> list[p.OrderLine]:
    return [x for x in doc.lines if x.void is None and x.superseded_by is None]
