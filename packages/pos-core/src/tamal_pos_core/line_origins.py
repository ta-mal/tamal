"""#1621 (proposed, recommended default, waiter loop r14): which table each dish of a joined bill
came from, read from the facts a join already stores (contract 5.3 rule 17), so nothing new is
written or synced and an old join reads the same:

- a copy a join added is named in its `merged_in` event's `copy_of` (`{copy, dish, ...}`), and the
  event names the bill it came from (`from_order_id`). The dish comes from the table of the bill
  it was first rung on: when that bill holds the dish as a copy too (a chained join), the rule
  follows it on, bill by bill. A bill not in `bills` reads as "another table".
- a dish rung on the bill itself before the first join of another table comes from the table the
  bill was on at that join (its `table_changed` events say which).
- a dish rung on the bill after that join is shared by the joined tables.
- a changed dish (`replaces_line_id`) keeps the origin of the dish it changed.

A fold of two bills of one table (#1259) joins no other table: its copies come from the bill's own
table, and a bill only folded shows no origins; nor does a join whose bill is not in `bills` (it
could be a fold). The tablet's twin is `apps/app/src/local/lineOrigins.ts`; both read the vectors
in `packages/pos-core/tests/vectors/line_origins.json`. Instants compare in whole microseconds,
ids in their canonical form, as the tablet reads them."""

import datetime as dt
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Literal
from uuid import UUID

from tamal_contracts.money import counts
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderLine
from tamal_pos_core.copy_of import canonical_id

MAX_JOIN_DEPTH = 20
"""How many bills a chain of joins is followed through, at most (`MAX_JOIN_DEPTH` on the tablet)."""

_EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)
_US = dt.timedelta(microseconds=1)


@dataclass(frozen=True, slots=True)
class Origin:
    """A table a dish came from. `table` None: a bill not in sight ("Otra mesa")."""

    table: UUID | None
    label: str | None

    @property
    def key(self) -> str:
        return "?" if self.table is None else str(self.table)


SHARED: Literal["shared"] = "shared"
LineOrigin = Origin | Literal["shared"]
UNKNOWN = Origin(table=None, label=None)


@dataclass(frozen=True, slots=True)
class Origins:
    joined_at: int | None
    """The instant (µs since 1970) of the first join of another table; None: it joined none."""
    by_line: dict[UUID, LineOrigin] = field(default_factory=dict)
    tables: list[Origin] = field(default_factory=list)
    """The tables the bill's dishes came from: its own first, then each by its first join."""


@dataclass(frozen=True, slots=True)
class _Mark:
    at: int
    source: UUID
    copies: dict[UUID, UUID]
    legacy: bool


def _us(at: dt.datetime) -> int:
    return (at - _EPOCH) // _US


def _text(value: object) -> str | None:
    return value if isinstance(value, str) and value.strip() else None


def _ordered(events: list[OrderEvent], kind: OrderEventKind) -> list[OrderEvent]:
    return sorted((e for e in events if e.kind is kind), key=lambda e: (_us(e.at), str(e.id)))


def _marks(bill: Order) -> list[_Mark]:
    found: list[_Mark] = []
    for event in _ordered(bill.events, OrderEventKind.merged_in):
        source = canonical_id(event.data.get("from_order_id"))
        if source is None:
            continue
        entries = event.data.get("copy_of")
        copies: dict[UUID, UUID] = {}
        for entry in entries if isinstance(entries, list) else []:
            if not isinstance(entry, dict):
                continue
            copy, dish = canonical_id(entry.get("copy")), canonical_id(entry.get("dish"))
            if copy is not None and dish is not None and copy not in copies:
                copies[copy] = dish
        found.append(_Mark(_us(event.at), source, copies, not isinstance(entries, list)))
    return found


def _side(event: OrderEvent, prefix: str) -> Origin:
    table = canonical_id(event.data.get(f"{prefix}_table_id"))
    return (
        UNKNOWN if table is None else Origin(table, _text(event.data.get(f"{prefix}_table_label")))
    )


def _table_at(bill: Order, at: int | None, moves: list[OrderEvent] | None = None) -> Origin:
    """The table `bill` was on at instant `at` (None: now), from its `table_changed` events
    (`moves`, oldest first, when the caller already sorted them)."""
    if at is not None:
        if moves is None:
            moves = _ordered(bill.events, OrderEventKind.table_changed)
        if moves:
            before = [m for m in moves if _us(m.at) <= at]
            return _side(before[-1], "to") if before else _side(moves[0], "from")
    if bill.table_id is None:
        return UNKNOWN
    return Origin(bill.table_id, _text(bill.table_label))


def table_when(bill: Order, at: dt.datetime) -> UUID | None:
    """#1693 (#1643's first half): the table `bill` was on at instant `at`, from its
    `table_changed` events (a seated bar tab's has no `from_*` table, its "Deshacer" no `to_*`);
    None: no table then. With no move, the table it has. The app's `tableWhen`."""
    return _table_at(bill, _us(at)).table


def _sources(bill: Order) -> dict[UUID, UUID]:
    """The bill each dish copied into `bill` came from: its oldest join that carries it."""
    found: dict[UUID, UUID] = {}
    for mark in _marks(bill):
        for dish in mark.copies.values():
            found.setdefault(dish, mark.source)
    return found


def _dish_origin(
    bills: Mapping[UUID, Order],
    bill_id: UUID,
    dish: UUID,
    depth: int,
    sources: dict[UUID, dict[UUID, UUID]],
) -> Origin:
    bill = bills.get(bill_id)
    if bill is None:
        return UNKNOWN
    if depth < MAX_JOIN_DEPTH:
        # Each bill's joins are read once per call (`sources`), however many dishes it carries.
        if bill_id not in sources:
            sources[bill_id] = _sources(bill)
        source = sources[bill_id].get(dish)
        if source is not None:
            return _dish_origin(bills, source, dish, depth + 1, sources)
    # The bill is gone with its join: the table it had then is the one it has now.
    # TODO: #1630 read the source's own origins at its join (its shared dishes, a move before).
    return _table_at(bill, None)


def _root(line: OrderLine, by_id: Mapping[UUID, OrderLine]) -> OrderLine:
    seen: set[UUID] = set()
    at = line
    while True:
        seen.add(at.id)
        before = None if at.replaces_line_id is None else by_id.get(at.replaces_line_id)
        if before is None or before.id in seen:
            return at
        at = before


def line_origins(order: Order, bills: Mapping[UUID, Order]) -> Origins:
    """The origins of `order`'s dishes; `bills` holds the other bills in sight, by id."""
    by_id = {x.id: x for x in order.lines}
    copied: dict[UUID, Origin] = {}
    # Copies from the bill's own table at their join (a fold, #1259): the bill's own dishes,
    # whatever table it moved to since, and even when the fold came after the join (an offline
    # tablet's bill of the table, rung before it); they read as its home table. A fold of what
    # the joined party asked for after a move to another table reads home too (#1630).
    folded: set[UUID] = set()
    joined_at: int | None = None
    sources: dict[UUID, dict[UUID, UUID]] = {}
    moves = _ordered(order.events, OrderEventKind.table_changed)
    for mark in _marks(order):
        own = _table_at(order, mark.at, moves)
        taken: dict[UUID, Origin] = {}
        for copy, dish in mark.copies.items():
            if copy in by_id and copy not in copied and copy not in taken:
                taken[copy] = _dish_origin(bills, mark.source, dish, 1, sources)
        if mark.legacy:
            # A join from before `copy_of` (#1440): its copies are the lines born at its instant.
            source = bills.get(mark.source)
            origin = UNKNOWN if source is None else _table_at(source, None)
            for x in order.lines:
                if x.id not in copied and x.id not in taken and _us(x.created_at) == mark.at:
                    taken[x.id] = origin
        found = list(taken.values())
        for copy, origin in taken.items():
            copied[copy] = origin
            if origin.table is not None and origin.key == own.key:
                folded.add(copy)
        # A bill not in sight proves no other table: it may be a fold of this one.
        if joined_at is None and any(o.table is not None and o.key != own.key for o in found):
            joined_at = mark.at
    home = _table_at(order, joined_at, moves)
    by_line: dict[UUID, LineOrigin] = {}
    for x in order.lines:
        root = _root(x, by_id)
        known = copied.get(root.id)
        if root.id in folded:
            by_line[x.id] = home
        elif known is not None:
            by_line[x.id] = known
        elif joined_at is not None and _us(root.created_at) >= joined_at:
            by_line[x.id] = SHARED
        else:
            by_line[x.id] = home
    tables = [home]
    if joined_at is not None:
        for copy, origin in copied.items():
            if copy not in folded and all(t.key != origin.key for t in tables):
                tables.append(origin)
    return Origins(joined_at=joined_at, by_line=by_line, tables=tables)


MAX_CHECKS = 20
"""The most checks a split makes (`splitDocs.ts` `MAX_CHECKS`)."""


@dataclass(frozen=True, slots=True)
class OriginSplit:
    count: int
    placement: dict[UUID, int]
    """The check number (1..count) of every dish that counts; a shared dish's home is check 1."""
    shared: list[UUID]
    """The dishes added after the join, in the bill's order: every check shares them."""
    names: list[Origin]
    """The table of each check, by number."""
    shares: dict[UUID, list[int]]
    """#1625: every check number (1..count) for each dish in `shared`, saved as its
    `share_check_ids`, so the checks pay it in equal parts (money rule 9)."""


def origin_split(order: Order, bills: Mapping[UUID, Order]) -> OriginSplit | None:
    """#1621 "Por mesa de origen": one check per table whose dishes still count, in the order of
    `Origins.tables` (the bill's own table first), each dish on its table's check and the dishes
    added after the join (`shared`) shared by every check in equal parts (#1625, #1618's shared
    dish: the first check by number takes the leftover centavos), their own check the first. None
    when the bill joined no other table, or fewer than two tables (or more than `MAX_CHECKS`)
    still have a dish."""
    found = line_origins(order, bills)
    if found.joined_at is None:
        return None
    live = [x for x in order.lines if counts(x)]
    names: list[Origin] = []
    seq_of: dict[str, int] = {}
    keys = {origin.key for x in live if isinstance(origin := found.by_line.get(x.id), Origin)}
    for table in found.tables:
        if table.key in keys:
            names.append(table)
            seq_of[table.key] = len(names)
    if not 2 <= len(names) <= MAX_CHECKS:
        return None
    placement: dict[UUID, int] = {}
    shared: list[UUID] = []
    for x in live:
        origin = found.by_line[x.id]
        if isinstance(origin, Origin):
            placement[x.id] = seq_of[origin.key]
        else:
            placement[x.id] = 1
            shared.append(x.id)
    every = list(range(1, len(names) + 1))
    return OriginSplit(
        count=len(names),
        placement=placement,
        shared=shared,
        names=names,
        shares={x: list(every) for x in shared},
    )
