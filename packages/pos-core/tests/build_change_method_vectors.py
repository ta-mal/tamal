"""Builds `packages/api-contracts/vectors/change_method.json` (#1829, "cambiar-forma-de-pago"):
what the server and the tablet must both read from a "Cambiar forma de pago" on a closed bill.

    uv run python packages/pos-core/tests/build_change_method_vectors.py

- `rules`: one order each; `expected.changed` are the payments a whole change replaced
  (`tamal_pos_core.change_method.changed_payments`, the tablet's `changedPayments`), and
  `expected.flags` what the server flags on it (server only: the tablet does not flag).
- `corte`: cases in the shape of `shift_report.json` (the shift `shift_id` of `shifts`, its
  orders and cash movements), with `expected` the `ShiftReport` the server works out: the drawer,
  each waiter's "Por entregar", the methods and the tips after the change. The tablet's own corte
  (`localShiftReport`) must give the same numbers.

To add a case: add it below, run this file, commit the JSON.
"""

import datetime as dt
import json
from dataclasses import replace
from pathlib import Path
from typing import Any

from change_method_documents import changed, closed_paid
from pos_documents import (
    CASHIER,
    CTX,
    ITEMS,
    MANAGER,
    STAFF,
    TABLE,
    WAITER,
    at,
    shift,
    shift_close,
    uid,
)

from tamal_contracts import pos as p
from tamal_pos_core import merge_order
from tamal_pos_core.change_method import changed_payments
from tamal_pos_core.shift_report import shift_report

TARGET = Path(__file__).resolve().parents[2] / "api-contracts" / "vectors" / "change_method.json"
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
S1 = uid(8, 1)
NAMES = {WAITER: "Pedro", CASHIER: "Ana", MANAGER: "Luis"}


def _rules() -> list[tuple[str, str, p.Order]]:
    closed = closed_paid()
    card = closed_paid(method="card", tip=500)
    to_cash = changed(card, method="cash")
    one = changed(closed, device=1)
    two = changed(closed, t=25, device=2, method="transfer", n=7, reference="ZZ99")
    both = merge_order(merge_order(closed, one, KNOWS).document, two, KNOWS).document
    assert both is not None
    return [
        ("cash_to_card", "A whole change: no flag, the bill stays closed.", one),
        ("card_to_cash", "Card to cash, cash as handed over (no change).", to_cash),
        (
            "chain",
            "Cash to card, then that card to a transfer: both are whole.",
            changed(one, uid(6, 5, 1), t=30, method="transfer", n=6, reference="AB12"),
        ),
        ("other_tip", "The new payment carries another tip: no change.", changed(closed, tip=0)),
        ("same_method", "Cash to cash is no change.", changed(closed, method="cash")),
        (
            "later",
            "The new payment is not dated the replaced payment's millisecond.",
            changed(closed, created_at=at(25)),
        ),
        (
            "same_millisecond",
            "Dated inside the replaced payment's millisecond (a device that keeps microseconds): "
            "whole.",
            changed(
                closed, created_at=closed.payments[0].created_at + dt.timedelta(microseconds=400)
            ),
        ),
        ("someone_else", "Taken by another person.", changed(closed, created_by=MANAGER)),
        (
            "other_drawer",
            "Into another drawer: the one that took the money would end over and the other short. "
            "No change (held, as any reversal on a closed bill).",
            changed(closed, into=uid(8, 2)),
        ),
        (
            "plain_reason",
            "A reversal with another reason is no change, even with a payment naming it.",
            changed(closed, reason="customer_changed"),
        ),
        (
            "no_manager",
            "Whole, but nobody's PIN allowed it: permission_missing.",
            changed(closed, authorized_by=None),
        ),
        (
            "two_devices",
            "Two tablets offline changed it, to card and to a transfer: the earliest reversal "
            "stands, both payments stay, the check is paid twice (sync_conflict).",
            both,
        ),
    ]


# (name, why, orders, waiters collect)
# TODO: #1852 add cash_at_table_to_card and cash_handed_in_to_card once #1824 is on main
def _corte() -> list[tuple[str, str, list[p.Order], bool]]:
    cash = closed_paid(1, into=S1)
    card = closed_paid(2, method="card", tip=500, into=S1)
    at_drawer_tip = closed_paid(3, tip=1500, into=S1, table=TABLE)
    two = merge_order(
        merge_order(cash, changed(cash, into=S1), KNOWS).document,
        changed(cash, t=25, device=2, method="transfer", n=7, reference="ZZ99", into=S1),
        KNOWS,
    ).document
    assert two is not None
    return [
        (
            "cash_to_card",
            "The cashier's cash sale changed to card: the drawer no longer expects it, the card "
            "has it, the tip moves with it.",
            [changed(cash, into=S1)],
            False,
        ),
        (
            "card_to_cash",
            "A card sale changed to cash: the drawer expects the amount and the tip.",
            [changed(card, uid(6, 2), method="cash", into=S1)],
            False,
        ),
        (
            "tip_carried",
            "Where waiters collect, a cash tip taken into the drawer on a table is owed to the "
            "waiter like a card one; changed to card, the same tip is still owed, once.",
            [changed(at_drawer_tip, uid(6, 3), into=S1)],
            True,
        ),
        (
            "two_devices",
            "Both tablets changed it offline: the corte counts what each charged, as the server "
            "stores it (the bill is held for a person).",
            [two],
            False,
        ),
    ]


def _report(orders: list[p.Order], collects: bool, drawer: p.Shift) -> p.ShiftReport:
    return shift_report(
        drawer,
        orders,
        [],
        location_name="Centro",
        names=NAMES,
        shifts=[drawer],
        closed_weekdays=[],
        waiters_collect=collects,
    )


# (name, why, orders, waiters collect, the drawer)
def _after_close() -> tuple[str, str, list[p.Order], bool, p.Shift]:
    # its cashier counted the float and the $110.00 cash sale
    closed = shift(1, close=shift_close(15, counted=161000))
    paid = closed_paid(4, into=S1)
    return (
        "after_close",
        "A change pushed into a drawer after its close (the tablet never offers it; the server "
        "flags it shift_closed): the corte lists the new payment as paid when it was changed, "
        "not when the guest paid (its money still counts in the closed drawer: #1850).",
        [changed(paid, uid(6, 4), t=20, device=0, into=S1)],
        False,
        closed,
    )


def build() -> str:
    rules: list[dict[str, Any]] = []
    for name, why, doc in _rules():
        merged = merge_order(None, doc, KNOWS)
        assert merged.document is not None
        rules.append(
            {
                "name": name,
                "why": why,
                "order": doc.model_dump(mode="json"),
                "expected": {
                    "changed": sorted(str(i) for i in changed_payments(doc)),
                    "flags": [str(f) for f in merged.result.flags],
                },
            }
        )
    corte: list[dict[str, Any]] = []
    cases = [(*each, shift(1)) for each in _corte()] + [_after_close()]
    for name, why, orders, collects, drawer in cases:
        corte.append(
            {
                "name": name,
                "why": why,
                "shift_id": str(drawer.id),
                "shifts": [drawer.model_dump(mode="json")],
                "orders": [o.model_dump(mode="json") for o in orders],
                "cash_movements": [],
                "names": {str(who): person for who, person in NAMES.items()},
                "location_name": "Centro",
                "closed_weekdays": [],
                "waiters_collect": collects,
                "expected": _report(orders, collects, drawer).model_dump(mode="json"),
            }
        )
    out: dict[str, Any] = {
        "about": '#1829 (proposed, recommended default "cambiar-forma-de-pago"): a change of '
        "how a closed bill was paid (contract section 5.15). `rules`: the payments a whole change "
        "replaced (`changed`) and the server's flags; `corte`: the shift `shift_id` must give "
        "`expected` (every field except `moved_sales` and `moved_sales_omitted`).",
        "rules": rules,
        "corte": corte,
    }
    return json.dumps(out, indent=1, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    TARGET.write_text(build(), encoding="utf-8")
    print(f"wrote {TARGET}")
