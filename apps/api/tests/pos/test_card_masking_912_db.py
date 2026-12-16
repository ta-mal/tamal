"""#912 (database part): no card number stays in the labels, shift texts, event data and sales
copies that PR #937 started to mask for new data.

`app.mask_stored_card_texts()` (the migration calls it once) masks what was stored before, keeps the
note of a discount (a PIN proof signs it), says what it did once per tenant with counts only, and
finds nothing the second time. The SQL rule for event data gives what `_json_texts` gives."""

import json
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at
from review_rig import DAY, Review, review
from sales_rig import on, paid_order
from shift_rig import SENT, a_shift

from tamal_pos_core.references import _json_texts

pytestmark = [pytest.mark.db]
__all__ = ["review"]

CARD = "4242 4242 4242 4242"
RAW = f"pagó con la tarjeta {CARD}, mesa 4"
MASKED = "pagó con la tarjeta **** **** **** 4242, mesa 4"
VECTORS = Path(__file__).parents[4] / "packages/pos-core/tests/vectors/note_redaction.json"
GUARDS = (
    ("audit_log", "audit_log_no_row_mutation"),
    ("pos_order_event", "no_row_mutation"),
    ("pos_check", "guard_fixed_columns"),
    ("pos_order_line", "guard_fact_update"),
    ("payment", "mask_provider_ref"),  # #912: it would mask the raw copy these tests plant
)
AUDIT_DIGEST = """select md5(string_agg(a::text, ',' order by a.id)) from public.audit_log a
                  where tenant_id = %s"""


def _raw(rig: Rig, sql: str, *args: object) -> Any:
    """Run `sql` as the database owner with the guards of GUARDS lifted around it, as the migration
    does around its one call (no function may lift them)."""
    conn = rig.conn
    conn.execute("set local role postgres")
    for table, trigger in GUARDS:
        conn.execute(f"alter table public.{table} disable trigger {trigger}")
    cur = conn.execute(sql, args)
    row = cur.fetchone() if sql.startswith("select") else None
    for table, trigger in GUARDS:
        conn.execute(f"alter table public.{table} enable trigger {trigger}")
    conn.commit()
    return row[0] if row else None


def _owner(rig: Rig, query: str, *args: object) -> Any:
    rig.conn.execute("set local role postgres")
    row = rig.conn.execute(query, args).fetchone()
    rig.conn.commit()
    return row[0] if row else None


def _mask(rig: Rig) -> Any:
    return _raw(rig, "select app.mask_stored_card_texts()")


DISCOUNT = {"kind": "percent", "value": "10", "note": RAW}
ORDER_DOC = {
    "table_label": RAW,
    "note": "ok",
    "checks": [{"id": "c1", "label": RAW}],
    "lines": [
        {
            "name": "Taco",
            "modifiers": [{"name": RAW, "qty": 1}],
            "discount": DISCOUNT,
        }
    ],
    "events": [{"id": "e1", "note": "ok", "data": {"printer": RAW, "n": 4242424242424242}}],
    "discount": DISCOUNT,
}
SHIFT_DOC = {
    "close": {"note": RAW, "recount_reason": RAW},
    "received": [{"close": {"note": RAW}}],
    "resolution": {"reason": RAW},
}


class Stored:
    def __init__(self, rig: Rig) -> None:
        self.rig = rig
        tablet = rig.device()
        self.cashier = rig.person("cashier")
        self.order = paid_order(rig, tablet, self.cashier, on(DAY), 2000)
        answer = rig.push(tablet, orders=[self.order])
        assert all(r.code is None for r in answer.results), answer
        self.shift = a_shift(tablet, rig.here, self.cashier, closed=True)
        answer = rig.push(tablet, shifts=[self.shift], sent=SENT)
        assert all(r.code is None for r in answer.results), answer
        self.line = self.order.lines[0].id
        self.check = self.order.checks[0].id
        self.audit_order, self.audit_shift = uuid4(), uuid4()

    def make_raw(self) -> None:
        rig, o = self.rig, self.order
        _raw(rig, "update public.pos_order set table_label = %s where id = %s", RAW, o.id)
        _raw(rig, "update public.pos_check set label = %s where id = %s", RAW, self.check)
        option = {"group_id": str(uuid4()), "option_id": str(uuid4()), "name": RAW, "qty": 1}
        _raw(
            rig,
            "update public.pos_order_line set modifiers = %s::jsonb, discount = %s::jsonb"
            " where id = %s",
            json.dumps([option]),
            json.dumps(DISCOUNT),
            self.line,
        )
        data = {
            "printer": RAW,
            "n": 4242424242424242,
            "line_id": str(self.line),
            "hold_until": "2026-12-15T10:00:00.411111111Z",
        }
        _raw(
            rig,
            "insert into public.pos_order_event (id, tenant_id, location_id, order_id, kind,"
            " at, by, device_id, data) select %s, tenant_id, location_id, id,"
            " 'precheck_printed', now(), opened_by, device_id, %s::jsonb"
            " from public.pos_order where id = %s",
            uuid4(),
            json.dumps(data),
            o.id,
        )
        close = {"close": {"note": RAW, "recount_reason": RAW}}
        _raw(
            rig,
            "update public.pos_shift set close_note = %s, close_recount_reason = %s,"
            " received = %s::jsonb, recount = %s::jsonb where id = %s",
            RAW,
            RAW,
            json.dumps([{"device_id": str(uuid4()), **close}]),
            json.dumps(close),
            self.shift.id,
        )
        ticket = "update public.sale_ticket set table_label = %s where external_id = %s"
        _raw(rig, ticket, RAW, str(o.id))
        ref = "update public.payment set provider_ref = %s where external_id = %s"
        _raw(rig, ref, CARD, str(o.payments[0].id))
        for key, entity, doc in (
            (self.audit_order, "pos_order", ORDER_DOC),
            (self.audit_shift, "pos_shift", SHIFT_DOC),
        ):
            _raw(
                rig,
                "insert into public.audit_log (id, tenant_id, actor_kind, action, entity_type,"
                " entity_id, before, after) values (%s, %s, 'system', 'x.pushed', %s, %s,"
                " %s::jsonb, %s::jsonb)",
                key,
                rig.tenant,
                entity,
                o.id,
                json.dumps(doc),
                json.dumps(doc),
            )

    def col(self, table: str, column: str, row: UUID) -> Any:
        return _owner(self.rig, f"select {column} from public.{table} where id = %s", row)


def test_every_stored_text_is_masked_and_a_discount_note_is_not(review: Review) -> None:
    rig = review.rig
    s = Stored(rig)
    s.make_raw()
    seq = s.col("pos_order", "change_seq", s.order.id)

    counts = _mask(rig)

    assert s.col("pos_order", "table_label", s.order.id) == MASKED
    assert s.col("pos_check", "label", s.check) == MASKED
    assert s.col("pos_order_line", "modifiers", s.line)[0]["name"] == MASKED
    data = _owner(rig, "select data from public.pos_order_event where data ? 'printer'")
    assert data == {"printer": MASKED, "n": "************4242", "line_id": str(s.line),
                    "hold_until": "2026-12-15T10:00:00.411111111Z"}  # fmt: skip
    shift = _owner(
        rig,
        "select to_jsonb(s) from public.pos_shift s where id = %s",
        s.shift.id,
    )
    assert shift["close_note"] == shift["close_recount_reason"] == MASKED
    assert shift["received"][0]["close"]["note"] == MASKED
    assert shift["recount"]["close"]["recount_reason"] == MASKED
    assert "reference_redacted" in shift["flags"]
    ticket = "select table_label from public.sale_ticket where external_id = %s"
    assert _owner(rig, ticket, str(s.order.id)) == MASKED
    ref = "select provider_ref from public.payment where external_id = %s"
    assert _owner(rig, ref, str(s.order.payments[0].id)) == "**** **** **** 4242"
    assert "reference_redacted" in s.col("pos_order", "flags", s.order.id)
    assert s.col("pos_order", "change_seq", s.order.id) > seq  # a tablet pulls the masked order
    for key in ("pos_order", "pos_check", "pos_order_line", "pos_order_event", "pos_shift",
                "sale_ticket", "payment", "audit_log"):  # fmt: skip
        assert counts[key] >= 1, key

    # a PIN proof signs the discount's note: it stays as it was, in the row and in the audit copy
    assert s.col("pos_order_line", "discount", s.line)["note"] == RAW
    audit = s.col("audit_log", "after", s.audit_order)
    assert audit["table_label"] == MASKED
    assert audit["checks"][0]["label"] == MASKED
    assert audit["lines"][0]["modifiers"][0]["name"] == MASKED
    assert audit["lines"][0]["name"] == "Taco"
    assert audit["lines"][0]["discount"]["note"] == RAW
    assert audit["discount"]["note"] == RAW
    assert audit["events"][0]["data"] == {"printer": MASKED, "n": "************4242"}
    shift_audit = s.col("audit_log", "before", s.audit_shift)
    assert shift_audit["close"] == {"note": MASKED, "recount_reason": MASKED}
    assert shift_audit["received"][0]["close"]["note"] == MASKED
    assert shift_audit["resolution"]["reason"] == MASKED


def test_it_says_what_it_did_once_per_tenant_with_counts_only(review: Review) -> None:
    rig = review.rig
    s = Stored(rig)
    s.make_raw()
    events = "select count(*) from public.audit_log where tenant_id = %s and action = %s"
    action = "pos.card_texts_masked"
    before = _owner(rig, events, rig.tenant, action)

    _mask(rig)

    assert _owner(rig, events, rig.tenant, action) == before + 1
    note = _owner(
        rig,
        "select after from public.audit_log where tenant_id = %s and action = %s",
        rig.tenant,
        action,
    )
    assert all(isinstance(v, int) for v in note.values())
    assert not any("4242" in key for key in note)  # counts per table, no values


def test_running_it_twice_changes_nothing_the_second_time(review: Review) -> None:
    rig = review.rig
    s = Stored(rig)
    s.make_raw()
    _mask(rig)
    snapshot = _owner(rig, AUDIT_DIGEST, rig.tenant)
    order_seq = s.col("pos_order", "change_seq", s.order.id)

    assert _mask(rig) == {}

    assert snapshot == _owner(rig, AUDIT_DIGEST, rig.tenant)
    assert order_seq == s.col("pos_order", "change_seq", s.order.id)


def test_the_guards_are_back_after_it_ran(review: Review) -> None:
    rig = review.rig
    s = Stored(rig)
    s.make_raw()
    _mask(rig)
    for query, args in (
        ("update public.audit_log set action = 'x' where id = %s", (s.audit_order,)),
        ("update public.pos_order_event set note = 'x' where data ? 'printer'", ()),
        ("update public.pos_check set label = 'x' where id = %s", (s.check,)),
        ("update public.pos_shift set opening_float = 5 where id = %s", (s.shift.id,)),
        ("update public.pos_order_line set name = 'x' where id = %s", (s.line,)),
    ):
        rig.conn.execute("set local role postgres")
        with pytest.raises(Exception, match=r"append-only|cannot change once written|fixed|kept"):
            rig.conn.execute(query, args)
        rig.conn.rollback()


def test_a_clean_database_has_nothing_to_mask_and_writes_no_event(review: Review) -> None:
    rig = review.rig
    Stored(rig)
    before = _owner(rig, "select count(*) from public.audit_log")
    assert _mask(rig) == {}
    assert before == _owner(rig, "select count(*) from public.audit_log")


def _beyond_2_53(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, (int, float)):
        return abs(value) > 2**53 or 0 < abs(value) < 0.01  # masked by the digits each side has
    if isinstance(value, list):
        return any(_beyond_2_53(x) for x in value)
    if isinstance(value, dict):
        return any(_beyond_2_53(x) for x in value.values())
    return False


def test_the_sql_event_data_rule_gives_what_the_python_rule_gives(review: Review) -> None:
    cases = json.loads(VECTORS.read_text(encoding="utf-8"))["data_cases"]
    checked = 0
    for data, _ in cases:
        if _beyond_2_53(data):
            continue  # SQL sees the exact number, not the double: masked by length, other digits
        got = _owner(review.rig, "select app.redact_card_data(%s::jsonb)", json.dumps(data))
        assert got == _json_texts(data)[0], data
        checked += 1
    assert checked >= 15


def test_a_number_above_2_to_the_53_is_masked_by_its_length_in_sql(review: Review) -> None:
    rig = review.rig
    out = _owner(rig, "select app.redact_card_data(%s::jsonb)", '{"n": 4111111111111111111.0}')
    assert out == {"n": "***************1111"}
    out = _owner(rig, "select app.redact_card_data(%s::jsonb)", '{"n": 9007199254740991}')
    assert out == {"n": 9007199254740991}


def test_a_tiny_number_that_holds_a_card_is_masked_by_its_digits_in_sql(review: Review) -> None:
    rig = review.rig
    sql = "select app.redact_card_data(%s::jsonb)"
    out = _owner(rig, sql, '{"n": 0.0000004242424242424242}')
    assert out == {"n": "*." + "*" * 18 + "4242"}
    out = _owner(rig, sql, '{"n": 0.00004242424242424242, "m": 0.000004242424242424242}')
    assert out == {"n": "*." + "*" * 16 + "4242", "m": "*." + "*" * 17 + "4242"}
    assert _owner(rig, sql, '{"n": -0.00004242424242424242}')["n"].startswith("-*.")
    assert _owner(rig, sql, '{"n": 0.00000015, "m": 0.0000000000042}') == {
        "n": 0.00000015,
        "m": 0.0000000000042,
    }


def test_an_order_whose_only_card_number_is_in_an_event_is_pulled_again(review: Review) -> None:
    rig = review.rig
    s = Stored(rig)
    data = json.dumps({"printer": RAW})
    _raw(
        rig,
        "insert into public.pos_order_event (id, tenant_id, location_id, order_id, kind,"
        " at, by, device_id, data) select %s, tenant_id, location_id, id,"
        " 'precheck_printed', now(), opened_by, device_id, %s::jsonb"
        " from public.pos_order where id = %s",
        uuid4(),
        data,
        s.order.id,
    )
    seq = s.col("pos_order", "change_seq", s.order.id)

    assert _mask(rig)["pos_order_event"] >= 1

    assert s.col("pos_order", "change_seq", s.order.id) > seq
    assert "reference_redacted" in s.col("pos_order", "flags", s.order.id)


def test_a_moment_is_kept_only_when_it_is_a_real_date(review: Review) -> None:
    rig = review.rig
    for text, real in (
        ("2028-02-29T23:59:59.999999999+05:30", True),
        ("2026-12-15T10:00", True),
        ("2027-02-29T10:42:22.222222222", False),
        ("2026-13-01T10:00:00Z", False),
        ("2026-12-15T24:00:00Z", False),
        ("2026-12-15T10:60:00Z", False),
        ("2026-12-15T10:00:60Z", False),
        ("2026-12-15T10:00:00+24:00", False),
        ("2026-12-15 10:00:00", False),
    ):
        assert _owner(rig, "select app.is_real_moment(%s)", text) is real, text
    assert at(0)  # the rig's clock helper, imported for the others
