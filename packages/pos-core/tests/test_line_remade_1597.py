"""#1597 (proposed): "Rehacer" on a sent dish, a remake with no manager and no price change.

A `line_remade` event names the sent line (`data.line_id`), what changes (`note`) and an optional
quick reason (`reason_code`). It is added by id like any event; the bill does not change. Its
person needs `pos.sell` and is proven like any event's (#1575): a remake pushed in the name of a
person with no PIN session on that tablet is stored, flagged `identity_unverified` and marked
`unproven`. The server writes what the dish thrown away cost (`waste_cost`: recipe cost x the
line's quantity, rounded once) when it first stores the event, and never changes it; the corte
counts the remakes of its sales with that cost, or "sin costo registrado".
"""

from dataclasses import replace
from decimal import Decimal
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    pin_session,
    shift,
    shift_close,
    uid,
)
from test_shift_report import NAMES

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import PushContext, merge_order
from tamal_pos_core.shift_report import shift_report

DEVICE1 = UUID(int=21)
COOK = UUID(int=15)
STATION = UUID(int=40)
COSTS = {ITEMS[0]: 3150, ITEMS[1]: 10001}
"""The recipe cost per portion of item 0 ($31.50) and per kilo of item 1; item 2 has none."""


def _cost_on(item: UUID, day: object) -> int | None:
    return COSTS.get(item)


KNOWN = replace(CTX, remake_cost_on=_cost_on)
CHECKED = replace(
    KNOWN,
    proof_keys=PROOF_KEYS,
    staff={**STAFF, COOK: ROLE_PERMISSIONS[Role.kitchen]},
    menu_item_ids=ITEMS,
)
TABLET = replace(CHECKED, device_id=DEVICE0, pin_sessions=[pin_session(1, WAITER, t=0)])
"""The waiter's tablet: she typed her PIN on it."""
MODIFIED = replace(
    CHECKED, device_id=DEVICE1, pin_sessions=[pin_session(3, WAITER, t=0, device_id=DEVICE1)]
)
"""Another tablet where only the waiter typed a PIN: it pushes a remake in the cashier's name."""


def _sent(n: int = 1, *, qty: str = "1", item: int = 0) -> p.OrderLine:
    return line(n, 8500, qty, item=item).model_copy(update={"sent_at": at(10)})


def _remake(
    n: int,
    *,
    t: float,
    device: int = 0,
    by: UUID = WAITER,
    line_n: int = 1,
    note: str | None = "Sin cebolla",
    reason: str | None = "cliente",
) -> p.OrderEvent:
    data = {"line_id": str(uid(2, line_n)), "station_id": str(STATION)}
    return event(n, "line_remade", t=t, device=device, by=by).model_copy(
        update={"data": data, "note": note, "reason_code": reason}
    )


VOID = p.LineVoid(
    at=at(40), by=CASHIER, authorized_by=None, reason_code="wrong_item", was_prepared=True
)


def _base(*lines: p.OrderLine) -> p.Order:
    return order(list(lines or [_sent()]), events=[event(1, "sent", t=10)])


def _with(doc: p.Order, *events: p.OrderEvent) -> p.Order:
    return doc.model_copy(update={"events": [*doc.events, *events]})


def _merged(stored: p.Order | None, pushed: p.Order, ctx: PushContext) -> p.Order:
    merged = merge_order(stored, pushed, ctx)
    assert merged.result.outcome is not PushOutcome.rejected, merged.result
    assert merged.document is not None
    return merged.document


def _event(doc: p.Order, event_id: UUID) -> p.OrderEvent:
    (found,) = [e for e in doc.events if e.id == event_id]
    return found


def test_a_remake_leaves_the_bill_as_it_was() -> None:
    base = _merged(None, _base(), KNOWN)
    remade = _merged(base, _with(base, _remake(5, t=30)), KNOWN)
    assert remade.totals == base.totals
    assert [x.amounts for x in remade.lines] == [x.amounts for x in base.lines]
    assert [x.id for x in remade.lines] == [x.id for x in base.lines], "no second dish"
    assert SyncFlag.totals_mismatch not in remade.flags


def test_the_server_writes_the_recipe_cost_once_and_ignores_the_device() -> None:
    claimed = _remake(5, t=30).model_copy(update={"waste_cost": 1})
    doc = _merged(None, _with(_base(_sent(qty="2")), claimed), KNOWN)
    assert _event(doc, claimed.id).waste_cost == 6300, "2 x $31.50, whatever the tablet said"
    # The recipe cost changes later; the event keeps what the server wrote when it first got it.
    later = replace(KNOWN, remake_cost_on=lambda item, day: 9999)
    again = _merged(doc, doc.model_copy(update={"flags": []}), later)
    assert _event(again, claimed.id).waste_cost == 6300


def test_a_weight_dish_costs_its_kilos_rounded_once() -> None:
    doc = _merged(None, _with(_base(_sent(qty="0.5", item=1)), _remake(5, t=30)), KNOWN)
    assert _event(doc, uid(7, 5)).waste_cost == 5001  # 0.5 x 10001 = 5000.5, half up


def test_a_dish_with_no_recipe_cost_has_none() -> None:
    doc = _merged(None, _with(_base(_sent(item=2)), _remake(5, t=30)), KNOWN)
    assert _event(doc, uid(7, 5)).waste_cost is None
    # Nor does any other event, and a remake naming no line of the order costs nothing.
    stray = _remake(6, t=31, line_n=99)
    doc = _merged(doc, _with(doc, stray), KNOWN)
    assert _event(doc, stray.id).waste_cost is None
    assert all(
        e.waste_cost is None for e in doc.events if e.kind is not p.OrderEventKind.line_remade
    )


def test_a_remake_of_a_dish_never_sent_costs_nothing() -> None:
    """Skeptic round 2: a modified tablet's remake of a line nobody sent is stored (never
    refused) but gets no cost, so it reads no recipe cost the corte would not count."""
    unsent = line(1, 8500, "1")
    doc = _merged(None, _with(order([unsent]), _remake(5, t=30)), KNOWN)
    assert _event(doc, uid(7, 5)).waste_cost is None


def test_a_remake_by_a_forged_id_is_stored_flagged_and_marked() -> None:
    forged = _remake(5, t=30, device=1, by=CASHIER)
    doc = _merged(None, _with(_base(), forged), MODIFIED)
    assert forged.id in {e.id for e in doc.events}, "stored, never refused"
    assert SyncFlag.identity_unverified in doc.flags
    assert _event(doc, forged.id).unproven is True
    assert _event(doc, forged.id).waste_cost == 3150, "the dish was still thrown away"


def test_an_honest_remake_needs_no_manager() -> None:
    honest = _remake(5, t=30)
    doc = _merged(None, _with(_base(), honest), TABLET)
    assert _event(doc, honest.id).unproven is False
    assert SyncFlag.identity_unverified not in doc.flags
    assert SyncFlag.permission_missing not in doc.flags


def test_a_remake_by_someone_who_may_not_sell_is_flagged() -> None:
    kitchen_only = _remake(5, t=30, by=COOK)
    staff_only = replace(KNOWN, staff=CHECKED.staff)  # the staff list, no PIN proofs
    doc = _merged(None, _with(_base(), kitchen_only), staff_only)
    assert kitchen_only.id in {e.id for e in doc.events}
    assert SyncFlag.permission_missing in doc.flags


def test_two_devices_in_any_order_end_the_same() -> None:
    base = _merged(None, _base(), TABLET)
    mine = _with(base, _remake(5, t=30))
    theirs = _with(base, _remake(5, t=40, device=1, note="Bien dorado", reason=None))
    both = replace(
        TABLET,
        pin_sessions=[pin_session(1, WAITER, t=0), pin_session(3, WAITER, t=0, device_id=DEVICE1)],
    )
    first = _merged(_merged(base, mine, both), theirs, replace(both, device_id=DEVICE1))
    second = _merged(_merged(base, theirs, replace(both, device_id=DEVICE1)), mine, both)
    assert first.events == second.events
    assert first.totals == second.totals == base.totals
    assert len([e for e in first.events if e.kind is p.OrderEventKind.line_remade]) == 2


def _corte(*docs: p.Order) -> p.ShiftReport:
    closed = shift(1, close=shift_close(60, counted=150000))
    sold = [
        edit(
            doc,
            50,
            payments=[payment(n, doc.totals.total, shift_id=closed.id, t=50)],
            status=p.OrderStatus.closed,
            events=[*doc.events, event(90 + n, "closed", t=50)],
        )
        for n, doc in enumerate(docs, 1)
    ]
    return shift_report(
        closed, sold, [], location_name="Centro", names=NAMES, shifts=[closed], closed_weekdays=[]
    )


def test_the_corte_counts_each_remake_with_its_cost() -> None:
    costed = _merged(None, _with(_base(_sent(qty="2")), _remake(5, t=30), _remake(6, t=31)), KNOWN)
    plain = _merged(
        None,
        _with(_base(_sent(item=2)), _remake(7, t=32)).model_copy(
            update={"id": uid(9, 2), "folio": "A-0002"}
        ),
        KNOWN,
    )
    report = _corte(costed, plain)
    assert (report.remakes_count, report.remakes_cost, report.remakes_without_cost) == (3, 12600, 1)
    # The sale is the dishes' price once, as without the remakes.
    assert report.net_sales == costed.totals.total + plain.totals.total
    assert report.voids_count == 0


def test_a_remake_naming_no_line_of_its_order_is_no_remake() -> None:
    doc = _merged(None, _with(_base(), _remake(5, t=30, line_n=99)), KNOWN)
    assert _corte(doc).remakes_count == 0


def test_a_remake_of_a_dish_taken_off_or_never_sent_counts_only_as_what_it_is() -> None:
    """Skeptic round 1: one tablet voids a dish while another, offline, remakes it. The void
    counts the dish on the corte; its remake is not counted a second time. A line nobody sent
    has nothing to remake (the tablet refuses it; a modified one's counts nowhere)."""
    remade = _merged(None, _with(_base(), _remake(5, t=30)), KNOWN)
    (dish,) = remade.lines
    taken_off = remade.model_copy(update={"lines": [dish.model_copy(update={"void": VOID})]})
    never_sent = remade.model_copy(update={"lines": [dish.model_copy(update={"sent_at": None})]})
    assert _corte(taken_off).remakes_count == 0
    assert _corte(never_sent).remakes_count == 0


def test_no_remake_no_numbers() -> None:
    report = _corte(_merged(None, _base(), KNOWN))
    assert (report.remakes_count, report.remakes_cost, report.remakes_without_cost) == (0, 0, 0)
    _ = Decimal
