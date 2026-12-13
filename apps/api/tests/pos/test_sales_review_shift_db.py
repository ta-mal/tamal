"""#349 with #293 (contract v0.8, section 5.9): a held cash shift on the real held list and `clear`.

- The list answers `Page[ReviewItem]`: the shift is a `shift` row of its location, sorted with the
  orders by business date then id, paged by the same cursor, filtered by the same dates.
- `clear` with `shift` calls `app.pos_shift_clear_conflict` through `writes.idempotent`: one audit
  row, a replay answers the first answer, another body under the same key is `409`.
- The refusals map as the contract says: `409 version_conflict` (a clearance moves the version by
  one) then `409 not_held`, `422` for a decision that does not fit, `404` for another location's
  shift, `403` for a role that may not.
- Who may (`sales_rules`, under `ownerdate`): a manager who took part in the shift (opened or
  closed it, in any value a tablet sent, or made the standing recount, v0.8.1, or named in any
  value since evicted, `pos_shift.took_part`), one whose PIN is
  unproven behind it, or one with no staff row linked at its location (every manager until
  #157) may not; under `managersall` they may.
"""

from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import at
from review_rig import DAY, IVAN, LUPITA, OWNER, REVIEW, Review, error, review
from test_shift_conflict_db import SENT, closed, opened, pushed, stored_shift
from test_shift_recount_db import recount

from mermia_api.pos import sales_rules
from mermia_api.pos.sales_rules import WhoMay
from tamal_contracts import pos as p
from tamal_contracts import sales_review as s

pytestmark = [pytest.mark.db]
__all__ = ["review"]

FLOAT, COUNTED = 100000, 115000
PICKED: dict[str, Any] = {"opening_float": FLOAT, "counted_cash": COUNTED}
CLEARED, REFUSED = "pos_shift.conflict_cleared", "pos_shift.conflict_refused"
OWN = "cannot_clear_own_hold"


def held_shift(
    review: Review, *, closer: UUID | None = None, proven: bool = True
) -> tuple[p.Shift, int]:
    """A closed shift of `here` whose other tablet then sent an earlier close of 0.00 (by
    `closer`, a new cashier by default): held `sync_conflict`, the 0.00 close kept. `proven`:
    each tablet has its person's PIN session, so no other flag is raised."""
    rig = review.rig
    own, other = rig.device(), rig.device()
    cashier, late = rig.person("cashier"), closer or rig.person("cashier")
    if proven:
        rig.push(own, sessions=[rig.session(own, cashier, at(-40))])
        rig.push(other, sessions=[rig.session(other, late, at(-40))])
    shift = closed(opened(uuid4(), own, cashier, FLOAT, rig), 60, cashier, COUNTED)
    rig.push(own, shifts=[shift], sent=SENT)
    (result,) = rig.push(other, shifts=[closed(shift, 50, late, 0)], sent=SENT).results
    assert p.SyncFlag.sync_conflict in result.flags
    assert (p.SyncFlag.identity_unverified in result.flags) is not proven
    return shift, seq_of(review, shift.id)


def seq_of(review: Review, shift_id: UUID) -> int:
    seq: int = review.one("select change_seq from public.pos_shift where id = %s", shift_id)
    return seq


def held(review: Review, shift_id: UUID) -> bool:
    return bool(
        review.one(
            "select 'sync_conflict' = any(flags) from public.pos_shift where id = %s", shift_id
        )
    )


def listed_ids(review: Review, user: UUID = OWNER, **params: Any) -> list[UUID]:
    answer = review.get(user, REVIEW, **params)
    assert answer.status_code == 200, answer.text
    return [UUID(r.get("order_id") or r["shift_id"]) for r in answer.json()["items"]]


def test_a_held_shift_is_a_shift_row_listed_and_paged_with_the_orders(review: Review) -> None:
    shift, seq = held_shift(review)
    order, _ = review.held()
    row = review.rows(OWNER)[shift.id]
    item = s.ShiftReviewItem.model_validate(row)
    assert (item.kind, item.location_id, item.business_date) == (
        "shift",
        shift.location_id,
        shift.business_date,
    )
    assert (item.status, item.reason, item.held_because) == (
        p.ShiftStatus.closed, s.ReviewReason.held, s.HoldCause.sync_conflict,
    )  # fmt: skip
    # what stands while held: the kept opening and the kept (earliest) close
    assert (item.opening_float, item.counted_cash, item.change_seq) == (FLOAT, 0, seq)
    assert sorted(r.close.counted_cash for r in item.received if r.close) == [0, COUNTED]
    assert (item.action, item.can_act, item.cannot_act_es) == (s.ReviewAction.clear, True, None)
    assert item.why_es == s.WHY_SHIFT_ES

    every = listed_ids(review)
    assert every.index(shift.id) < every.index(order.id)  # by business date: the shift is older
    walked, cursor = [], None
    while True:
        page = review.get(OWNER, REVIEW, limit=1, **({"cursor": cursor} if cursor else {}))
        assert page.status_code == 200, page.text
        body = page.json()
        walked += [UUID(r.get("order_id") or r["shift_id"]) for r in body["items"]]
        if (cursor := body["next_cursor"]) is None:
            break
    assert walked == every
    assert shift.id not in listed_ids(review, start=DAY.isoformat())
    until = listed_ids(review, end=shift.business_date.isoformat())  # the seed has older rows
    assert shift.id in until and order.id not in until
    assert shift.id not in listed_ids(review, location_id=str(review.rig.there))


def test_another_locations_shift_is_not_found(review: Review) -> None:
    shift, seq = held_shift(review)
    assert shift.id not in listed_ids(review, IVAN)  # manager of Polanco only
    theirs = review.clear_shift(IVAN, shift.id, seq, **PICKED)
    unknown = review.clear_shift(OWNER, uuid4(), seq, **PICKED)
    assert error(theirs) == error(unknown) == (404, "not_found", "No lo encontramos.")
    assert theirs.json()["error"]["message"] == unknown.json()["error"]["message"]
    assert held(review, shift.id) and review.audit(REFUSED, shift.id) == []


def test_the_owner_clears_a_held_shift_once(review: Review) -> None:
    shift, seq = held_shift(review)
    first = review.clear_shift(OWNER, shift.id, seq, key="shift-1", **PICKED)
    assert first.status_code == 200, first.text
    assert first.json() == {"order_id": str(shift.id), "outcome": "cleared", "still_listed": None}
    again = review.clear_shift(OWNER, shift.id, seq, key="shift-1", **PICKED)
    assert (again.status_code, again.json()) == (200, first.json())
    other = review.clear_shift(
        OWNER, shift.id, seq, key="shift-1", opening_float=FLOAT, counted_cash=0
    )
    assert error(other)[:2] == (409, "idempotency_conflict")
    (cleared,) = review.audit(CLEARED, shift.id)
    assert cleared[0] == OWNER and cleared[1]["counted_cash"] == COUNTED
    assert not held(review, shift.id) and shift.id not in review.rows(OWNER)
    assert (
        review.one("select resolved_counted_cash from public.pos_shift where id = %s", shift.id)
        == COUNTED
    )
    # a clearance moves the version by one: the old version is stale, the new one not held
    assert seq_of(review, shift.id) == seq + 1
    changed = "Esta caja cambió desde que la viste. Revísala otra vez."
    assert error(review.clear_shift(OWNER, shift.id, seq, **PICKED)) == (
        409,
        "version_conflict",
        changed,
    )
    gone = "Esta caja ya no está en revisión. Actualiza la lista."
    assert error(review.clear_shift(OWNER, shift.id, seq + 1, **PICKED)) == (409, "not_held", gone)


def test_a_decision_that_does_not_fit_the_shift_is_refused(review: Review) -> None:
    shift, seq = held_shift(review)
    order, order_seq = review.held()
    bad = "validation_error"
    assert error(review.clear_shift(OWNER, shift.id, seq)) == (
        422,
        bad,
        "Elige el fondo y el corte que valen.",
    )
    no_count = review.clear_shift(OWNER, shift.id, seq, opening_float=FLOAT, counted_cash=None)
    assert error(no_count) == (422, bad, "Escribe el corte que vale.")
    unsent = review.clear_shift(OWNER, shift.id, seq, opening_float=FLOAT, counted_cash=99999)
    assert error(unsent) == (
        422,
        bad,
        "Ningún dispositivo mandó ese monto. Escribe por qué es el correcto.",
    )
    on_order = review._decide(OWNER, order.id, order_seq, "clear", None, shift=PICKED)
    assert error(on_order) == (422, bad, "Esta venta no es una caja.")
    assert error(review.acknowledge(OWNER, shift.id, seq))[:2] == (404, "not_found")
    assert held(review, shift.id) and review.audit(CLEARED, shift.id) == []
    why = review.clear_shift(
        OWNER, shift.id, seq, opening_float=FLOAT, counted_cash=99999, reason="Conté otra vez"
    )
    assert why.status_code == 200, why.text
    assert review.one("select resolved_reason from public.pos_shift where id = %s", shift.id) == (
        "Conté otra vez"
    )


def test_support_reads_but_never_clears_a_shift(review: Review) -> None:
    shift, seq = held_shift(review)
    support = review.user("support")
    row = review.rows(support)[shift.id]
    assert (row["can_act"], row["cannot_act_es"]) == (False, s.ROLE_NOT_ALLOWED_ES)
    refused = review.clear_shift(support, shift.id, seq, **PICKED)
    # no `sales.review` (#344): refused by the permission, so no audit row
    assert error(refused) == (403, "forbidden", "No tienes permiso para hacer esto.")
    assert review.audit(REFUSED, shift.id) == []
    assert held(review, shift.id)


# Who may: ownerdate (shipped) and managersall ----------------------------------------------------


def test_an_unlinked_manager_clears_no_shift_until_157(review: Review) -> None:
    shift, seq = held_shift(review)
    unlinked = sales_rules.UNLINKED
    row = review.rows(LUPITA)[shift.id]
    assert (row["can_act"], row["cannot_act_es"]) == (False, unlinked.message_es)
    assert error(review.clear_shift(LUPITA, shift.id, seq, **PICKED)) == (
        403,
        OWN,
        unlinked.message_es,
    )
    assert review.audit(REFUSED, shift.id) == [(LUPITA, {"reason": "unlinked"})]
    assert review.clear_shift(OWNER, shift.id, seq, **PICKED).status_code == 200


def test_a_manager_who_closed_the_shift_may_not_clear_it(review: Review) -> None:
    mine = review.linked_staff(LUPITA)
    shift, seq = held_shift(review, closer=mine)  # Lupita's PIN sent the 0.00 close
    row = review.rows(LUPITA)[shift.id]
    assert (row["can_act"], row["cannot_act_es"]) == (False, s.CANNOT_CLEAR_OWN_ES)
    assert error(review.clear_shift(LUPITA, shift.id, seq, **PICKED)) == (
        403,
        OWN,
        s.CANNOT_CLEAR_OWN_ES,
    )
    assert review.audit(REFUSED, shift.id) == [(LUPITA, {"reason": "own_hold"})]
    assert held(review, shift.id)
    assert review.clear_shift(OWNER, shift.id, seq, **PICKED).status_code == 200


def test_a_manager_whose_recount_was_pushed_out_took_part(review: Review) -> None:
    """#365 (v0.8.1): on a shared tablet Lupita's recount stands, then another cashier's recount
    holds the shift and takes the tablet's slot in `received`. Lupita is named only in
    `recount`: she took part. The list offers her count (`values_of`), and the owner picks it
    without a reason, since a tablet sent it."""
    rig = review.rig
    tablet, mine = rig.device(), review.linked_staff(LUPITA)
    cashier, other = rig.person("cashier"), rig.person("cashier")
    rig.push(tablet, sessions=[rig.session(tablet, w, at(-40)) for w in (cashier, mine, other)])
    shift = closed(opened(uuid4(), tablet, cashier, FLOAT, rig), 60, cashier, COUNTED)
    assert pushed(rig, tablet, shift) == ("applied", [])
    assert pushed(rig, tablet, recount(shift, 62, mine, COUNTED - 200)) == ("merged", [])
    later = recount(shift, 64, other, COUNTED - 400)
    assert pushed(rig, tablet, later) == ("merged", [p.SyncFlag.sync_conflict])
    stored = stored_shift(rig, shift.id)
    assert stored.recount is not None and stored.recount.close is not None
    assert stored.recount.close.by == mine
    assert mine not in {r.close.by for r in stored.received if r.close}
    seq = seq_of(review, shift.id)

    row = review.rows(LUPITA)[shift.id]
    assert (row["can_act"], row["cannot_act_es"]) == (False, s.CANNOT_CLEAR_OWN_ES)
    listed = s.ShiftReviewItem.model_validate(review.rows(OWNER)[shift.id]).received
    assert stored.recount in listed
    assert error(review.clear_shift(LUPITA, shift.id, seq, **PICKED)) == (
        403,
        OWN,
        s.CANNOT_CLEAR_OWN_ES,
    )
    assert review.audit(REFUSED, shift.id) == [(LUPITA, {"reason": "own_hold"})]
    picked: dict[str, Any] = {"opening_float": FLOAT, "counted_cash": COUNTED - 200}
    answer = review.clear_shift(OWNER, shift.id, seq, **picked)
    assert answer.status_code == 200, answer.text
    assert not held(review, shift.id)


def test_a_manager_whose_close_was_evicted_still_took_part(review: Review) -> None:
    """#349 round 4: on a shared tablet Lupita's close is the tablet's latest, then the cashier's
    next close takes that slot (#362 keeps a tablet's first and latest only). No stored value
    names her any more, but `pos_shift.took_part` does: under `ownerdate` she is refused."""
    rig = review.rig
    tablet, mine = rig.device(), review.linked_staff(LUPITA)
    cashier = rig.person("cashier")
    rig.push(tablet, sessions=[rig.session(tablet, w, at(-40)) for w in (cashier, mine)])
    shift = closed(opened(uuid4(), tablet, cashier, FLOAT, rig), 60, cashier, COUNTED)
    assert pushed(rig, tablet, shift)[0] == "applied"
    pushed(rig, tablet, closed(shift, 62, mine, COUNTED - 200))
    pushed(rig, tablet, closed(shift, 64, cashier, COUNTED - 400))
    stored = stored_shift(rig, shift.id)
    assert held(review, shift.id)
    assert mine not in sales_rules.shift_staff(stored)  # evicted from every stored value
    assert mine in review.one("select took_part from public.pos_shift where id = %s", shift.id)
    seq = seq_of(review, shift.id)

    row = review.rows(LUPITA)[shift.id]
    assert (row["can_act"], row["cannot_act_es"]) == (False, s.CANNOT_CLEAR_OWN_ES)
    assert error(review.clear_shift(LUPITA, shift.id, seq, **PICKED)) == (
        403,
        OWN,
        s.CANNOT_CLEAR_OWN_ES,
    )
    assert review.audit(REFUSED, shift.id) == [(LUPITA, {"reason": "own_hold"})]
    assert held(review, shift.id)


def test_a_linked_manager_clears_another_persons_shift(review: Review) -> None:
    review.linked_staff(LUPITA)
    shift, seq = held_shift(review)
    assert review.rows(LUPITA)[shift.id]["can_act"] is True
    answer = review.clear_shift(LUPITA, shift.id, seq, **PICKED)
    assert answer.status_code == 200, answer.text
    assert [a[0] for a in review.audit(CLEARED, shift.id)] == [LUPITA]


def test_a_shift_an_unproven_pin_holds_is_for_an_owner_or_admin(review: Review) -> None:
    review.linked_staff(LUPITA)
    shift, seq = held_shift(review, proven=False)
    unverified = sales_rules.UNVERIFIED
    assert review.rows(LUPITA)[shift.id]["cannot_act_es"] == unverified.message_es
    assert error(review.clear_shift(LUPITA, shift.id, seq, **PICKED)) == (
        403,
        OWN,
        unverified.message_es,
    )
    admin = review.user("admin")
    assert review.clear_shift(admin, shift.id, seq, **PICKED).status_code == 200


def test_under_managersall_an_unlinked_manager_clears_a_shift(
    review: Review, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sales_rules, "WHO_MAY", WhoMay.managersall)
    shift, seq = held_shift(review, proven=False)
    assert review.rows(LUPITA)[shift.id]["can_act"] is True
    assert review.clear_shift(LUPITA, shift.id, seq, **PICKED).status_code == 200
