"""#912 items 2 and 4: the SQL masking rules count a digit of any script and a letter of any script
as the Python rules do, whatever the database locale, and a sales payment never keeps a raw
card number in `provider_ref`, however it is written (insert, re-import upsert, update)."""

import json
import sys
import unicodedata
from pathlib import Path
from typing import Any

import pytest
from push_rig import Rig
from review_rig import DAY, Review, review
from sales_rig import on, paid_order

from tamal_contracts import pos as p
from tamal_pos_core.references import redact_note, redact_reference

pytestmark = [pytest.mark.db]
__all__ = ["review"]

VECTORS = Path(__file__).parents[4] / "packages/pos-core/tests/vectors/note_redaction.json"
CASES = json.loads(VECTORS.read_text(encoding="utf-8"))["script_cases"]
CARD = "4242 4242 4242 4242"
MASKED = "**** **** **** 4242"
SURROGATES = (0xD800, 0xDFFF)


def _owner(rig: Rig, query: str, *args: object) -> Any:
    rig.conn.execute("set local role postgres")
    row = rig.conn.execute(query, args).fetchone()
    rig.conn.rollback()
    assert row is not None
    return row[0]


@pytest.mark.parametrize(("method", "text", "expected"), CASES)
def test_the_sql_rules_give_the_shared_script_vectors(
    review: Review, method: str, text: str, expected: str
) -> None:
    rule = "note" if method == "note" else method
    got = _owner(review.rig, "select app.redact_card_text(%s, %s)", rule, text)
    assert got == expected, (method, text)
    want = (
        redact_note(text) if method == "note" else redact_reference(p.PaymentMethod(method), text)
    )
    assert want == expected


def test_every_character_is_a_letter_or_digit_in_sql_as_it_is_in_python(review: Review) -> None:
    """All of Unicode, one query: a mismatch means the table in the migration is not what this
    Python's Unicode data says; regenerate it (the migration's header says how)."""
    starts: list[int] = []
    ends: list[int] = []
    for cp in range(sys.maxunicode + 1):
        if not chr(cp).isalnum():
            continue
        if ends and ends[-1] == cp - 1:
            ends[-1] = cp
        else:
            starts.append(cp)
            ends.append(cp)
    words = "{" + ",".join(f"[{a},{b}]" for a, b in zip(starts, ends, strict=True)) + "}"
    digits = {cp: unicodedata.decimal(chr(cp)) for cp in range(sys.maxunicode + 1)
              if chr(cp).isdecimal()}  # fmt: skip
    bad = _owner(
        review.rig,
        """select coalesce(array_agg(cp order by cp), '{}') from (
             select cp from generate_series(1, 1114111) cp
             where cp not between %s and %s
               and (app.card_is_word_char(chr(cp)) is distinct from (cp <@ %s::int4multirange)
                    or app.card_digit_value(chr(cp)) is distinct from (%s::jsonb ->> cp::text)::int)
             limit 20) x""",
        *SURROGATES,
        words,
        json.dumps({str(k): v for k, v in digits.items()}),
    )
    assert bad == [], [hex(cp) for cp in bad]


def test_a_reimport_never_writes_a_raw_number_into_provider_ref(review: Review) -> None:
    rig = review.rig
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY), 2000)
    answer = rig.push(tablet, orders=[order])
    assert all(r.code is None for r in answer.results), answer
    pay = str(order.payments[0].id)
    conn = rig.conn
    conn.execute("set local role postgres")
    # the upsert of a re-import (pos_sales_facts, an importer) with a raw reference
    conn.execute(
        """insert into public.payment as y (id, tenant_id, location_id, source_id, external_id,
             batch_id, ticket_id, method, amount, tip, provider_ref)
           select id, tenant_id, location_id, source_id, external_id, batch_id, ticket_id,
                  'card', amount, tip, %s from public.payment where external_id = %s
           on conflict (id) do update set provider_ref = excluded.provider_ref""",
        (CARD, pay),
    )
    stored = conn.execute(
        "select provider_ref from public.payment where external_id = %s", (pay,)
    ).fetchone()
    assert stored is not None and stored[0] == MASKED
    # a plain update
    conn.execute("update public.payment set provider_ref = %s where external_id = %s", (CARD, pay))
    again = conn.execute(
        "select provider_ref from public.payment where external_id = %s", (pay,)
    ).fetchone()
    assert again is not None and again[0] == MASKED
    # the method picks the rule: a long number that is no card stays in a transfer (a tracking
    # key), and is masked by its length in any other method
    not_a_card = "4242424242424241"
    sql = "update public.payment set method = %s, provider_ref = %s where external_id = %s"
    conn.execute(sql, ("transfer", not_a_card, pay))
    kept = conn.execute("select provider_ref from public.payment where external_id = %s", (pay,))
    assert kept.fetchone() == (not_a_card,)
    conn.execute(sql, ("card", not_a_card, pay))
    cut = conn.execute("select provider_ref from public.payment where external_id = %s", (pay,))
    assert cut.fetchone() == ("************4241",)
    conn.rollback()


def test_service_role_can_write_a_payment_and_the_mask_guard(review: Review) -> None:
    """service_role runs the trigger and `app.is_mask_of` as itself: it needs the helpers."""
    rig = review.rig
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY), 2000)
    answer = rig.push(tablet, orders=[order])
    assert all(r.code is None for r in answer.results), answer
    conn = rig.conn
    conn.execute("set local role service_role")
    assert conn.execute("select app.is_mask_of('4242', '****')").fetchone() == (True,)
    conn.execute(
        "update public.payment set provider_ref = %s where external_id = %s",
        (CARD, str(order.payments[0].id)),
    )
    row = conn.execute(
        "select provider_ref from public.payment where external_id = %s",
        (str(order.payments[0].id),),
    ).fetchone()
    assert row == (MASKED,)
    conn.rollback()
