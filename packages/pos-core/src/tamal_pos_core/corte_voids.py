"""The voids a corte counts (`kitchen_voids`), and the carried take-offs it counts once.

A void is a line taken back after a station received it. A line taken back before it was sent,
and a line another line replaced, are corrections of a ticket nobody cooked, not voids. A void of
some of a line's units is worth those units, not the line (#1309).

#1539 item 8 (proposed, recommended default): a join (#1444), or the tablet that rang a dish
after a fold raced its take-off (#1447), writes a person's take-off again on the fold's copy of
the dish on the bill that stays: the copy's void by the person on that tablet, nobody's PIN, at
the instant of a `merged_in` mark from the bill S it came from, with S's `merged_out` into it at
that instant. That is one dish taken off, not two, so the corte leaves the carry out when it can
tie it, from the documents it reads, to the take-off it carries (`carried_once`):

- the carry X: a sent line voided with no `authorized_by`, at the instant and by the person of a
  `merged_in` event of its own bill A naming S (`from_order_id`), S merged into A on A's table
  with a `merged_out` event into A at that instant (`copy_of.joins_into`), and X named as the copy
  of a version V in the `copy_of` of a `merged_in` event of A;
- its take-off L: a line of S of the same dish (`copy_key`: item, quantity, price, tax rate,
  options), sent at X's instant, voided by a person (not a fold's `merged` move) before the carry
  (or up to the clock tolerance after it, a faster tablet's clock), for the same units
  (`voided_qty`), that is no carry itself (no `merged_in` event of S at its instant and by its
  person), and that is V: a fold copy of V on S (S's `copy_of` names it under the id made from V
  and S, `copy_of.stable_id`, a join's carry, #1444), or V itself, rung on S, when X is named by a
  `merged_in` event from S at an instant S was folded into A and L was taken off before that fold
  (up to the tolerance after it: a take-off that raced it, #1447). A dish rung on S backs no copy
  a made-up fold of another bill names (#1444 security round 4). X too is named under the id made
  from V and A (#1565 item 2);
- #1565 (proposed, recommended default): or L is a carry on S the corte tied to a take-off, of
  the same dish, `sent_at`, units and version V (a fold copy of V on S): the join of S into A
  carried S's carried void onto A's copy (#1539 item 3, `chain_carries.py`), one dish taken off.
  A carry tied to a carry backs none, as the server takes no carry through two joins with no PIN;
- each take-off, or tied carry, backs one carry at most: the carries are taken by their void's
  instant, then their id, each with the earliest line left (then the smallest id), so a carry
  stamped before the carry it carries (a slow clock) counts.

Anything else counts: the take-off missing from what the corte reads, another dish, a dish sent
apart, other units, a carry of a carry of a carry, a second carry of one take-off, a void with a
PIN, a mark naming more than `MAX_MARK_SOURCES` bills. A carry reads only the lines of its key
and version (#1565 item 1), so decoys of one dish on a forged bill cost it nothing. The corte
reads facts only, never a device's word for what a void carries, and never the bills' flags: a
flag the server keeps until a person clears it
depends on what arrived first, and the corte ends the same for the same documents whatever their
order (a carry the server could not take with no PIN is held `permission_missing`, so a manager
sees it on the bill). The caller passes as `known` only bills a corte sells (security round 1: a
bill no shift sells would back a carry while its own take-off shows nowhere). What is left
(`docs/decisions/pos-sync.md`): every fact of an honest carry is a tablet's, so a modified
tablet that writes them exactly (after a dish is taken off S, a "copy" of it sent to the kitchen
again and the carry) still gets one cooked dish per take-off out with one void in the corte: the
take-off, by whoever made it (no role is read here: a waiter's own take-off with no PIN backs a
carry too, and is itself held `permission_missing`). With a carry of a carry (#1565) such a
tablet that also writes a second fold's copy and the join gets two cooked dishes out per take-off
with one void, the residual #1539 item 3 names on the server (`chain_carries.py`); a third hides
nothing more, since a carry tied to a carry backs none. The tablet counts the same
(`apps/app/src/local/corteVoids.ts`); the bills each reads may differ (the server's report reads
its location's orders of the day and the days around it, a tablet the ones it holds) until they
meet.
"""

import bisect
import datetime as dt
import re
from collections.abc import Iterable, Mapping
from decimal import Decimal
from uuid import UUID

from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderLine
from tamal_pos_core.context import DEFAULT_CLOCK_SKEW_TOLERANCE
from tamal_pos_core.copy_of import MERGED, CopyOf, copies_in, joins_into, stable_id
from tamal_pos_core.merge_copies import LineKey, copy_key
from tamal_pos_core.voided_qty import voided_gross, voided_qty

type _Marks = Mapping[tuple[dt.datetime, UUID], frozenset[UUID]]
type _Key = tuple[dt.datetime, LineKey, Decimal, UUID]
"""What a take-off and its carry share (`sent_at`, the dish, the units taken) and the version."""

MAX_MARK_SOURCES = 4
"""#1539 security round 1: the most bills one mark (a `merged_in` instant and person) may name
for a carry at it to be tied. An honest mark names one; past it the carry counts, so a forged
bill with many marks cannot make the corte read every take-off of many bills per carry."""


_CANONICAL = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_CLAIM_IDS = ("copy", "dish", "line")


def _id(value: object) -> UUID | None:
    """An id an event names, for the corte: a UUID written in its canonical form (any case), and
    nothing else. Python's `UUID()` also reads braces, `urn:uuid:` and other forms the tablet's
    reader does not; an event's data is stored as the device sent it, so reading only this form
    keeps the server and the tablet tying the same carries (review round 2)."""
    return UUID(value) if isinstance(value, str) and _CANONICAL.fullmatch(value) else None


def _claims(events: Iterable[OrderEvent]) -> dict[UUID, CopyOf]:
    """`copies_in` over the `copy_of` entries whose copy, dish and line are canonical ids
    (`_id`): any other entry is dropped before the entries of one copy are weighed."""
    kept: list[OrderEvent] = []
    for e in events:
        entries = e.data.get("copy_of")
        if isinstance(entries, list):
            valid = [
                x
                for x in entries
                if isinstance(x, dict) and all(_id(x.get(k)) is not None for k in _CLAIM_IDS)
            ]
            e = e.model_copy(update={"data": {**e.data, "copy_of": valid}})
        kept.append(e)
    return copies_in(kept)


def _marks(order: Order) -> _Marks:
    """The bills each `merged_in` event of `order` names, by its instant and its person."""
    found: dict[tuple[dt.datetime, UUID], set[UUID]] = {}
    for event in order.events:
        source = _id(event.data.get("from_order_id"))
        if event.kind is OrderEventKind.merged_in and source is not None:
            found.setdefault((event.at, event.by), set()).add(source)
    return {key: frozenset(ids) for key, ids in found.items()}


def _carried_from(line: OrderLine, marks: _Marks) -> frozenset[UUID]:
    """The bills a sent `line`'s void may carry a take-off from: the bills a mark of its own bill
    names at its instant and by its person, when no PIN authorized it. Empty: no carry."""
    void = line.void
    if void is None or line.sent_at is None or void.authorized_by is not None:
        return frozenset()
    return marks.get((void.at, void.by), frozenset())


def _by_void(line: OrderLine) -> tuple[dt.datetime, UUID]:
    assert line.void is not None
    return line.void.at, line.id


def _add(found: list[OrderLine], line: OrderLine) -> None:
    """`line` into `found` (kept by void instant, then id), unless a line of its id is there:
    of lines with one id only the first can back a carry, so the others are never read."""
    if all(x.id != line.id for x in found):
        bisect.insort(found, line, key=_by_void)


def _take_offs(
    order: Order, marks: _Marks, versions: Mapping[UUID, UUID]
) -> dict[_Key, list[OrderLine]]:
    """`order`'s sent lines a person took off (no fold's move, no carry), by their `sent_at`,
    dish, the units the take-off took and the version each carries (`versions`; a line no copy
    names carries itself), the earliest first. Security round 1: a carry reads only the
    take-offs it could be tied to; #1565 item 1: decoys of one dish that carry other versions
    are never read, and of the lines of one id only the first is kept."""
    found: dict[_Key, list[OrderLine]] = {}
    for x in sorted(
        (
            x
            for x in order.lines
            if x.void is not None
            and x.sent_at is not None
            and x.void.reason_code != MERGED
            and not _carried_from(x, marks)
        ),
        key=_by_void,
    ):
        assert x.sent_at is not None
        key = (x.sent_at, copy_key(x), voided_qty(order.lines, x), versions.get(x.id, x.id))
        _add(found.setdefault(key, []), x)
    return found


def _raced(target: Order, source: Order) -> dict[UUID, dt.datetime]:
    """The copies `target`'s `merged_in` events from `source` name at an instant `source` was
    folded into `target` (#1447: the fold a take-off on `source` raced), each with the latest
    such instant."""
    folded = joins_into(source, target)
    found: dict[UUID, dt.datetime] = {}
    for e in target.events:
        if (
            e.kind is OrderEventKind.merged_in
            and _id(e.data.get("from_order_id")) == source.id
            and e.at in folded
        ):
            for copy in _claims([e]):
                found[copy] = max(found.get(copy, e.at), e.at)
    return found


class _Corte:
    """The documents a corte reads, each bill's events and `copy_of` read once."""

    def __init__(self, orders: Iterable[Order], tolerance: dt.timedelta) -> None:
        self.docs = {o.id: o for o in orders}
        self.tolerance = tolerance
        self.marks = {o.id: _marks(o) for o in self.docs.values()}
        self._versions: dict[UUID, dict[UUID, UUID]] = {}
        self._backers: dict[UUID, dict[_Key, list[OrderLine]]] = {}
        self._raced: dict[tuple[UUID, UUID], dict[UUID, dt.datetime]] = {}
        self._folded: dict[tuple[UUID, UUID], frozenset[dt.datetime]] = {}
        self.chained: set[tuple[UUID, UUID]] = set()
        """The carries `backers` holds (bill and line), each tied to a take-off."""

    def versions(self, order: Order) -> dict[UUID, UUID]:
        """The version each copy `order`'s `copy_of` names carries, by copy id, for the copies
        whose id is made from that version and `order` (#1565 item 2, as `copy_of.versions_of`:
        a line a `copy_of` names under another id carries itself)."""
        if order.id not in self._versions:
            claims = _claims(order.events)
            self._versions[order.id] = {
                copy: of.line
                for copy, of in claims.items()
                if copy == stable_id("line", of.line, order.id)
            }
        return self._versions[order.id]

    def backers(self, source: Order) -> dict[_Key, list[OrderLine]]:
        """The lines of `source` that may back a carry, by `_Key`: its take-offs, and the
        carries on it the corte tied to a take-off (`chain`)."""
        if source.id not in self._backers:
            marks, versions = self.marks[source.id], self.versions(source)
            self._backers[source.id] = _take_offs(source, marks, versions)
        return self._backers[source.id]

    def chain(self, order: Order, carry: OrderLine, key: _Key) -> None:
        """#1565: `carry`, tied to a take-off, backs one carry of its own (a join's carry of it
        onto another copy of the dish, #1539 item 3)."""
        _add(self.backers(order).setdefault(key, []), carry)
        self.chained.add((order.id, carry.id))

    def folded(self, source: Order, target: Order) -> frozenset[dt.datetime]:
        key = (source.id, target.id)
        if key not in self._folded:
            self._folded[key] = joins_into(source, target)
        return self._folded[key]

    def raced(self, target: Order, source: Order) -> dict[UUID, dt.datetime]:
        key = (target.id, source.id)
        if key not in self._raced:
            self._raced[key] = _raced(target, source)
        return self._raced[key]

    def backs(self, line: OrderLine, version: UUID, source: Order, carry: UUID, on: Order) -> bool:
        """`line` of `source` is `version`: a fold copy of it there, or the version itself, rung
        on `source` and taken off before (up to the clock tolerance after) the fold of `source`
        into `on` that made the copy `carry`."""
        if line.id != version:
            return self.versions(source).get(line.id) == version
        fold = self.raced(on, source).get(carry)
        return fold is not None and line.void is not None and line.void.at < fold + self.tolerance


def carried_once(
    orders: Iterable[Order], tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE
) -> frozenset[UUID]:
    """The ids of the carried voids among `orders` that the corte leaves out: each one tied to
    the take-off it carries, on a bill among `orders` (see the module). One document per id: of
    two with one id, the later in `orders` is read. A carry reads only the lines that share its
    key and version, a few at most (#1565 item 1: no decoy of one dish costs a carry anything)."""
    corte = _Corte(orders, tolerance)
    carries = sorted(
        (
            (x.void.at, x.id, order, x, sources)
            for order in corte.docs.values()
            for x in order.lines
            if x.void is not None and (sources := _carried_from(x, corte.marks[order.id]))
        ),
        key=lambda each: (each[0], each[1]),
    )
    used: set[UUID] = set()
    found: set[UUID] = set()
    for at, carry_id, order, carry, sources in carries:
        version = corte.versions(order).get(carry_id)
        if version is None or carry.sent_at is None or len(sources) > MAX_MARK_SOURCES:
            continue
        key = (carry.sent_at, copy_key(carry), voided_qty(order.lines, carry), version)
        for source_id in sorted(sources):
            source = corte.docs.get(source_id)
            if source is None or source_id == order.id or at not in corte.folded(source, order):
                continue
            taken = next(
                (
                    x
                    for x in corte.backers(source).get(key, ())
                    if x.id not in used
                    and x.void is not None
                    and x.void.at < at + tolerance
                    and corte.backs(x, version, source, carry_id, order)
                ),
                None,
            )
            if taken is not None:
                used.add(taken.id)
                found.add(carry_id)
                if (source.id, taken.id) not in corte.chained:
                    corte.chain(order, carry, key)
                break
    return frozenset(found)


def kitchen_voids(orders: Iterable[Order], known: Iterable[Order] = ()) -> tuple[int, int]:
    """The voids a report counts among `orders`, and the gross they took off: lines voided after
    a station received them, but a carried take-off tied to the take-off it carries on a bill
    among `orders` or `known`. `known`: other bills a corte counts (security round 1: only bills
    with a sale shift, `shift_report`; a bill no corte sells would back a carry while its own
    take-off shows nowhere), so a take-off sold in another shift counts there. A void counted
    twice is better than a cooked dish hidden."""
    listed = list(orders)
    once = carried_once([*known, *listed])
    count = 0
    amount = 0
    for order in listed:
        for line in order.lines:
            if line.void is not None and line.sent_at is not None and line.id not in once:
                count += 1
                amount += voided_gross(order.lines, line)
    return count, amount
