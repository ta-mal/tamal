"""#867: no card number stays in the database, and the SQL masking rules are the Python ones.

`app.mask_stored_card_numbers()` (the migration calls it once) masks what was stored before #862
in the payments, orders, lines, events, cash movements and the audit copies of them, flags what it
touched, records itself as one audit event per tenant, and finds nothing the second time."""

import json
from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at
from review_rig import DAY, Review, review
from sales_rig import edited, on, paid_order
from shift_rig import SENT, a_shift

from tamal_contracts import pos as p
from tamal_pos_core.references import redact_note, redact_reference

pytestmark = [pytest.mark.db]
__all__ = ["review"]

CARD = "4242 4242 4242 4242"
RAW_NOTE = f"pagó con la tarjeta {CARD}, mesa 4"
MASKED_NOTE = "pagó con la tarjeta **** **** **** 4242, mesa 4"


def _luhn_clabe(body: str) -> str:
    total = sum(int(d) * (3, 7, 1)[i % 3] % 10 for i, d in enumerate(body))
    return body + str((10 - total % 10) % 10)


CORPUS = [
    "4242424242424242",
    CARD,
    "4242-4242-4242-4242",
    "A 4242 4242 4242 4242",
    "99 4242 4242 4242 4242",
    "4242 4242 4242 4242 99",
    "4242424242424241",
    "4242 4242 4242 4241",
    "12345678901234567890",
    "378282246310005",
    "3782 822463 10005",
    "5 3782 82246 31000 5",
    _luhn_clabe("01218000118359271"),
    " ".join(_luhn_clabe("01218000118359271")[i : i + 3] for i in range(0, 18, 3)),
    "MBAN01002312140012",
    "4242 4242 4242 424x",
    "SPEI 123456",
    "Vale 123",
    "A1 B2 C3 D4 E5 F6 G7 H8 I9 J0 K1 L2 M3",
    "".join(chr(0xFF10 + int(d)) for d in "4242424242424242"),
    "①②③ 4242424242424242 pagó",
    "pagó con la tarjeta 4242 4242 4242 4242, mesa 4",
    "2 cervezas, tel 3312345678",
    "4242424242424242 100000003",
    "7 7 4242 4242 4242 4242 7 7 4242424242424242 5",
    "ñandú 4242.4242.4242.4242 ¡ok!",
    "",
]


def _sql(rig: Rig, query: str, *args: object) -> Any:
    rig.conn.execute("set local role postgres")
    row = rig.conn.execute(query, args).fetchone()
    rig.conn.rollback()
    assert row is not None
    return row[0]


@pytest.mark.parametrize("text", CORPUS)
def test_the_sql_rules_give_what_the_python_rules_give(review: Review, text: str) -> None:
    rig = review.rig
    for method in ("transfer", "card", "other", "cash", "qr"):
        want = redact_reference(p.PaymentMethod(method), text)
        got = _sql(rig, "select app.redact_card_text(%s, %s)", method, text)
        assert got == want, (method, text)
    assert _sql(rig, "select app.redact_card_text('note', %s)", text) == redact_note(text)


def test_the_json_walk_masks_notes_and_references_by_method(review: Review) -> None:
    doc = {
        "note": RAW_NOTE,
        "payments": [
            {"method": "transfer", "reference": "4242424242424241", "reversal": {"note": RAW_NOTE}},
            {"method": "card", "reference": "4242424242424241"},
        ],
        "lines": [{"note": RAW_NOTE, "void": {"note": "x"}, "discount": {"note": RAW_NOTE}}],
        "id": "12345678-1234-1234-1234-123456789012",
        # a clock is no text: with its microseconds it can pass a Luhn test by chance
        "changed_at": {"note": "2026-12-01T20:00:00.123455+00:00"},
    }
    out = _sql(review.rig, "select app.redact_card_json(%s::jsonb)", json.dumps(doc))
    assert out["note"] == MASKED_NOTE
    assert out["payments"][0] == {
        "method": "transfer",
        "reference": "4242424242424241",
        "reversal": {"note": MASKED_NOTE},
    }
    assert out["payments"][1]["reference"] == "************4241"
    assert out["lines"][0]["note"] == MASKED_NOTE
    assert out["lines"][0]["discount"]["note"] == MASKED_NOTE
    assert out["id"] == doc["id"]
    assert out["changed_at"] == doc["changed_at"]


# The stored rows --------------------------------------------------------------------------------


MASK_EVENTS = """select count(*) from public.audit_log
                 where tenant_id = %s and action = 'pos.card_numbers_masked'"""
AUDIT_DIGEST = """select md5(string_agg(a::text, ',' order by a.id)) from public.audit_log a
                  where tenant_id = %s"""
GUARDS = (
    ("audit_log", "audit_log_no_row_mutation"),
    ("pos_payment", "guard_fact_update"),
    ("pos_order_line", "guard_fact_update"),
    ("pos_order_event", "no_row_mutation"),
    ("pos_cash_movement", "no_row_mutation"),
    ("payment", "mask_provider_ref"),  # #912: it would mask the raw copy these tests plant
)


def _raw(rig: Rig, sql: str, *args: object) -> Any:
    """Run `sql` as only the database owner can, the guards of GUARDS lifted around it, as the
    migration does around its one call (no function may lift them)."""
    conn = rig.conn
    conn.execute("set local role postgres")
    for table, trigger in GUARDS:
        conn.execute(f"alter table public.{table} disable trigger {trigger}")
    row = conn.execute(sql, args).fetchone() if sql.startswith("select") else None
    if row is None and not sql.startswith("select"):
        conn.execute(sql, args)
    for table, trigger in GUARDS:
        conn.execute(f"alter table public.{table} enable trigger {trigger}")
    conn.commit()
    return row[0] if row else None


def _mask(rig: Rig) -> Any:
    return _raw(rig, "select app.mask_stored_card_numbers()")


def _owner(rig: Rig, query: str, *args: object) -> Any:
    rig.conn.execute("set local role postgres")
    row = rig.conn.execute(query, args).fetchone()
    rig.conn.commit()
    return row[0] if row else None


class Stored:
    def __init__(self, rig: Rig) -> None:
        self.rig = rig
        tablet = rig.device()
        self.cashier = rig.person("cashier")
        order = paid_order(rig, tablet, self.cashier, on(DAY), 2000)
        pay = order.payments[0].model_copy(update={"method": p.PaymentMethod.transfer})
        event = p.OrderEvent(
            id=uuid4(), kind=p.OrderEventKind.opened, at=order.opened_at, by=self.cashier,
            device_id=tablet, note="ok",
        )  # fmt: skip
        # TM-2153: every act on the order's own day, so the push reaches the server on it
        self.order = edited(order, payments=[pay], events=[event], note="mesa")
        answer = rig.push(tablet, orders=[self.order])
        assert all(r.code is None for r in answer.results), answer
        shift = a_shift(tablet, rig.here, self.cashier, closed=False)
        self.movement = p.CashMovement(
            id=uuid4(), shift_id=shift.id, kind=p.CashMovementKind.cash_out, amount=2000,
            reason_code="cambio", created_at=at(50), created_by=self.cashier, device_id=tablet,
            note="ok",
        )  # fmt: skip
        answer = rig.push(tablet, shifts=[shift], cash=[self.movement], sent=SENT)
        assert all(r.code is None for r in answer.results), answer
        self.event = self.order.events[0].id
        self.line = self.order.lines[0].id
        self.pay = self.order.payments[0].id
        self.raw_audit = uuid4()

    def make_raw(self) -> None:
        rig = self.rig
        _raw(rig, "update public.pos_payment set reference = %s where id = %s", CARD, self.pay)
        _raw(rig, "update public.pos_payment set reversal_note = null where id = %s", self.pay)
        _raw(rig, "update public.pos_order set note = %s where id = %s", RAW_NOTE, self.order.id)
        _raw(rig, "update public.pos_order_line set note = %s where id = %s", RAW_NOTE, self.line)
        _raw(rig, "update public.pos_order_event set note = %s where id = %s", RAW_NOTE, self.event)
        _raw(
            rig,
            "update public.pos_cash_movement set note = %s where id = %s",
            RAW_NOTE,
            self.movement.id,
        )
        _raw(
            rig,
            "update public.payment set provider_ref = %s where external_id = %s",
            CARD,
            str(self.pay),
        )
        _raw(
            rig,
            "update public.expense set description = %s where cash_movement_id = %s",
            RAW_NOTE,
            self.movement.id,
        )
        raw_doc = json.dumps(
            {"payments": [{"method": "transfer", "reference": CARD}], "note": RAW_NOTE}
        )
        _raw(
            rig,
            """insert into public.audit_log
                 (id, tenant_id, actor_kind, action, entity_type, entity_id, before, after)
               values (%s, %s, 'system', 'pos_order.push_merged', 'pos_order', %s,
                       %s::jsonb, %s::jsonb)""",
            self.raw_audit,
            rig.tenant,
            self.order.id,
            raw_doc,
            raw_doc,
        )

    def column(self, table: str, column: str, row: UUID) -> Any:
        return _owner(self.rig, f"select {column} from public.{table} where id = %s", row)


def test_the_migration_function_masks_every_stored_copy_and_says_so_once(review: Review) -> None:
    rig = review.rig
    s = Stored(rig)
    s.make_raw()
    assert s.column("pos_payment", "reference", s.pay) == CARD

    events_before = _owner(rig, MASK_EVENTS, rig.tenant)
    counts = _mask(rig)

    assert s.column("pos_payment", "reference", s.pay) == "**** **** **** 4242"
    for table, row in (
        ("pos_order", s.order.id),
        ("pos_order_line", s.line),
        ("pos_order_event", s.event),
        ("pos_cash_movement", s.movement.id),
    ):
        assert s.column(table, "note", row) == MASKED_NOTE, table
    assert (
        counts["pos_order"] >= 1 and counts["pos_cash_movement"] >= 1 and counts["audit_log"] >= 1
    )
    sold = _owner(rig, "select provider_ref from public.payment where external_id = %s", str(s.pay))
    assert sold == "**** **** **** 4242"  # the sales copy of the reference
    description = _owner(
        rig, "select description from public.expense where cash_movement_id = %s", s.movement.id
    )
    assert description == MASKED_NOTE  # the cash-out's expense copies the note
    assert "reference_redacted" in s.column("pos_order", "flags", s.order.id)
    assert "reference_redacted" in s.column("pos_cash_movement", "flags", s.movement.id)

    audit = _owner(rig, "select after from public.audit_log where id = %s", s.raw_audit)
    assert audit["note"] == MASKED_NOTE
    assert audit["payments"][0]["reference"] == "**** **** **** 4242"
    left = _owner(
        rig,
        "select count(*) from public.audit_log where tenant_id = %s and after::text like %s",
        rig.tenant,
        "%4242 4242 4242 4242%",
    )
    assert left == 0

    events = _owner(rig, MASK_EVENTS, rig.tenant)
    assert events == events_before + 1  # one event for the tenant, counts only


def test_running_the_migration_function_twice_changes_nothing_the_second_time(
    review: Review,
) -> None:
    rig = review.rig
    s = Stored(rig)
    s.make_raw()
    _mask(rig)
    snapshot = _owner(rig, AUDIT_DIGEST, rig.tenant)

    again = _mask(rig)

    assert again == {}
    assert snapshot == _owner(rig, AUDIT_DIGEST, rig.tenant)


def test_the_append_only_guards_are_back_after_the_function_ran(review: Review) -> None:
    rig = review.rig
    s = Stored(rig)
    s.make_raw()
    _mask(rig)
    for query, args in (
        ("update public.audit_log set action = 'x' where id = %s", (s.raw_audit,)),
        ("update public.pos_order_event set note = 'x' where id = %s", (s.event,)),
        ("update public.pos_cash_movement set note = 'x' where id = %s", (s.movement.id,)),
        ("update public.pos_payment set reference = 'x' where id = %s", (s.pay,)),
        ("update public.pos_order_line set name = 'x' where id = %s", (s.line,)),
    ):
        rig.conn.execute("set local role postgres")
        with pytest.raises(Exception, match=r"append-only|cannot change once written"):
            rig.conn.execute(query, args)
        rig.conn.rollback()


def test_a_clean_database_has_nothing_to_mask_and_writes_no_event(review: Review) -> None:
    rig = review.rig
    Stored(rig)
    before = _owner(rig, "select count(*) from public.audit_log")
    assert _mask(rig) == {}
    assert before == _owner(rig, "select count(*) from public.audit_log")
