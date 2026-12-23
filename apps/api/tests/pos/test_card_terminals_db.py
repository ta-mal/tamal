"""TM-1400: the card terminals routes and the card fees by terminal, against the database.
Payments are the month of `test_income_statement_db.month_a` (general fee 3.5 %): card with tips
17820 on 2 March, 23000 on the 9th, 7500 on the 15th; a reversed one on the 3rd."""

from typing import Any
from uuid import UUID, uuid4

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w`, `pins`)
from pin_session_rig import Pins
from route_rig import auth
from test_income_statement_db import MONTH_A, Sales, d, get, lines_of, month_a, month_b

pytestmark = pytest.mark.db

URL = "/v1/finance/card-terminals"


def body(w: World, name: str, pct: str, start: int = 1, end: int | None = None,
         loc: UUID | None = None) -> dict[str, Any]:  # fmt: skip
    return {
        "location_id": str(loc or w.loc), "name": name, "fee_pct": pct, "starts_on": d(start),
        "ends_on": None if end is None else d(end),
    }  # fmt: skip


def add(w: World, name: str, pct: str, start: int = 1, end: int | None = None,
        loc: UUID | None = None) -> str:  # fmt: skip
    r = w.api.post(URL, json=body(w, name, pct, start, end, loc), headers=w.as_(w.mine))
    assert r.status_code == 201, r.text
    got: str = r.json()["id"]
    return got


def patch(w: World, id: str, who: Any = None, **changes: Any) -> Any:
    return w.api.patch(f"{URL}/{id}", json=changes, headers=w.as_(who or w.mine))


def parts(period: dict[str, Any]) -> list[tuple[str | None, str, int, int]]:
    """(name, pct, charged, fee) of a period, after checking that the fees add up to the line."""
    lines = period["lines"]
    rows = lines["card_fees_by_terminal"]
    assert sum(x["fee"] for x in rows) == lines["card_fees"], period["start"]
    assert all((x["terminal_id"] is None) == (x["name"] is None) for x in rows)
    return [(x["name"], x["fee_pct"], x["charged"], x["fee"]) for x in rows]


def total(w: World, **params: Any) -> list[tuple[str | None, str, int, int]]:
    r = get(w, **({"location_id": str(w.loc)} | params))
    assert r.status_code == 200, r.text
    return parts(r.json()["total"])


def test_with_no_terminals_the_figures_are_the_ones_of_before(w: World) -> None:
    month_a(w)
    r = get(w, location_id=str(w.loc)).json()
    # the card fee stays 1962 and every other line what it was; all of it is "no terminal"
    assert lines_of(r["total"]) == MONTH_A
    assert parts(r["total"]) == [(None, "3.5", 48320, 1962)]


def test_one_terminal_takes_every_card_payment_at_its_percentage_tips_included(w: World) -> None:
    month_a(w)
    tid = add(w, "Banorte", "2")
    # 2.32 %: 17820 -> 413, 23000 -> 534 (half up), 7500 -> 174
    assert total(w) == [("Banorte", "2", 48320, 1121)]
    lines = get(w, location_id=str(w.loc)).json()["total"]["lines"]
    assert lines["card_fees_by_terminal"][0]["terminal_id"] == tid
    assert lines["net_profit"] == -42628 + 1962 - 1121  # MONTH_A's profit, the fee replaced


def test_two_at_once_is_no_terminal_and_one_ends_where_another_starts(w: World) -> None:
    month_a(w)
    old = add(w, "Banorte", "2", 1, 9)
    add(w, "Clip", "3", 9)
    # the 2nd is Banorte's, the 9th has both (general 3.5 %), the 15th is Clip's (3.48 %)
    assert total(w) == [
        (None, "3.5", 23000, 934),
        ("Banorte", "2", 17820, 413),
        ("Clip", "3", 7500, 261),
    ]
    assert patch(w, old, ends_on=d(8)).status_code == 200
    # one stops on the 8th, the other started on the 9th: 23000 x 3.48 % = 800.4
    assert total(w) == [("Clip", "3", 30500, 1061), ("Banorte", "2", 17820, 413)]


def test_a_terminal_outside_its_days_takes_nothing(w: World) -> None:
    month_a(w)
    add(w, "Banorte", "2", 3, 8)
    assert total(w) == [(None, "3.5", 48320, 1962)]


def test_two_branches_each_with_its_own_terminals(w: World) -> None:
    month_b(w, month_a(w))
    add(w, "Banorte", "2")
    both = get(w).json()["total"]
    assert parts(both) == [("Banorte", "2", 48320, 1121), (None, "3.5", 11600, 471)]
    add(w, "Santander", "1.5", loc=w.loc2)  # 11600 x 1.74 % = 201.84
    assert parts(get(w).json()["total"]) == [
        ("Banorte", "2", 48320, 1121),
        ("Santander", "1.5", 11600, 202),
    ]
    assert total(w, location_id=str(w.loc2)) == [("Santander", "1.5", 11600, 202)]


def test_the_parts_add_up_at_every_granularity_and_are_empty_without_card_payments(
    w: World,
) -> None:
    month_b(w, month_a(w))
    add(w, "Banorte", "2", 1, 9)
    add(w, "Clip", "3", 9)
    whole = parts(get(w).json()["total"])
    for granularity in ("day", "week", "month", "total"):
        periods = get(w, granularity=granularity).json()["periods"]
        sums: dict[str | None, tuple[int, int]] = {}
        for p in periods:
            for name, _, charged, fee in parts(p):
                was = sums.get(name, (0, 0))
                sums[name] = (was[0] + charged, was[1] + fee)
        assert sums == {name: (charged, fee) for name, _, charged, fee in whole}, granularity
    days = get(w, granularity="day").json()["periods"]
    assert parts(days[0]) == [] and parts(days[2]) == []  # nothing, and only a reversed card


def test_a_new_percentage_also_changes_past_days(w: World) -> None:
    month_a(w)
    tid = add(w, "Banorte", "2")
    assert patch(w, tid, fee_pct="0").json()["fee_pct"] == "0"
    assert total(w) == [("Banorte", "0", 48320, 0)]


def test_the_list_and_the_changes(w: World) -> None:
    tid = add(w, "Banorte", "3.4")
    [one] = w.api.get(URL, headers=w.as_(w.mine)).json()["items"]
    assert one == body(w, "Banorte", "3.4") | {"id": tid, "version": 1}
    assert patch(w, tid, fee_pct="3.4", name="Banorte").json()["version"] == 1  # nothing changed
    r = patch(w, tid, name="Banorte 2", fee_pct="3.6", starts_on=d(2), version=1)
    assert (r.json()["name"], r.json()["fee_pct"], r.json()["version"]) == ("Banorte 2", "3.6", 2)
    stale = patch(w, tid, fee_pct="1", version=1)
    assert (stale.status_code, stale.json()["error"]["code"]) == (409, "version_conflict")
    assert patch(w, tid, ends_on=d(5)).json()["ends_on"] == d(5)
    assert patch(w, tid, ends_on=None).json()["ends_on"] is None
    assert patch(w, tid, ends_on=d(5)).status_code == 200
    # ended before today: only with include_inactive
    listed = w.api.get(URL, headers=w.as_(w.mine)).json()["items"]
    every = w.api.get(URL, params={"include_inactive": True}, headers=w.as_(w.mine)).json()
    assert (listed, [x["id"] for x in every["items"]]) == ([], [tid])
    assert w.audits(UUID(tid)) == ["card_terminal.created"] + ["card_terminal.updated"] * 4
    assert w.api.delete(f"{URL}/{tid}", headers=w.as_(w.mine)).status_code == 405


@pytest.mark.parametrize(
    "changes",
    [
        {"fee_pct": "-1"},
        {"fee_pct": "100.1"},
        {"name": "  "},
        {"name": None},
        {"fee_pct": None},
        {"starts_on": None},
        {"ends_on": "2026-02-28"},
    ],
)
def test_a_bad_change_is_422_and_changes_nothing(w: World, changes: dict[str, Any]) -> None:
    tid = add(w, "Banorte", "3.4")
    r = patch(w, tid, **changes)
    assert (r.status_code, r.json()["error"]["code"]) == (422, "validation_error"), r.text
    assert w.one("select version from public.card_terminal where id = %s", UUID(tid)) == 1


def test_a_bad_create_is_422(w: World) -> None:
    for bad in (body(w, "  ", "3"), body(w, "X", "101"), body(w, "X", "3", 5, 4)):
        r = w.api.post(URL, json=bad, headers=w.as_(w.mine))
        assert r.status_code == 422, r.text
    assert (
        w.one("select count(*) from public.card_terminal where tenant_id = %s", w.mine.tenant) == 0
    )


def test_another_restaurant_reads_and_writes_nothing(w: World) -> None:
    month_a(w)
    tid = add(w, "Banorte", "2")
    other = w.as_(w.other)
    for r in (
        w.api.get(URL, params={"location_id": str(w.loc)}, headers=other),
        w.api.post(URL, json=body(w, "Clip", "3"), headers=other),
        patch(w, tid, who=w.other, fee_pct="1"),
        get(w, who=w.other, location_id=str(w.loc)),
    ):
        assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found"), r.text
    assert w.api.get(URL, headers=other).json()["items"] == []
    assert total(w) == [("Banorte", "2", 48320, 1121)]


def test_only_who_edits_the_settings_changes_them_and_only_finance_reads(w: World) -> None:
    tid = add(w, "Banorte", "2")
    for role in ("manager", "cashier", "waiter"):
        sub = w.member(role)
        for r in (
            w.api.get(URL, headers=w.as_(sub)),
            w.api.post(URL, json=body(w, "Clip", "3"), headers=w.as_(sub)),
            patch(w, tid, who=sub, fee_pct="1"),
        ):
            assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), (role, r.text)
    one_branch = w.member("admin", locations=[w.loc])
    assert patch(w, tid, who=one_branch, fee_pct="1").status_code == 200
    there = body(w, "Clip", "3", loc=w.loc2)
    assert w.api.post(URL, json=there, headers=w.as_(one_branch)).status_code == 404
    assert (
        w.api.post(URL, json=body(w, "Clip", "3", loc=uuid4()), headers=w.as_(w.mine)).status_code
        == 404
    )


def test_a_pin_session_gets_403(pins: Pins) -> None:
    pin = auth(pins.staff_token(pins.session()))
    for r in (
        pins.api.get(URL, headers=pin),
        pins.api.patch(f"{URL}/{uuid4()}", headers=pin, json={"name": "X"}),
    ):
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), r.text


def test_a_payment_of_an_order_that_is_not_a_sale_is_not_charged(w: World) -> None:
    s = Sales(w)
    s.order(
        w.loc,
        5,
        [{"dish": "X", "gross": 11600}],
        [{"method": "card", "amount": 11600}],
        status="cancelled",
    )
    add(w, "Banorte", "2")
    assert total(w) == []


def name_terminal(w: World, charged: int, terminal: str) -> None:
    """A payment of the month says which terminal it went through (what a tablet pushes, #1399)."""
    w.admin.execute("alter table public.pos_payment disable trigger guard_fact_update")
    w.admin.execute(
        "update public.pos_payment set terminal_id = %s"
        " where tenant_id = %s and method = 'card' and amount = %s",
        (terminal, w.mine.tenant, charged),
    )
    w.admin.execute("alter table public.pos_payment enable trigger guard_fact_update")


def test_a_payment_that_names_its_terminal_goes_to_it_when_the_branch_has_two(w: World) -> None:
    month_a(w)
    banorte = add(w, "Banorte", "2")
    clip = add(w, "Clip", "3")
    name_terminal(w, 20000, banorte)  # 20000 + tip 3000 on the 9th
    name_terminal(w, 7000, clip)  # 7000 + tip 500 on the 15th
    # 23000 x 2.32 % = 533.6; 7500 x 3.48 % = 261; the 2nd names none: 17820 x 4.06 % = 723.49
    assert total(w) == [
        (None, "3.5", 17820, 723),
        ("Banorte", "2", 23000, 534),
        ("Clip", "3", 7500, 261),
    ]


def test_an_ended_or_unknown_terminal_is_counted_as_if_none_was_named(w: World) -> None:
    month_a(w)
    old = add(w, "Banorte", "2", 1, 8)
    add(w, "Clip", "3", 9)
    name_terminal(
        w, 20000, old
    )  # ended the 8th, the payment is of the 9th: the day's only one is Clip
    name_terminal(w, 7000, str(uuid4()))  # a terminal nobody knows
    assert total(w) == [("Clip", "3", 30500, 1061), ("Banorte", "2", 17820, 413)]


def test_a_new_or_changed_terminal_is_a_settings_change_for_its_devices(w: World) -> None:
    def changes() -> int:
        row = w.admin.execute(
            "select count(*) from public.sync_change where tenant_id = %s and location_id = %s"
            " and entity_type = 'settings'",
            (w.mine.tenant, w.loc),
        ).fetchone()
        assert row is not None
        return int(row[0])

    before = changes()
    tid = add(w, "Banorte", "2")
    assert changes() == before + 1
    assert patch(w, tid, name="Banorte 2").status_code == 200
    assert changes() == before + 2


def test_a_device_gets_its_own_branchs_terminals_with_no_percentage(w: World) -> None:
    import secrets

    from mermia_api.pos.documents import Reader
    from mermia_api.server_secret import ServerSecrets

    mine = add(w, "Banorte", "2", 1, 8)
    other = add(w, "Clip", "3", 9)
    elsewhere = add(w, "Santander", "1.5", loc=w.loc2)
    key = ServerSecrets({1: secrets.token_bytes(32)})
    reader = Reader(w.admin, w.mine.tenant, w.loc, secrets.token_bytes(32), key)  # type: ignore[arg-type]
    w.admin.execute("set role service_role")  # the role the sync read runs as (RECORD_ROLE)
    try:
        got = reader.settings("0.1.0").card_terminals
    finally:
        w.admin.execute("reset role")
    assert [(str(t.id), t.name) for t in got] == [(mine, "Banorte"), (other, "Clip")]
    assert str(elsewhere) not in {str(t.id) for t in got}
    assert got[0].ends_on is not None and got[1].ends_on is None
    assert "fee_pct" not in got[0].model_dump()
