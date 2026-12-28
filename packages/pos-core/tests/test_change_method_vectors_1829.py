"""#1829: the shared vectors of a "Cambiar forma de pago" (`vectors/change_method.json`) are what
the server works out today, so the tablet's test (`changeMethod.vectors.test.ts`) checks itself
against the server's rules; and they say what the change does to the money."""

import json
from typing import Any

from build_change_method_vectors import TARGET, build


def _cases(kind: str) -> dict[str, dict[str, Any]]:
    return {c["name"]: c for c in json.loads(TARGET.read_text(encoding="utf-8"))[kind]}


def _method(report: dict[str, Any], method: str) -> tuple[int, int]:
    row = next((m for m in report["by_method"] if m["method"] == method), None)
    return (0, 0) if row is None else (row["amount"], row["tips"])


def test_the_vectors_file_is_what_the_server_works_out() -> None:
    assert TARGET.read_text(encoding="utf-8") == build(), (
        "run packages/pos-core/tests/build_change_method_vectors.py"
    )


def test_the_rules_cases_say_which_changes_are_whole() -> None:
    rules = _cases("rules")
    whole = {"cash_to_card", "card_to_cash", "no_manager", "two_devices", "same_millisecond"}
    for name in whole:
        assert len(rules[name]["expected"]["changed"]) == 1, name
    assert len(rules["chain"]["expected"]["changed"]) == 2
    short = ("other_tip", "same_method", "later", "someone_else", "plain_reason", "other_drawer")
    for name in short:
        assert rules[name]["expected"]["changed"] == [], name
        assert "sync_conflict" in rules[name]["expected"]["flags"], name
    for name in ("cash_to_card", "card_to_cash", "chain"):
        assert rules[name]["expected"]["flags"] == [], name
    assert rules["no_manager"]["expected"]["flags"] == ["permission_missing"]
    assert "sync_conflict" in rules["two_devices"]["expected"]["flags"]


def test_the_drawer_and_the_methods_follow_the_change() -> None:
    corte = _cases("corte")
    # cash to card: the drawer holds the float alone; the card has the sale and its tip
    to_card = corte["cash_to_card"]["expected"]
    assert to_card["expected_cash"] == 150000
    assert _method(to_card, "cash") == (0, 0)
    assert _method(to_card, "card") == (10000, 1000)
    # card to cash: the drawer expects the sale and the tip handed over
    to_cash = corte["card_to_cash"]["expected"]
    assert to_cash["expected_cash"] == 150000 + 10000 + 500
    assert _method(to_cash, "card") == (0, 0)
    assert _method(to_cash, "cash") == (10000, 500)
    # the tip is carried, once: still owed to the waiter
    tip = corte["tip_carried"]["expected"]
    assert tip["tips_owed_to_waiters"] == 1500
    assert _method(tip, "card") == (10000, 1500)
    # two tablets: each new payment counts, the cash is out
    two = corte["two_devices"]["expected"]
    assert two["expected_cash"] == 150000
    assert (_method(two, "card"), _method(two, "transfer")) == ((10000, 1000), (10000, 1000))
