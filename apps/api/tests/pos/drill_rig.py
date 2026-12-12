"""TM-177: how the offline drill sends its pushes and what it compares them with.

`Reference` is the server as `tamal_pos_core.merge_push` alone makes it, with no database: the
documents every arrival order must end with. `Sender` sends a push to the real
`POST /v1/pos/sync/push` with the device's token, as the device sends it.
"""

import datetime as dt
import random
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

from drill_service import BACK, Push, Service
from fastapi.testclient import TestClient
from push_rig import Rig, at
from route_rig import Clock, auth

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResponse, PushResult
from tamal_pos_core import UNCHECKED, PushContext, StoredDocuments, merge_push

PUSH = "/v1/pos/sync/push"
OFFLINE = ("A1", "A2", "A3", "B1", "B2", "B3")

SCHEDULES = {
    "each_device_in_turn": OFFLINE,
    "newest_first_interleaved": ("B3", "A3", "B2", "A2", "B1", "A1"),
    "shuffled_with_retries": ("B2", "A1", "B3", "A3", "B1", "A2", "A1", "B2=", "A3", "B1"),
}
"""The order the offline pushes reach the server once the network is back. A name seen again is
a retry with a new `Idempotency-Key` (the device lost the answer); after a newer push of the same
device it is an old copy. A name with `=` is a replay with the key of its first attempt."""

FIXED_HEADER = {"location_id", "business_date", "folio", "opened_at", "opened_by", "device_id"}
FIXED_LINE = {
    "id", "menu_item_id", "name", "short_name", "qty", "price", "tax_rate", "modifiers", "note",
    "seat", "station_id", "replaces_line_id", "created_at", "created_by", "device_id",
}  # fmt: skip
"""What a line is (contract 03 section 5.1, "added, and never changed")."""


def shuffles(n: int, seed: int = 177) -> list[tuple[str, ...]]:
    """`n` more arrival orders: the six pushes shuffled, and three retries each placed after
    their first attempt."""
    rnd = random.Random(seed)
    found: list[tuple[str, ...]] = []
    for _ in range(n):
        order = rnd.sample(OFFLINE, len(OFFLINE))
        for retry in rnd.choices(OFFLINE, k=3):
            order.insert(rnd.randint(order.index(retry) + 1, len(order)), retry)
        found.append(tuple(order))
    return found


def comparable(doc: Any) -> Any:
    """A shift without what the server adds from its own clock (`received`, `recount`)."""
    if isinstance(doc, p.Shift):
        return doc.model_copy(update={"received": [], "recount": None})
    return doc


@dataclass
class Reference:
    location: UUID
    orders: dict[UUID, p.Order] = field(default_factory=dict)
    shifts: dict[UUID, p.Shift] = field(default_factory=dict)
    cash: dict[UUID, p.CashMovement] = field(default_factory=dict)
    sessions: dict[UUID, p.PinSession] = field(default_factory=dict)

    def push(self, push: Push) -> list[PushResult]:
        mine = {k: s for k, s in self.sessions.items() if s.device_id == push.device}
        stored = StoredDocuments(
            orders=dict(self.orders), shifts=dict(self.shifts), cash_movements=dict(self.cash),
            pin_sessions=mine,
        )  # fmt: skip
        ctx = PushContext(location_id=self.location, device_id=push.device, proof_keys=UNCHECKED)
        merged = merge_push(push.request(self.location, at(BACK)), stored, ctx)
        self.orders.update({o.id: o for o in merged.orders})
        self.shifts.update({s.id: s for s in merged.shifts})
        self.cash.update({m.id: m for m in merged.cash_movements})
        self.sessions.update({s.id: s for s in merged.pin_sessions})
        return merged.results

    def documents(self) -> tuple[dict[UUID, Any], ...]:
        shifts = {k: comparable(s) for k, s in self.shifts.items()}
        return self.orders, shifts, self.cash


def replayed(location: UUID, pushes: Mapping[str, Push], schedule: Iterable[str]) -> Reference:
    ref = Reference(location)
    for step in schedule:
        ref.push(pushes[step.rstrip("=")])
    return ref


@dataclass
class Sender:
    api: TestClient
    clock: Clock
    svc: Service
    keys: dict[str, str] = field(default_factory=dict)
    """Each push's `Idempotency-Key` on its first attempt."""
    answers: list[tuple[str, list[PushResult]]] = field(default_factory=list)

    def send(self, push: Push, when: dt.datetime, key: str) -> list[PushResult]:
        """One attempt, at `when` by the server's clock; the device's clock is a second behind."""
        self.clock.now = when
        request = push.request(self.svc.rig.here, when - dt.timedelta(seconds=1))
        token = self.svc.tablet(push.device).token
        answer = self.api.post(
            PUSH, json=request.model_dump(mode="json"),
            headers=auth(token, **{"Idempotency-Key": key}),
        )  # fmt: skip
        assert answer.status_code == 200, (push.name, answer.text)
        results = PushResponse.model_validate(answer.json()).results
        self.keys.setdefault(push.name, key)
        self.answers.append((push.name, results))
        return results

    def run(self, name: str, schedule: Sequence[str], pushes: Mapping[str, Push]) -> None:
        """The pushes in `schedule`'s order, 30 seconds apart from when the network is back. A
        replay answers what its first attempt answered."""
        for n, step in enumerate(schedule):
            push = pushes[step.rstrip("=")]
            replay = step.endswith("=")
            key = self.keys[push.name] if replay else f"drill-{name}-{n}"
            first = next(r for name, r in self.answers if name == push.name) if replay else None
            results = self.send(push, at(BACK) + dt.timedelta(seconds=30 * n), key)
            if replay:
                assert results == first, f"the replay of {push.name} answered something else"


def assert_nothing_rewritten(pushes: Iterable[Push], kept: Mapping[UUID, p.Order]) -> None:
    """Every line, payment and event any device pushed is in the order the server ends with,
    as it was written; a void or a `sent_at` any device pushed is still there."""
    for push in pushes:
        for sent in push.orders:
            order = kept[sent.id]
            header = order.model_dump(include=FIXED_HEADER)
            assert sent.model_dump(include=FIXED_HEADER) == header, (push.name, sent.id)
            lines = {x.id: x for x in order.lines}
            for line in sent.lines:
                have = lines[line.id]
                assert line.model_dump(include=FIXED_LINE) == have.model_dump(include=FIXED_LINE)
                assert line.void is None or have.void is not None, (push.name, line.id)
                assert line.sent_at is None or have.sent_at is not None, (push.name, line.id)
            payments = {x.id: x for x in order.payments}
            for pay in sent.payments:
                assert payments[pay.id].model_dump(exclude={"reversal"}) == pay.model_dump(
                    exclude={"reversal"}
                )
            events = {e.id: e for e in order.events}
            assert all(events[e.id] == e for e in sent.events), (push.name, sent.id)


def stored_rows(rig: Rig, orders: Sequence[UUID]) -> tuple[int, int, int]:
    """How many rows of the orders the server holds: (orders, lines, payments)."""
    ids = list(orders)
    return (
        rig.count("select count(*) from public.pos_order where id = any(%s)", ids),
        rig.count("select count(*) from public.pos_order_line where order_id = any(%s)", ids),
        rig.count("select count(*) from public.pos_payment where order_id = any(%s)", ids),
    )


def sales_facts(rig: Rig, orders: Sequence[UUID]) -> dict[str, tuple[int, int, int]]:
    """The orders' tickets in the sales facts by status: (tickets, total, tips)."""
    rows = rig.conn.execute(
        """select t.status::text, count(*), sum(t.total), sum(t.tip) from public.sale_ticket t
           join public.source s on s.id = t.source_id and s.kind = 'mermia_pos'
           where t.tenant_id = %s and t.external_id = any(%s) group by 1""",
        (rig.tenant, [str(o) for o in orders]),
    ).fetchall()
    rig.conn.rollback()
    return {str(r[0]): (int(r[1]), int(r[2]), int(r[3])) for r in rows}


def held(rig: Rig, orders: Sequence[UUID]) -> int:
    """How many of the orders the sales facts hold or miss (`public.pos_sales_gap`)."""
    return rig.count(
        "select count(*) from public.pos_sales_gap where tenant_id = %s and order_id = any(%s)",
        rig.tenant, list(orders),
    )  # fmt: skip
