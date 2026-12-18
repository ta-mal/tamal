"""#310 (ERMO, 2026-12-10, "Flag any change"): a POS line charged at another price than the menu's
holds the sale for a manager's review, through the held-sales flow of #312/#349.

The rig's item gets a menu price of 120 pesos at `here` and loses the open-price mark the rig gives
it. Pedro, a waiter, rings the 120-peso taco plate at 20: the push stores the order flagged
`price_changed`, its sale stays out of the reports, and the owner (or a manager who took no part)
sees it in the review list and clears it. The same plate at 120 goes through; so does a fish
marked open price, at whatever the kitchen says today.
"""

import datetime as dt
from collections.abc import Iterator
from decimal import Decimal
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig, min_price, min_weight, open_price, sold_by_weight
from review_rig import DAY, LUPITA, OWNER, Review, error, review
from sales_rig import edited, found, gap, on, paid_order, ticket

from mermia_api.pos import menu_prices
from tamal_contracts import pos as p
from tamal_contracts import sales_review as s

pytestmark = [pytest.mark.db]
__all__ = ["review"]

PLATE = 12000  # the menu price, in centavos
PRICE = p.SyncFlag.price_changed
SINCE = dt.date(2027, 1, 1)


@pytest.fixture
def menu(review: Review, db_url: str) -> Iterator[Rig]:
    """The rig's item at 120 pesos at `here` from `SINCE`, not open price."""
    rig = review.rig
    with psycopg.connect(db_url) as admin:
        admin.execute("set session_replication_role = replica")
        row = admin.execute(
            """insert into public.menu_item_price (tenant_id, location_id, menu_item_id,
                                                   price_gross, effective_from)
               values (%s, %s, %s, %s, %s) returning id""",
            (rig.tenant, rig.here, rig.item, PLATE, SINCE),
        ).fetchone()
    assert row is not None
    open_price(db_url, rig.item, False)
    rig.sent_on_order_day = True  # #463: priced on the day received too
    try:
        yield rig
    finally:
        rig.sent_on_order_day = False
        with psycopg.connect(db_url) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.menu_item_price where id = %s", (row[0],))
        open_price(db_url, rig.item, True)


def _rung(
    rig: Rig, price: int, *, by: UUID, day: dt.date = DAY, qty: str = "1", hour: int = 14
) -> p.Order:
    """A paid order whose one line `by` rang at `price`; a cashier took the payment. `hour`:
    late in the evening for an order a tablet pushes the next morning (#1098: a PIN session
    covers work only for the 12 hours after it was typed)."""
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(day, hour), price, qty=qty)
    return edited(order, lines=[x.model_copy(update={"created_by": by}) for x in order.lines])


def test_pedro_rings_the_plate_at_20_and_the_owner_sees_it_held(review: Review, menu: Rig) -> None:
    review.linked_staff(LUPITA)  # the manager, linked at the location, took no part in it
    pedro = menu.person("waiter")
    order = _rung(menu, 2000, by=pedro)
    answer = menu.push(menu.devices[-1], orders=[order])

    assert PRICE in answer.results[0].flags  # (and clock_skew: the rig's clock is 2026)
    assert gap(menu, order.id) == "held: price_changed"
    assert ticket(menu, order.id) is None  # a new order: nothing counts until it is cleared
    row = review.rows(OWNER)[order.id]
    assert (row["reason"], row["held_because"], row["action"]) == ("held", "price_changed", "clear")
    assert row["why_es"] == s.why_es(s.ReviewReason.held, s.HoldCause.price_changed)
    assert (row["total"], row["counted_total"], row["can_act"]) == (2000, None, True)
    assert review.rows(LUPITA)[order.id]["can_act"] is True

    assert review.clear(OWNER, order.id, row["change_seq"]).status_code == 200
    assert gap(menu, order.id) is None
    assert found(menu, order.id)["total"] == 2000  # approved as it stands


def test_a_manager_who_rang_the_price_may_not_clear_it(review: Review, menu: Rig) -> None:
    mine = review.linked_staff(LUPITA)
    order = _rung(menu, 2000, by=mine)
    menu.push(menu.devices[-1], orders=[order])
    seq = review.rows(OWNER)[order.id]["change_seq"]
    assert error(review.clear(LUPITA, order.id, seq)) == (
        403, "cannot_clear_own_hold", s.CANNOT_CLEAR_OWN_ES,
    )  # fmt: skip
    assert gap(menu, order.id) == "held: price_changed"
    assert review.clear(OWNER, order.id, seq).status_code == 200


def test_the_plate_at_its_menu_price_counts_at_once(review: Review, menu: Rig) -> None:
    order = _rung(menu, PLATE, by=menu.person("waiter"))
    assert PRICE not in menu.push(menu.devices[-1], orders=[order]).results[0].flags
    assert gap(menu, order.id) is None
    assert found(menu, order.id)["total"] == PLATE


def test_an_open_price_fish_goes_through_at_todays_price(
    review: Review, menu: Rig, db_url: str
) -> None:
    open_price(db_url, menu.item, True)  # the fish of the day: 380 pesos today
    order = _rung(menu, 38000, by=menu.person("waiter"))
    assert PRICE not in menu.push(menu.devices[-1], orders=[order]).results[0].flags
    assert gap(menu, order.id) is None
    assert found(menu, order.id)["total"] == 38000


def test_an_open_price_line_under_the_dishs_floor_is_held_and_stored(
    review: Review, menu: Rig, db_url: str
) -> None:
    """#750 (proposed): the fish has a floor of 150 pesos. A line at 140 is stored and held; one
    at 150 goes through. Clearing the floor puts the 1 peso one back."""
    open_price(db_url, menu.item, True)
    min_price(db_url, menu.item, 15000)
    try:
        low = _rung(menu, 14000, by=menu.person("waiter"))
        assert PRICE in menu.push(menu.devices[-1], orders=[low]).results[0].flags
        assert gap(menu, low.id) == "held: price_changed"
        fair = _rung(menu, 15000, by=menu.person("waiter"))
        assert PRICE not in menu.push(menu.devices[-1], orders=[fair]).results[0].flags
        assert found(menu, fair.id)["total"] == 15000
    finally:
        min_price(db_url, menu.item, None)
    again = _rung(menu, 14000, by=menu.person("waiter"))
    assert PRICE not in menu.push(menu.devices[-1], orders=[again]).results[0].flags


def _approved(
    rig: Rig, price: int, *, wrong: bool = False, proof_price: int | None = None
) -> p.Order:
    """The fish rung at `price` by a waiter, the price allowed by a manager's PIN (#750); the
    proof is for another price when `proof_price` is given (#791)."""
    order = _rung(rig, price, by=rig.person("waiter"))
    device, manager = rig.devices[-1], rig.person("manager")
    first = order.lines[0]
    approval = rig.price_approval(
        device,
        manager,
        first.id,
        first.created_at,
        price,
        proof_for=uuid4() if wrong else None,
        proof_price=proof_price,
    )
    return edited(order, lines=[first.model_copy(update={"price_approval": approval})])


def test_a_manager_allowed_price_under_the_floor_is_stored_without_the_flag(
    review: Review, menu: Rig, db_url: str
) -> None:
    """#750 (proposed): Pedro rings the fish at 140 under its 150 floor and a manager types their
    PIN for that line: stored and counted, no `price_changed`, the approval kept on the line and
    sent back as it came; the same push again changes nothing. An unapproved one is still held."""
    open_price(db_url, menu.item, True)
    min_price(db_url, menu.item, 15000)
    menu.prove = True
    try:
        order = _approved(menu, 14000)
        device = menu.devices[-1]
        flags = menu.push(device, orders=[order]).results[0].flags
        assert PRICE not in flags and p.SyncFlag.identity_unverified not in flags
        assert gap(menu, order.id) is None
        assert found(menu, order.id)["total"] == 14000
        kept = menu.stored(order.id)
        assert kept is not None
        sent = order.lines[0].price_approval
        assert sent is not None
        # #796 (proposed): the server marks the approval it proved, and keeps the mark
        assert kept.lines[0].price_approval == sent.model_copy(update={"server_verified": True})
        again = menu.push(device, orders=[order]).results[0].flags
        assert PRICE not in again
        held = _rung(menu, 14000, by=menu.person("waiter"))
        assert PRICE in menu.push(menu.devices[-1], orders=[held]).results[0].flags
    finally:
        min_price(db_url, menu.item, None)


def test_an_approval_whose_proof_is_for_another_line_is_held_and_stored(
    review: Review, menu: Rig, db_url: str
) -> None:
    """#750 (proposed): a proof made for another line is no proof: the sale is stored (never
    refused), flagged `price_changed` and `identity_unverified`, and held for review."""
    open_price(db_url, menu.item, True)
    min_price(db_url, menu.item, 15000)
    menu.prove = True
    try:
        order = _approved(menu, 14000, wrong=True)
        flags = menu.push(menu.devices[-1], orders=[order]).results[0].flags
        assert PRICE in flags and p.SyncFlag.identity_unverified in flags
        kept = menu.stored(order.id)
        assert kept is not None
        approval = kept.lines[0].price_approval
        assert approval is not None and approval.server_verified is False
    finally:
        min_price(db_url, menu.item, None)


def test_an_approval_whose_proof_is_for_another_price_is_held_and_stored(
    review: Review, menu: Rig, db_url: str
) -> None:
    """#791 (proposed): the manager allowed 140 pesos; the tablet rang 1 peso. The proof signs
    the price, so it does not check: stored, `price_changed` and `identity_unverified`."""
    open_price(db_url, menu.item, True)
    min_price(db_url, menu.item, 15000)
    menu.prove = True
    try:
        order = _approved(menu, 100, proof_price=14000)
        flags = menu.push(menu.devices[-1], orders=[order]).results[0].flags
        assert PRICE in flags and p.SyncFlag.identity_unverified in flags
        assert menu.stored(order.id) is not None
    finally:
        min_price(db_url, menu.item, None)


@pytest.fixture
def by_weight(menu: Rig, db_url: str) -> Iterator[Rig]:
    """#462: the rig's item is "Arrachera por kilo", 120 pesos a kilo, sold by weight."""
    sold_by_weight(db_url, menu.item, True)
    try:
        yield menu
    finally:
        sold_by_weight(db_url, menu.item, False)


def test_350_grams_of_arrachera_sold_by_weight_go_through(review: Review, by_weight: Rig) -> None:
    """0.35 kg at the menu's 120 a kilo is 42 pesos: stored, not held."""
    rig = by_weight
    order = _rung(rig, PLATE, by=rig.person("waiter"), qty="0.35")
    assert order.totals.total == 4200
    assert PRICE not in rig.push(rig.devices[-1], orders=[order]).results[0].flags
    assert gap(rig, order.id) is None
    assert found(rig, order.id)["total"] == 4200


def test_a_whole_plate_rung_as_one_gram_is_held_once_a_minimum_is_set(
    review: Review, by_weight: Rig, db_url: str
) -> None:
    """#477 (proposed): Pedro rings the whole 0.1 kg plate as 0.001 kg: 12 centavos. With no
    minimum the 1 g floor lets it through; with the item's 0.1 kg it is held, and 0.35 is not."""
    rig = by_weight
    pedro = rig.person("waiter")
    plain = _rung(rig, PLATE, by=pedro, qty="0.001")
    assert PRICE not in rig.push(rig.devices[-1], orders=[plain]).results[0].flags
    min_weight(db_url, rig.item, Decimal("0.1"))
    try:
        gram = _rung(rig, PLATE, by=pedro, qty="0.001")
        assert PRICE in rig.push(rig.devices[-1], orders=[gram]).results[0].flags
        assert gap(rig, gram.id) == "held: price_changed"
        exact = _rung(rig, PLATE, by=pedro, qty="0.1")
        assert PRICE not in rig.push(rig.devices[-1], orders=[exact]).results[0].flags
        plate = _rung(rig, PLATE, by=pedro, qty="0.35")
        assert PRICE not in rig.push(rig.devices[-1], orders=[plate]).results[0].flags
    finally:
        min_weight(db_url, rig.item, None)


def test_arrachera_at_another_price_a_kilo_is_still_held(review: Review, by_weight: Rig) -> None:
    rig = by_weight
    order = _rung(rig, 10000, by=rig.person("waiter"), qty="0.35")
    assert PRICE in rig.push(rig.devices[-1], orders=[order]).results[0].flags
    assert gap(rig, order.id) == "held: price_changed"


def test_a_fraction_of_an_item_not_sold_by_weight_is_still_held(review: Review, menu: Rig) -> None:
    order = _rung(menu, PLATE, by=menu.person("waiter"), qty="0.35")
    assert PRICE in menu.push(menu.devices[-1], orders=[order]).results[0].flags
    assert gap(menu, order.id) == "held: price_changed"


def test_a_line_at_another_tax_rate_is_held(review: Review, menu: Rig) -> None:
    """#462: the plate at its price but with 8 % IVA on a 16 % menu skews the IVA split."""
    order = _rung(menu, PLATE, by=menu.person("waiter"))
    eight = edited(
        order, lines=[x.model_copy(update={"tax_rate": Decimal("0.08")}) for x in order.lines]
    )
    assert PRICE in menu.push(menu.devices[-1], orders=[eight]).results[0].flags
    assert gap(menu, order.id) == "held: price_changed"


def test_an_archived_option_on_a_new_line_is_held(
    review: Review, menu: Rig, extras: tuple[UUID, UUID, UUID, UUID], db_url: str
) -> None:
    """#462: "Queso" archived (an expired promo would be the same) is no longer sold."""
    group, cheese, _, _ = extras
    with psycopg.connect(db_url) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute(
            "update public.modifier_option set is_active = false where id = %s", (cheese,)
        )
    order = _rung(menu, PLATE, by=menu.person("waiter"))
    taken = p.LineModifier(group_id=group, option_id=cheese, name="Queso", price_delta=1500)
    order = edited(order, lines=[x.model_copy(update={"modifiers": [taken]}) for x in order.lines])
    assert PRICE in menu.push(menu.devices[-1], orders=[order]).results[0].flags


def test_a_line_priced_off_its_days_menu_is_held(review: Review, menu: Rig) -> None:
    """The menu price is the one of the order's business date: the day before `SINCE` the plate
    was not 120 pesos at this location (another price, or none to compare with), so it is held."""
    order = _rung(menu, PLATE, by=menu.person("waiter"), day=SINCE - dt.timedelta(days=1))
    assert PRICE in menu.push(menu.devices[-1], orders=[order]).results[0].flags
    assert gap(menu, order.id) == "held: price_changed"


def _noted(order: p.Order, minutes: int) -> p.Order:
    """The same order, its note changed `minutes` after it closed (a later push of it)."""
    at = order.updated_at + dt.timedelta(minutes=minutes)
    clocks = order.changed_at.model_copy(update={"note": at})
    return edited(order, note=f"mesa {minutes}", changed_at=clocks, updated_at=at)


def test_marking_the_item_open_price_later_does_not_clear_the_hold(
    review: Review, menu: Rig, db_url: str
) -> None:
    """Lupita, a manager, rings her own plate at 20 and may not clear it. Marking the item open
    price and pushing the order again does not clear it either: only a person's review does."""
    mine = review.linked_staff(LUPITA)
    order = _rung(menu, 2000, by=mine)
    menu.push(menu.devices[-1], orders=[order])
    open_price(db_url, menu.item, True)
    again = menu.push(menu.devices[-1], orders=[_noted(order, 5)])
    assert PRICE in again.results[0].flags
    assert gap(menu, order.id) == "held: price_changed"
    assert ticket(menu, order.id) is None


def test_a_line_rung_before_a_price_rise_is_not_held_when_the_order_comes_again(
    review: Review, menu: Rig, db_url: str
) -> None:
    """A table rung at 120 before the owner moves the plate to 130 the same day is not held when
    its order is pushed again: a line is checked once, when it first arrives."""
    order = _rung(menu, PLATE, by=menu.person("waiter"))
    menu.push(menu.devices[-1], orders=[order])
    with psycopg.connect(db_url) as admin:
        admin.execute("set session_replication_role = replica")
        row = admin.execute(
            """insert into public.menu_item_price (tenant_id, location_id, menu_item_id,
                                                   price_gross, effective_from)
               values (%s, %s, %s, 13000, %s) returning id""",
            (menu.tenant, menu.here, menu.item, SINCE),
        ).fetchone()
    assert row is not None
    try:
        again = menu.push(menu.devices[-1], orders=[_noted(order, 5)])
        assert PRICE not in again.results[0].flags
        assert gap(menu, order.id) is None
        assert found(menu, order.id)["total"] == PLATE
    finally:
        with psycopg.connect(db_url) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.menu_item_price where id = %s", (row[0],))


@pytest.fixture
def extras(menu: Rig, db_url: str) -> Iterator[tuple[UUID, UUID, UUID, UUID]]:
    """A group "Extras" the plate offers, with "Queso" at 15 pesos, and a group "Lados" it does
    not offer, with "Papas" at 30: (extras, cheese, sides, fries)."""
    extras, sides, cheese, fries = uuid4(), uuid4(), uuid4(), uuid4()
    t = menu.tenant
    with psycopg.connect(db_url) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute(
            "insert into public.modifier_group (tenant_id, id, name) values (%s, %s, 'Extras'),"
            " (%s, %s, 'Lados')",
            (t, extras, t, sides),
        )
        admin.execute(
            "insert into public.modifier_option (tenant_id, id, group_id, name, price_delta)"
            " values (%s, %s, %s, 'Queso', 1500), (%s, %s, %s, 'Papas', 3000)",
            (t, cheese, extras, t, fries, sides),
        )
        admin.execute(
            "insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id)"
            " values (%s, %s, %s)",
            (t, menu.item, extras),
        )
    try:
        yield extras, cheese, sides, fries
    finally:
        with psycopg.connect(db_url) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute(
                "delete from public.menu_item_modifier_group"
                " where tenant_id = %s and group_id = %s",
                (t, extras),
            )
            admin.execute(
                "delete from public.modifier_option where tenant_id = %s and id in (%s, %s)",
                (t, cheese, fries),
            )
            admin.execute(
                "delete from public.modifier_group where tenant_id = %s and id in (%s, %s)",
                (t, extras, sides),
            )


def test_options_are_checked_against_the_catalog(
    review: Review, menu: Rig, extras: tuple[UUID, UUID, UUID, UUID]
) -> None:
    """The plate with cheese at its price goes through; cheese at -100 pesos, or fries from a
    group the plate does not offer, holds the sale."""
    group, cheese, sides, fries = extras
    waiter = menu.person("waiter")

    def with_option(option: UUID, of: UUID, delta: int) -> p.Order:
        order = _rung(menu, PLATE, by=waiter)
        taken = p.LineModifier(group_id=of, option_id=option, name="Opción", price_delta=delta)
        lines = [x.model_copy(update={"modifiers": [taken]}) for x in order.lines]
        return edited(order, lines=lines)

    for order, held in (
        (with_option(cheese, group, 1500), False),
        (with_option(cheese, group, -10000), True),
        (with_option(fries, sides, 3000), True),
    ):
        flags = menu.push(menu.devices[-1], orders=[order]).results[0].flags
        assert (PRICE in flags) is held, (order.lines[0].modifiers, flags)


def test_the_push_reads_the_price_of_the_orders_day_and_the_mark(
    review: Review, menu: Rig, extras: tuple[UUID, UUID, UUID, UUID]
) -> None:
    rig = menu
    group, cheese, _, _ = extras
    order = _rung(rig, PLATE, by=rig.person("waiter"))
    taken = p.LineModifier(group_id=group, option_id=cheese, name="Queso", price_delta=1500)
    order = edited(order, lines=[x.model_copy(update={"modifiers": [taken]}) for x in order.lines])
    rig.conn.execute("set local role service_role")
    prices = menu_prices.load(rig.conn, rig.devices[-1], [order], {}, lambda at: DAY)
    rig.conn.rollback()
    assert prices.price_on(rig.item, DAY) == PLATE
    assert prices.price_on(rig.item, DAY + dt.timedelta(days=1)) is None  # not asked
    assert rig.item not in prices.open_price
    assert rig.item not in prices.by_weight
    assert prices.tax_rate_on is not None and prices.tax_rate_on(rig.item, DAY) == Decimal("0.16")
    assert cheese not in prices.archived_options
    assert set(prices.item_groups[rig.item]) == {group}
    assert (prices.option_deltas[cheese], prices.option_groups[cheese]) == (1500, group)
    assert prices.group_max[group] == 1  # the group's max_select (the column's default)


def test_a_stored_order_is_priced_on_its_own_business_date() -> None:
    """The day asked for a pushed order the server has is the stored one's, never the tablet's;
    for a new one, the server's from its opening."""
    when = dt.datetime(2027, 1, 2, 12, tzinfo=dt.UTC)
    pushed = p.Order.model_construct(id=uuid4(), opened_at=when, business_date=dt.date(2020, 1, 1))
    stored = p.Order.model_construct(id=pushed.id, business_date=dt.date(2027, 1, 1))
    server = dt.date(2027, 1, 2)
    assert menu_prices.days_of([pushed], {pushed.id: stored}, lambda at: server) == {
        stored.business_date
    }
    assert menu_prices.days_of([pushed], {}, lambda at: server) == {server}
