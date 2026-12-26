"""#1440, #1445 (proposed, recommended default): what a fold's `merged_in` event says of the copies
it added, `data.copy_of`: a list of `{copy, dish, line, at}`, the copy's id, the dish's first line,
the version (a line) the copy carries and, since #1445, the instant that version was born (its own
`created_at`, or its own `at` when it was itself a copy). The server only reads it here: to pick,
of two unsent changes of one dish, the one born last (`replaced.standing`), and to tie a void a
join carried to the version it carries (`carried_voids`).

A copy's id is made from its version and the bill it is on (`stable_id`, the tablet's
`foldIds.ts` `stableId`), so whatever bills a dish went through, its copy of a version on a bill
has one id on every tablet. The tablet writes both the ids and the entries, so an entry counts
only for the line whose id it backs: the copy of its version on that bill (#1444 review). Neither
proves that a fold made the copy: only a fold the server already held does (`Folds.made`)."""

import datetime as dt
import hashlib
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import LineVoid, Order, OrderEvent, OrderEventKind, OrderLine, SyncFlag
from tamal_pos_core.context import DEFAULT_CLOCK_SKEW_TOLERANCE
from tamal_pos_core.merge_copies import copy_key

MERGED = "merged"
"""The reason a fold or a join writes on the voids of the lines it moves."""


@dataclass(frozen=True, slots=True)
class CopyOf:
    dish: UUID
    line: UUID
    at: dt.datetime | None
    """None in an event written before #1445: the copy's own `created_at` stands in."""


def stable_id(*parts: object) -> UUID:
    """The id a fold gives what it writes, made from `parts` (`foldIds.ts` `stableId`): the first
    16 bytes of SHA-256 of `tamal-join:` and the parts joined by `:`, as a version 5 UUID."""
    text = "tamal-join:" + ":".join(str(part) for part in parts)
    digest = bytearray(hashlib.sha256(text.encode()).digest()[:16])
    digest[6] = (digest[6] & 0x0F) | 0x50
    digest[8] = (digest[8] & 0x3F) | 0x80
    return UUID(bytes=bytes(digest))


def as_id(value: object) -> UUID | None:
    if not isinstance(value, str):
        return None
    try:
        return UUID(value)
    except ValueError:
        return None


def _instant(value: object) -> dt.datetime | None:
    """An instant with its offset; anything else (no offset, not a date) is no birth."""
    if not isinstance(value, str):
        return None
    try:
        found = dt.datetime.fromisoformat(value)
    except ValueError:
        return None
    return found if found.tzinfo is not None else None


def copies_in(
    events: Iterable[OrderEvent], tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE
) -> dict[UUID, CopyOf]:
    """Every copy the `merged_in` events name, by copy id; an entry with a birth beats one
    without (an older tablet's event of the same copy). A version is born before a fold copies
    it, so a birth later than its own event by more than the clock tolerance is none (up to it,
    the birth is a faster tablet's clock: `copyOf.ts` reads it the same)."""
    found: dict[UUID, CopyOf] = {}
    for event in events:
        entries = event.data.get("copy_of") if event.kind is OrderEventKind.merged_in else None
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            copy, dish, line = (
                as_id(entry.get("copy")),
                as_id(entry.get("dish")),
                as_id(entry.get("line")),
            )
            if copy is None or dish is None or line is None:
                continue
            known = found.get(copy)
            at = _instant(entry.get("at"))
            if at is not None and at > event.at + tolerance:
                at = None
            if known is not None and (known.at is not None or at is None):
                continue
            found[copy] = CopyOf(dish=dish, line=line, at=at)
    return found


def births(events: Iterable[OrderEvent], order: UUID) -> Mapping[UUID, dt.datetime]:
    """When each copy's version was born, by copy id, for the copies of `order` whose id is their
    version's on it (copies of an older event are missing)."""
    return {
        copy: of.at
        for copy, of in copies_in(events).items()
        if of.at is not None and copy == stable_id("line", of.line, order)
    }


def versions_of(order: Order) -> dict[UUID, UUID]:
    """The version each line of `order` carries that `order`'s `copy_of` names, by line id: when
    the line's id is that version's copy on `order`. A line missing here carries itself."""
    claims = copies_in(order.events)
    return {
        x.id: claim.line
        for x in order.lines
        if (claim := claims.get(x.id)) is not None
        and x.id == stable_id("line", claim.line, order.id)
    }


def copies_on(
    source: Order, target: UUID, lines: Iterable[OrderLine]
) -> dict[UUID, list[tuple[OrderLine, UUID]]]:
    """`lines` of `source` that are fold copies, each with the version it carries (`versions_of`),
    by the id that version's copy has on bill `target`: a copy on `target` is looked up by its own
    id (#1444 review round 3: `source`'s `copy_of` is read once, never per pair of lines). A line
    that carries itself is left out (security round 4): its id is no hash of a version, so a dish
    rung on `source` backs no copy, whatever ids and `copy_of` a tablet writes on other bills."""
    versions = versions_of(source)
    found: dict[UUID, list[tuple[OrderLine, UUID]]] = {}
    for x in lines:
        version = versions.get(x.id)
        if version is not None and version != x.id:
            found.setdefault(stable_id("line", version, target), []).append((x, version))
    return found


def fold_sources_named(orders: Iterable[Order]) -> set[UUID]:
    """The bills the `merged_in` events of `orders` name: what a push reads besides the orders
    it names, so a carried void can be tied to a fold the server held (`Folds.made`). Of the
    bills a push read, only these are in sight; the API reads `fold_sources_needed`'s."""
    return {
        found
        for order in orders
        for e in order.events
        if e.kind is OrderEventKind.merged_in
        and (found := as_id(e.data.get("from_order_id"))) is not None
    }


class Folds:
    """#1444 review: the fold copies bill `target` holds (as the server holds it before the push
    that joins a bill into it, or in the corte), each bill's `copy_of` read once (`made`)."""

    def __init__(self, target: Order, bills: Mapping[UUID, Order]) -> None:
        self._target = target
        self._bills = bills
        self._lines: dict[UUID, OrderLine] = {}
        for x in target.lines:
            self._lines.setdefault(x.id, x)
        # each (copy, version) a `merged_in` event's `copy_of` names, with the bills it came from
        self._named: dict[tuple[UUID, UUID], set[UUID]] = {}
        for event in target.events:
            source_id = as_id(event.data.get("from_order_id"))
            if source_id is None:
                continue
            for copy, claim in copies_in([event]).items():
                self._named.setdefault((copy, claim.line), set()).add(source_id)
        self._by_version: dict[UUID, dict[UUID, list[OrderLine]]] = {}

    def _lines_of(self, source: Order) -> dict[UUID, list[OrderLine]]:
        """`source`'s lines by the version each carries."""
        found = self._by_version.get(source.id)
        if found is None:
            versions = versions_of(source)
            found = {}
            for y in source.lines:
                found.setdefault(versions.get(y.id, y.id), []).append(y)
            self._by_version[source.id] = found
        return found

    def made(self, copy: OrderLine, version: UUID, joined: UUID) -> bool:
        """`copy` is the copy of `version` a fold made on the target: the target has a line of its
        id, `version`'s on it, with the same dish and `sent_at`, which a `copy_of` entry of one of
        its `merged_in` events names as `version`'s copy; that event is from a bill C, neither the
        target nor `joined`, that the bills hold merged into one of the two, holding a line of
        `version` of the same dish, sent when the copy was or not sent (the copy was sent later)."""
        target = self._target
        was = self._lines.get(copy.id)
        if (
            was is None
            or copy.id != stable_id("line", version, target.id)
            or copy_key(was) != copy_key(copy)
            or was.sent_at != copy.sent_at
        ):
            return False
        key = copy_key(copy)
        ends = {target.id, joined}
        for source_id in self._named.get((copy.id, version), ()):
            source = self._bills.get(source_id)
            if source is None or source.id in ends or source.merged_into_order_id not in ends:
                continue
            if any(
                copy_key(y) == key and y.sent_at in {None, copy.sent_at}
                for y in self._lines_of(source).get(version, ())
            ):
                return True
        return False


def before_join(void: LineVoid, at: dt.datetime, tolerance: dt.timedelta) -> bool:
    """A take-off made before a join at `at`: stamped before it, or up to `tolerance` after it
    (a faster tablet's clock), unless it is the join's own void of a line it moves (at its
    instant, or with the reason a fold writes)."""
    if void.at < at:
        return True
    return void.at < at + tolerance and void.at != at and void.reason_code != MERGED


def joins_into(source: Order, target: Order) -> frozenset[dt.datetime]:
    """The instants `source`, a bill of `target`'s table merged into `target`, has a `merged_out`
    event into it at (none for any other bill): read once per pair of bills."""
    if (
        source.merged_into_order_id != target.id
        or source.table_id is None
        or source.table_id != target.table_id
    ):
        return frozenset()
    into = str(target.id)
    return frozenset(
        e.at
        for e in source.events
        if e.kind is OrderEventKind.merged_out and e.data.get("into_order_id") == into
    )


def held_folds(order: Order) -> dict[UUID, list[tuple[dt.datetime, UUID, UUID]]]:
    """#1447: each copy the `merged_in` events of `order` name in their `copy_of`, with the
    event's instant, the bill it came from and the version it says the copy is, by copy id, for
    the copies whose id is that version's on the order. Read once per order (round 1 review: a
    push must not make the server rescan the events per line)."""
    found: dict[UUID, list[tuple[dt.datetime, UUID, UUID]]] = {}
    for event in order.events:
        source_id = as_id(event.data.get("from_order_id"))
        if event.kind is not OrderEventKind.merged_in or source_id is None:
            continue
        for copy, claim in copies_in([event]).items():
            if copy == stable_id("line", claim.line, order.id):
                found.setdefault(copy, []).append((event.at, source_id, claim.line))
    return found


def taken_off_by_version(source: Order) -> dict[UUID, list[OrderLine]]:
    """#1447: `source`'s lines taken off by a person (not a fold's `merged` move), by the version
    each carries (`versions_of`; a line that names none carries itself)."""
    versions = versions_of(source)
    found: dict[UUID, list[OrderLine]] = {}
    for x in source.lines:
        if x.void is not None and x.void.reason_code != MERGED:
            found.setdefault(versions.get(x.id, x.id), []).append(x)
    return found


class CarriedInCorte:
    """#1444: a void a join wrote on an order's copy of a dish a person took off after a station
    received it, on the bill it joined (`carried_voids`). That take-off is counted on its own
    bill, so the corte does not count it again (`shifts.kitchen_voids`). Only when the corte sees
    that bill (`orders`), merged into this one at the join, holding the dish as a fold copy
    (`copies_on`) sent at the copy's instant (by the tablets' stamps) and taken off before it
    (`before_join`), and sees the fold that made the copy (`Folds.made`: the bill it came from is
    in `orders` too); never on an order held `permission_missing`. The corte cannot tell what the
    server held before a push, so the merge's check is stricter. Since #1447 also a void a later
    mark of that bill carried onto the copy a fold of it made of a sent line taken off before
    that fold (a take-off that raced it, `_raced`). Anything else is counted: a void counted
    twice is better than one hidden. Each bill's events and `copy_of` are read once."""

    def __init__(
        self, orders: Mapping[UUID, Order], tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE
    ) -> None:
        self._orders = orders
        self._tolerance = tolerance
        self._joins: dict[UUID, dict[tuple[dt.datetime, UUID], list[Order]]] = {}
        self._copies: dict[UUID, dict[UUID, list[tuple[OrderLine, UUID]]]] = {}
        self._folds: dict[UUID, Folds] = {}
        self._held_folds: dict[UUID, dict[UUID, list[tuple[dt.datetime, UUID, UUID]]]] = {}
        self._offs: dict[UUID, dict[UUID, list[OrderLine]]] = {}
        self._folded: dict[UUID, frozenset[dt.datetime]] = {}

    def _joins_of(self, order: Order) -> dict[tuple[dt.datetime, UUID], list[Order]]:
        """The bills joined into `order`, by the instant and the person of each join."""
        found = self._joins.get(order.id)
        if found is None:
            found = {}
            instants: dict[UUID, frozenset[dt.datetime]] = {}
            for event in order.events:
                if event.kind is not OrderEventKind.merged_in:
                    continue
                source_id = as_id(event.data.get("from_order_id"))
                source = self._orders.get(source_id) if source_id is not None else None
                if source is None:
                    continue
                if source.id not in instants:
                    instants[source.id] = joins_into(source, order)
                joined = found.setdefault((event.at, event.by), [])
                if event.at in instants[source.id] and all(s.id != source.id for s in joined):
                    joined.append(source)
            self._joins[order.id] = found
        return found

    def _copies_of(self, source: Order, target: UUID) -> dict[UUID, list[tuple[OrderLine, UUID]]]:
        """`source`'s sent lines taken off, by their copy's id on `target` (a bill is merged into
        one bill only, so `target` is the same on every call)."""
        found = self._copies.get(source.id)
        if found is None:
            off = [x for x in source.lines if x.void is not None and x.sent_at is not None]
            found = self._copies[source.id] = copies_on(source, target, off)
        return found

    def _raced(self, order: Order, source: Order, line: OrderLine) -> bool:
        """#1447: `line` is the copy a fold of `source` into `order` made of a line a person had
        taken off on `source` before that fold and before `line`'s void (a take-off that raced
        the fold, carried on later): a `merged_in` event from `source` at an instant it was
        merged into `order` names `line` as the copy of a version V, `line`'s id is V's on
        `order`, and `source` holds a sent line of V of the same dish, sent at the same instant,
        taken off by a person (not a fold's move)."""
        void = line.void
        assert void is not None
        folds = self._held_folds.get(order.id)
        if folds is None:
            folds = self._held_folds[order.id] = held_folds(order)
        if source.id not in self._offs:  # a bill is merged into one bill only
            self._offs[source.id] = taken_off_by_version(source)
            self._folded[source.id] = joins_into(source, order)
        folded = self._folded[source.id]
        return any(
            fold in folded
            and from_id == source.id
            and x.void is not None
            and x.sent_at == line.sent_at
            and copy_key(x) == copy_key(line)
            and before_join(x.void, fold, self._tolerance)
            and before_join(x.void, void.at, self._tolerance)
            for fold, from_id, version in folds.get(line.id, ())
            for x in self._offs[source.id].get(version, ())
        )

    def carried(self, order: Order, line: OrderLine) -> bool:
        void = line.void
        if void is None or void.authorized_by is not None:
            return False
        if SyncFlag.permission_missing in order.flags:
            return False
        for source in self._joins_of(order).get((void.at, void.by), ()):
            if self._raced(order, source, line):
                return True
            for x, version in self._copies_of(source, order.id).get(line.id, ()):
                assert x.void is not None
                if (
                    x.sent_at == line.sent_at
                    and before_join(x.void, void.at, self._tolerance)
                    and copy_key(x) == copy_key(line)
                ):
                    folds = self._folds.get(order.id)
                    if folds is None:
                        folds = self._folds[order.id] = Folds(order, self._orders)
                    if folds.made(line, version, source.id):
                        return True
        return False
