"""#312: ERMO's two open rules, each answer tested (`mermia_api.pos.sales_rules`).

1. Who may: `ownerdate` (shipped) keeps a manager from clearing a hold on an order they worked on
   and from setting the Tamal start date; `managersall` lets an owner, admin or manager do both.
2. No date: `warn` (shipped) counts no POS sale and says so; `autostart` counts from the first
   pairing (pairing a location's first tablet writes the automatic date) and a removed date goes
   back to it.
"""

import datetime as dt
from collections.abc import Iterator

import pytest
from pairing_rig import CENTRO, OWNER, POLANCO, TENANT, Pairing, pairing
from review_rig import CUTOVERS, DAY, LUPITA, REVIEW, Review, error, review
from sales_rig import gap, on, paid_order

from mermia_api.pos import sales_rules
from mermia_api.pos.sales_rules import NoDate, WhoMay
from tamal_contracts import sales_review as s

pytestmark = [pytest.mark.db]
__all__ = ["review"]


def _rule(
    monkeypatch: pytest.MonkeyPatch, who: WhoMay | None = None, no_date: NoDate | None = None
) -> None:
    if who is not None:
        monkeypatch.setattr(sales_rules, "WHO_MAY", who)
    if no_date is not None:
        monkeypatch.setattr(sales_rules, "NO_DATE", no_date)


def test_the_shipped_rules_are_the_stricter_pair() -> None:
    assert sales_rules.WHO_MAY is WhoMay.ownerdate
    assert sales_rules.NO_DATE is NoDate.warn


# 1. Who may ------------------------------------------------------------------------------------


def test_ownerdate_a_manager_never_clears_a_hold_on_an_order_they_worked_on(
    review: Review,
) -> None:
    mine, mine_seq = review.held(by=review.linked_staff(LUPITA))
    # not `identity_unverified`, which is an owner's or admin's (test_sales_review_own_hold_db)
    theirs, theirs_seq = review.permission_held(DAY + dt.timedelta(days=1))
    rows = review.rows(LUPITA)
    assert (rows[mine.id]["can_act"], rows[mine.id]["cannot_act_es"]) == (
        False, s.CANNOT_CLEAR_OWN_ES,
    )  # fmt: skip
    assert rows[theirs.id]["can_act"] is True
    assert review.rows(OWNER)[mine.id]["can_act"] is True

    assert error(review.clear(LUPITA, mine.id, mine_seq)) == (
        403, "cannot_clear_own_hold", s.CANNOT_CLEAR_OWN_ES,
    )  # fmt: skip
    assert review.audit("pos_sales.hold_refused", mine.id) == [(LUPITA, {"reason": "own_hold"})]
    assert gap(review.rig, mine.id) == "held: identity_unverified"
    assert review.clear(LUPITA, theirs.id, theirs_seq).status_code == 200
    assert review.clear(OWNER, mine.id, mine_seq).status_code == 200


def test_ownerdate_only_an_owner_or_admin_sets_the_date(review: Review) -> None:
    here = review.rig.here
    read = review.get(LUPITA, f"{CUTOVERS}/{here}").json()
    assert (read["can_set"], read["cannot_set_es"]) == (False, s.CANNOT_SET_ES)
    assert error(review.put_date(LUPITA, here, dt.date(2026, 10, 20))) == (
        403, "role_not_allowed", s.CANNOT_SET_ES,
    )  # fmt: skip
    [(actor, after)] = review.audit("pos_sales.cutover_refused", here)
    assert (actor, after["reason"]) == (LUPITA, "role")
    assert review.one(
        "select cutover_date from public.pos_sales_cutover where location_id = %s", here
    ) == dt.date(2026, 10, 12)

    admin = review.user("admin")
    assert review.get(admin, f"{CUTOVERS}/{here}").json()["can_set"] is True
    assert review.put_date(admin, here, dt.date(2026, 10, 20)).status_code == 200


def test_managersall_a_manager_clears_their_own_hold_and_sets_the_date(
    review: Review, monkeypatch: pytest.MonkeyPatch
) -> None:
    _rule(monkeypatch, who=WhoMay.managersall)
    mine, seq = review.held(by=review.linked_staff(LUPITA))
    assert review.rows(LUPITA)[mine.id]["can_act"] is True
    assert review.clear(LUPITA, mine.id, seq).status_code == 200

    here = review.rig.here
    assert review.get(LUPITA, f"{CUTOVERS}/{here}").json()["can_set"] is True
    moved = review.put_date(LUPITA, here, dt.date(2026, 10, 20))
    assert moved.status_code == 200, moved.text
    assert moved.json()["status"] == "set"


# 2. No date ------------------------------------------------------------------------------------


def _drop_date(review: Review) -> None:
    review.admin.execute(
        "delete from public.pos_sales_cutover where location_id = %s", (review.rig.here,)
    )


def test_warn_no_date_counts_no_pos_sale_and_says_so(review: Review) -> None:
    _drop_date(review)
    tablet = review.rig.device()
    order = paid_order(review.rig, tablet, review.rig.person("cashier"), on(DAY), 2800)
    review.rig.push(tablet, orders=[order])
    assert gap(review.rig, order.id) == "before cut-over"

    here = review.rig.here
    read = s.LocationCutover.model_validate(review.get(OWNER, f"{CUTOVERS}/{here}").json())
    assert (read.status, read.cutover_date, read.pos_counts_from) == (
        s.CutoverStatus.not_set, None, None,
    )  # fmt: skip
    assert read.warning_es == s.WARNING_NOT_SET_ES
    assert order.id not in review.rows(OWNER)  # before-cut-over rows only on request
    row = review.rows(OWNER, include_before_cutover="true")[order.id]
    assert (row["reason"], row["action"], row["can_act"], row["cannot_act_es"]) == (
        "before_cutover", None, False, None,
    )  # fmt: skip
    removed = review.put_date(OWNER, here, None)  # nothing to remove: unchanged
    assert (removed.status_code, removed.json()["status"]) == (200, "not_set")
    assert review.get(OWNER, REVIEW).status_code == 200


def test_autostart_a_removed_date_goes_back_to_the_first_pairing(
    review: Review, monkeypatch: pytest.MonkeyPatch
) -> None:
    _rule(monkeypatch, no_date=NoDate.autostart)
    here = review.rig.here
    review.rig.device()  # created 2026-11-03 (push_rig.PAIRED): the first at here
    set_ = review.put_date(OWNER, here, dt.date(2026, 10, 20))
    assert set_.json()["status"] == "set"

    back = review.put_date(OWNER, here, None)
    assert back.status_code == 200, back.text
    read = s.LocationCutover.model_validate(back.json())
    assert read.status is s.CutoverStatus.from_first_pairing
    assert read.cutover_date is None
    assert read.pos_counts_from == read.first_paired_on == dt.date(2026, 11, 3)
    assert read.warning_es == s.WARNING_FROM_FIRST_PAIRING_ES


@pytest.fixture
def qr(db_url: str) -> Iterator[Pairing]:
    with pairing(db_url) as rig:
        try:
            yield rig
        finally:
            rig.admin.execute("set session_replication_role = replica")
            rig.admin.execute(
                "delete from public.audit_log where tenant_id = %s and entity_id = any(%s)"
                " and action like 'pos_sales.%%'",
                (TENANT, [POLANCO, CENTRO]),
            )
            rig.admin.execute(
                "delete from public.pos_sales_cutover where location_id = %s", (POLANCO,)
            )
            rig.admin.execute(
                "delete from public.pos_sales_cutover_pending where location_id = %s", (POLANCO,)
            )
            rig.admin.execute("set session_replication_role = origin")


def _pair(qr: Pairing, location: str) -> None:
    loc = POLANCO if location == "polanco" else CENTRO
    answer = qr.pair(qr.code(loc))
    assert answer.status_code == 201, answer.text


def test_warn_pairing_writes_no_date(qr: Pairing) -> None:
    _pair(qr, "polanco")
    assert qr.one("select count(*) from public.pos_sales_cutover where location_id = %s",
                  (POLANCO,)) == 0  # fmt: skip
    read = qr.api.get(f"{CUTOVERS}/{POLANCO}", headers=qr.bearer(OWNER)).json()
    assert (read["status"], read["pos_counts_from"]) == ("not_set", None)
    assert read["first_paired_on"] is not None


def test_autostart_pairing_the_first_tablet_starts_counting(
    qr: Pairing, monkeypatch: pytest.MonkeyPatch
) -> None:
    _rule(monkeypatch, no_date=NoDate.autostart)
    _pair(qr, "polanco")
    read = s.LocationCutover.model_validate(
        qr.api.get(f"{CUTOVERS}/{POLANCO}", headers=qr.bearer(OWNER)).json()
    )
    assert read.status is s.CutoverStatus.from_first_pairing
    assert read.pos_counts_from == read.first_paired_on is not None
    after = qr.one(
        "select after from public.audit_log where action = 'pos_sales.cutover_autostart'"
        " and entity_id = %s",
        (POLANCO,),
    )
    assert read.pos_counts_from is not None
    assert after == {"cutover_date": read.pos_counts_from.isoformat(), "rule": "autostart"}

    _pair(qr, "centro")  # Centro already stored POS orders: a person picks its date
    assert qr.one("select count(*) from public.pos_sales_cutover where location_id = %s",
                  (CENTRO,)) == 0  # fmt: skip


def test_autostart_pairing_finishes_the_locations_re_count_after_its_commit(
    qr: Pairing, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The pairing's date goes the way a person's move goes (TM-314): the date commits, then
    the location's pending re-count runs on its own connection. Here a removed date's re-count
    was left pending (a failed chunk) and keeps SR batches of those days out until it is done."""
    _rule(monkeypatch, no_date=NoDate.autostart)
    qr.admin.execute(
        """insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
           values (%s, %s, %s, %s)""",
        (TENANT, POLANCO, dt.date(2027, 1, 4), dt.date(2027, 1, 10)),
    )
    _pair(qr, "polanco")
    assert qr.one("select count(*) from public.pos_sales_cutover where location_id = %s",
                  (POLANCO,)) == 1  # fmt: skip
    assert qr.one("select count(*) from public.pos_sales_cutover_pending where location_id = %s",
                  (POLANCO,)) == 0, "the re-count was left for the hourly job"  # fmt: skip
