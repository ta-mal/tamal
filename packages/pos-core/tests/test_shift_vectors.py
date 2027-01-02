"""The shared corte vectors (`packages/api-contracts/vectors/shift_report.json`) are the ones the
server works out today, so the tablet's test (`apps/app/src/local/shiftReport.vectors.test.ts`)
checks itself against the server's rules, not against a stale copy."""

import json

from build_shift_vectors import CASES, TARGET, build
from pos_documents import MANAGER


def test_the_vectors_file_is_what_the_server_works_out() -> None:
    assert TARGET.read_text(encoding="utf-8") == build(), (
        "run packages/pos-core/tests/build_shift_vectors.py"
    )


def test_the_vectors_cover_the_cases_the_tablet_must_match() -> None:
    cases = {c["name"]: c for c in json.loads(TARGET.read_text(encoding="utf-8"))["cases"]}
    assert len(CASES) >= 6
    day = cases["closed_day"]["expected"]
    assert (day["orders_closed"], day["orders_cancelled"], day["orders_reopened"]) == (2, 1, 1)
    assert (day["courtesies"], day["voids_count"]) == (3000, 2)
    kept = cases["payment_reversed_after_close"]["expected"]
    assert [m["method"] for m in kept["by_method"]] == ["cash", "card"]
    assert cases["split_across_shifts_first"]["expected"]["paid_not_in_sales"] == 11000
    # #1597: two costed remakes and one with no cost; the strays and the open order's count not
    remade = cases["remakes"]["expected"]
    assert (remade["remakes_count"], remade["remakes_cost"], remade["remakes_without_cost"]) == (
        3,
        12600,
        1,
    )
    assert remade["net_sales"] == 21000
    # #1632: Pedro's card tip and Ana's cash tip owed; Pedro's cash tip paid; two payouts left;
    # the counter sale's cash tip (no table) owed by nobody
    owed = cases["drawer_tips_owed"]
    assert owed["waiters_collect"] is True
    assert (owed["expected"]["tips_owed_to_waiters"], owed["expected"]["tips_paid_to_waiters"]) == (
        3683 + 2000,
        5790 + 2000,
    )
    elsewhere = cases["drawer_tips_paid_elsewhere"]["expected"]
    assert (elsewhere["tips_owed_to_waiters"], elsewhere["tips_paid_to_waiters"]) == (
        3683 + 2000,
        0,
    )
    assert "waiters_collect" not in cases["remakes"]
    # #1592: both refunded tips stay paid and owed by nobody; each is listed as paid unearned
    unearned = cases["drawer_tips_paid_then_reversed"]["expected"]
    assert unearned["tips_paid_reversed"] == 5790 + 3683
    assert [i["tip"] for i in unearned["tips_paid_reversed_items"]] == [3683, 5790]
    assert unearned["tips_owed_to_waiters"] == 2000  # Ana's, untouched
    # #1708: the Otro and voucher tips owed, the transfer tip paid, the refunded one paid unearned;
    # 1,500.00 less the two payouts: no transfer, voucher or Otro money is in the drawer
    spei = cases["drawer_tips_not_cash"]["expected"]
    assert (spei["tips_owed_to_waiters"], spei["tips_paid_to_waiters"]) == (2000 + 500, 1550 + 3300)
    assert (spei["tips_paid_reversed"], spei["expected_cash"]) == (3300, 150000 - 1550 - 3300)
    # #1686: each void, remake and reversed payment, one row each with who and who allowed it
    detail = cases["corte_detail"]["expected"]
    assert [(v["qty"], v["amount"], v["authorized_by"]) for v in detail["void_items"]] == [
        ("1", 3000, str(MANAGER)),
        ("2", 4000, str(MANAGER)),
    ]
    assert [m["waste_cost"] for m in detail["remake_items"]] == [1101, None]
    assert (detail["reversed_payments_count"], detail["reversed_payments_amount"]) == (2, 19000)
    assert [(r["reason_code"], r["authorized_by"]) for r in detail["reversed_payments"]] == [
        ("undo_charge", None),
        ("charged_wrong", str(MANAGER)),
    ]
    # #1930: the dishes not on the menu, one row per name and price, biggest amount first
    free = cases["off_menu_dishes"]
    assert len(free["off_menu"]) == 1
    assert [
        (i["name"], i["price"], i["qty"], i["amount"]) for i in free["expected"]["off_menu_items"]
    ] == [
        ("Quesadillas de flor", 9500, "3", 28500),
        ("Quesadillas de flor", 12000, "1", 12000),
        ("Atole", 8000, "1", 8000),
        ("Tamal", 8000, "1", 8000),
    ]
    # #1822: round 50's $205.00 on Mesa 5 (open at the close) and the four open tables
    r50 = cases["round_50_open_tables"]["expected"]
    assert (r50["net_sales"], r50["dish_refunds"], r50["tips"]) == (17500, 8500, 3750)
    assert (r50["paid_not_in_sales"], r50["paid_on_open_orders"]) == (20500, 20500)
    assert (r50["open_orders_count"], r50["open_orders_due"]) == (4, 63000)
    # #2168: Lucía's bag handed out owing $120.00 is the one closed bill with a balance
    owing = cases["owing_bag_handed_out"]["expected"]
    assert (owing["owing_orders_count"], owing["owing_orders_due"]) == (1, 12000)
    assert [(r["name"], r["due"], r["handed_out"]) for r in owing["owing_orders"]] == [
        ("Lucía", 12000, True)
    ]
    earlier = cases["open_tables_and_an_earlier_corte"]["expected"]
    assert (earlier["paid_not_in_sales"], earlier["paid_on_open_orders"]) == (7000, 4000)
    # #1994: Mesa 1's $80.00 and Mesa 2's $130.00 walked out, and Mesa 5's $70.00 its manager
    # allowed (it owes $80.00); Mesa 3 (marked) and Mesa 4 (an earlier cycle) read as sold
    walked = cases["walkouts"]["expected"]
    assert (walked["walkouts_count"], walked["walkouts_amount"]) == (3, 8000 + 13000 + 7000)
    assert walked["net_sales"] == 5 * 13000 - (8000 + 13000 + 7000)
    assert [w["folio"] for w in walked["walkout_items"]] == ["F-0001", "F-0002", "F-0005"]
    assert walked["orders_closed"] == 5


def test_the_close_carries_the_float_its_device_summed_from() -> None:
    """#718: the device's sum and the server's differ by the float cleared since the close."""
    cases = {c["name"]: c for c in json.loads(TARGET.read_text(encoding="utf-8"))["cases"]}
    for name, summed_from, device_sum, server_sum in (
        ("float_cleared_again_after_the_close", 140000, 144000, 149000),
        ("closed_offline_before_the_clearance", 150000, 154000, 144000),
        ("float_cleared_while_open_then_closed", 140000, 144000, 144000),
        ("float_cleared_while_open_then_closed_before_v0_43", None, 144000, 144000),
    ):
        close = cases[name]["shifts"][0]["close"]
        assert (close["opening_float"], close["expected_cash"]) == (summed_from, device_sum), name
        assert cases[name]["expected"]["expected_cash"] == server_sum, name
