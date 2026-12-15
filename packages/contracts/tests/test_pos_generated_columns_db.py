"""TM-257: the generated columns of pos_order and pos_check are the contract's `Totals`.

`gross` (total + discount) and `due` (total - paid) are computed by the database from the other
amounts. The money rules' hand-computed cases (packages/api-contracts/vectors/totals.json) say
what they must be for every order and every check, split or not: each case is stored, and the
database's answer is compared with the vector's. Nothing is committed.
"""

import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import psycopg
import pytest

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.pos import Totals

pytestmark = pytest.mark.db

VECTORS = Path(__file__).resolve().parents[3] / "packages/api-contracts/vectors/totals.json"
STORED = ("subtotal", "discount", "tax", "total", "tip", "paid")  # the six the server writes
INSERT_ORDER = """
    insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel,
                                  opened_at, opened_by, assigned_to, device_id, client_updated_at,
                                  subtotal, discount_total, tax, total, tip, paid)
    values (%s, %s, %s, current_date, %s, 'counter', now(), gen_random_uuid(), gen_random_uuid(),
            gen_random_uuid(), now(), %s, %s, %s, %s, %s, %s)
    returning gross, due"""
INSERT_CHECK = """
    insert into public.pos_check (tenant_id, location_id, order_id, seq,
                                  subtotal, discount_total, tax, total, tip, paid)
    values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
    returning gross, due"""


def amounts(totals: dict[str, Any]) -> tuple[int, ...]:
    return tuple(totals[name] for name in STORED)


def same_as_the_vector(got: Any, want: dict[str, Any]) -> bool:
    """#975: the column is the exact bigint sum, the contract's `gross` stops at the cap ("at
    least that much"), so a `gross` at the cap matches any column value from there up."""
    gross, due = got
    if want["gross"] == MAX_CENTS:
        return bool(gross >= MAX_CENTS and due == want["due"])
    return bool((gross, due) == (want["gross"], want["due"]))


def test_the_contract_has_the_six_stored_amounts_and_the_two_generated_ones() -> None:
    assert set(Totals.model_fields) == {*STORED, "gross", "due"}


def test_generated_gross_and_due_equal_the_vectors(db_url: str) -> None:
    cases = json.loads(VECTORS.read_text())["cases"]
    assert len(cases) >= 17
    compared = 0
    with psycopg.connect(db_url) as conn:
        row = conn.execute(
            "select tenant_id, id from public.location order by id limit 1"
        ).fetchone()
        assert row is not None
        tenant, location = row
        for case in cases:
            order = case["order"]
            order_id = uuid4()
            want = order["totals"]
            got = conn.execute(
                INSERT_ORDER, (order_id, tenant, location, order["folio"], *amounts(want))
            ).fetchone()
            assert same_as_the_vector(got, want), case["name"]
            compared += 1
            for check in order["checks"]:
                want = check["totals"]
                got = conn.execute(
                    INSERT_CHECK, (tenant, location, order_id, check["seq"], *amounts(want))
                ).fetchone()
                assert same_as_the_vector(got, want), (case["name"], check["seq"])
                compared += 1
        conn.rollback()
    assert compared > 2 * len(cases) - 1  # every order, and at least one check each
    assert any(case["order"]["totals"]["discount"] > 0 for case in cases)
    assert any(len(case["order"]["checks"]) > 1 for case in cases)
