"""#349 round 4: the held list and "took part" fail safe for a cash shift.

- One stored shift the contract can't read (a later contract tightening, a backfill) is left off
  the list and logged at ERROR with its ids only; every other row is served, and the cursor walk
  still reaches all of them.
- `pos_shift.took_part` is append-only and bounded: a write can't set it, and a shift that would
  name more than 64 people keeps 64 and is for an owner or admin from then on.
"""

import logging
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import at
from review_rig import LUPITA, OWNER, REVIEW, Review, review
from test_sales_review_shift_db import held_shift

from mermia_api.pos import sales_rules
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db]
__all__ = ["review"]


def walk(review: Review, limit: int) -> list[UUID]:
    ids, cursor = [], None
    while True:
        params: dict[str, Any] = {"limit": limit, **({"cursor": cursor} if cursor else {})}
        page = review.get(OWNER, REVIEW, **params)
        assert page.status_code == 200, page.text
        body = page.json()
        ids += [UUID(r.get("order_id") or r["shift_id"]) for r in body["items"]]
        if (cursor := body["next_cursor"]) is None:
            return ids


def test_a_shift_the_contract_cant_read_is_left_off_and_the_rest_is_served(
    review: Review, caplog: pytest.LogCaptureFixture
) -> None:
    shifts = sorted((held_shift(review)[0].id for _ in range(3)), key=lambda i: i.bytes)
    bad, good = shifts[:2], shifts[2]  # the first two in list order: a page of only bad rows
    order, _ = review.held()
    for shift_id in bad:
        review.admin.execute(
            """update public.pos_shift set received = received || '[{"bogus": 1}]'::jsonb
               where id = %s""",
            (shift_id,),
        )
    with caplog.at_level(logging.ERROR):
        every = walk(review, 100)
    assert good in every and order.id in every
    assert not set(bad) & set(every)
    assert walk(review, 1) == every  # no page ends early on the rows left off
    logged = [r for r in caplog.records if r.levelno == logging.ERROR and "left off" in r.message]
    assert {str(i) for i in bad} <= {w for r in logged for w in r.message.replace(",", " ").split()}
    assert all("bogus" not in r.message and str(review.rig.tenant) in r.message for r in logged)


def test_took_part_is_written_by_the_database_only(review: Review) -> None:
    shift, _ = held_shift(review)
    named = review.one("select took_part from public.pos_shift where id = %s", shift.id)
    assert shift.opened_by in named
    with pytest.raises(psycopg.errors.InsufficientPrivilege, match="took_part"):
        review.admin.execute(
            "update public.pos_shift set took_part = '{}' where id = %s", (shift.id,)
        )


def test_a_shift_that_named_too_many_people_is_for_an_owner(review: Review) -> None:
    review.linked_staff(LUPITA)  # linked, and in no value of the shift
    shift, _ = held_shift(review)
    assert review.rows(LUPITA)[shift.id]["can_act"] is True
    close = shift.close
    assert close is not None
    many = [
        p.ShiftReceived(
            device_id=None, received_at=at(70), close=close.model_copy(update={"by": UUID(int=i)})
        )
        for i in range(1, 71)
    ]
    review.admin.execute(
        "update public.pos_shift set received = received || %s::jsonb where id = %s",
        ("[" + ",".join(r.model_dump_json() for r in many) + "]", shift.id),
    )
    stored = review.admin.execute(
        "select cardinality(took_part), took_part_overflow from public.pos_shift where id = %s",
        (shift.id,),
    ).fetchone()
    assert stored == (64, True)
    row = review.rows(LUPITA)[shift.id]
    assert (row["can_act"], row["cannot_act_es"]) == (False, sales_rules.UNVERIFIED.message_es)
    assert review.rows(OWNER)[shift.id]["can_act"] is True
