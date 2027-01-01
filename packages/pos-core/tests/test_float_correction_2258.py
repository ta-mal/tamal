"""TM-2258 (ERMO, 2027-01-01, "fondo-corregir"): a person fixes a mistyped opening float on Caja.

- The shift's own `opening_float` never changes; each correction is a fact added by id and never
  rewritten (`Shift.float_corrections`), whatever the order of arrival (rule 1).
- The float that stands: a resolution's, else the latest correction with no flags (by `at`, then
  id), else the shift's (rule 2).
- The server judges a new correction: it stands when its person may reopen (`pos.reopen`) and
  typed their PIN on the pushing device, or a manager who may reopen allowed it with a proof of
  this very correction (the reason as the tablet sent it, before #912 masks it). Anything else is
  stored with its own flags and never stands; flags a device sends are ignored (rule 3).
- The shift's flags follow the corrections on every push; past the cap the new ones are dropped
  and the shift is held (rule 4).
- A close summed from a corrected float is no foreign float (rule 5); a push without the held
  corrections keeps them (rule 6); the corte sums from the float that stands and names the
  correction (rule 7); it is no cash movement (rule 8); 0 is a float (rule 9).

Money in centavos: 5000 is $50.00, 50000 is $500.00.
"""

import itertools
from dataclasses import replace
from functools import partial
from typing import Any
from uuid import UUID

from pos_documents import (
    CASHIER,
    DEVICE0,
    LOC,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    VERIFIER_KEY,
    WAITER,
    at,
    shift,
    shift_close,
)
from test_flags_shifts_and_push import CHECKED

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.pos import FLOAT_CORRECTIONS_MAX, SyncFlag
from tamal_contracts.sync import PushRequest, as_json
from tamal_pos_core import UNCHECKED, merge_shift, standing_float
from tamal_pos_core.context import PushContext
from tamal_pos_core.push import StoredDocuments, merge_push
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shift_values import floats_the_shift_had

OTHER_TABLET = UUID(int=21)
TYPED, RIGHT = 5000, 50000
REASON = "Error de captura"
KEYS = PROOF_KEYS
_report = partial(shift_report, location_name="Centro", shifts=[], names={})


def _session(n: int, who: UUID, device: UUID) -> p.PinSession:
    session_id = UUID(int=6_000 + n)
    message = pin.session_message(session_id, who, device, at(0))
    return p.PinSession(
        id=session_id,
        staff_id=who,
        device_id=device,
        started_at=at(0),
        proof=pin.prove(KEYS[who], message),
    )


SESSIONS = [
    _session(n, who, device)
    for n, (who, device) in enumerate(
        itertools.product((WAITER, CASHIER, MANAGER), (DEVICE0, OTHER_TABLET))
    )
]


def ctx(minute: float, device: UUID = DEVICE0) -> PushContext:
    return replace(
        CHECKED,
        device_id=device,
        proof_keys=KEYS,
        pin_sessions=[s for s in SESSIONS if s.device_id == device],
        staff=STAFF,
        received_at=at(minute * 60),
    )


def merged(stored: p.Shift | None, pushed: p.Shift, context: PushContext) -> p.Shift:
    document = merge_shift(stored, pushed, context).document
    assert document is not None  # stored, never refused
    return document


def fix_proof(
    approver: UUID,
    fix: p.FloatCorrection,
    *,
    device: UUID = DEVICE0,
    amount: int | None = None,
    reason: str | None = None,
) -> str:
    message = pin.float_correction_authorization_message(
        approver,
        device,
        shift().id,
        fix.at,
        correction_id=fix.id,
        by=fix.by,
        opening_float=fix.opening_float if amount is None else amount,
        reason=fix.reason if reason is None else reason,
    )
    return pin.prove(KEYS[approver], message)


def fix(
    n: int,
    by: UUID = MANAGER,
    *,
    t: float = 120,
    amount: int = RIGHT,
    reason: str = REASON,
    approver: UUID | None = None,
    device: UUID = DEVICE0,
    **fields: object,
) -> p.FloatCorrection:
    made = p.FloatCorrection(
        id=UUID(int=7_000 + n), at=at(t), by=by, opening_float=amount, reason=reason
    )
    if approver is not None:
        made = made.model_copy(
            update={
                "authorized_by": approver,
                "authorization_proof": fix_proof(approver, made, device=device),
            }
        )
    return made.model_copy(update=fields)


def opened() -> p.Shift:
    """Beto opened his drawer typing $50.00: he meant $500.00."""
    return merged(None, shift(opening_float=TYPED), ctx(1))


def fixed(*fixes: p.FloatCorrection, t: float = 180, **fields: Any) -> p.Shift:
    return shift(t=t, opening_float=TYPED, float_corrections=list(fixes), **fields)


# Rule 2: the float that stands ---------------------------------------------------------------


def test_the_standing_float_is_the_latest_correction_with_no_flags() -> None:
    bare = shift(opening_float=TYPED)
    assert standing_float(bare) == TYPED
    first, later = fix(1, t=60, amount=40000), fix(2, t=120, amount=RIGHT)
    flagged = fix(3, t=240, amount=1, flags=[SyncFlag.permission_missing])
    one = bare.model_copy(update={"float_corrections": [later, flagged, first]})
    assert standing_float(one) == RIGHT  # the flagged one never stands, however late
    # the same instant: by id as text
    tie = fix(4, t=120, amount=30000)
    two = bare.model_copy(update={"float_corrections": [tie, later]})
    assert standing_float(two) == (30000 if str(tie.id) > str(later.id) else RIGHT)


def test_a_resolution_wins_over_a_correction() -> None:
    resolution = p.ShiftResolution(at=at(300), by=MANAGER, opening_float=70000, counted_cash=None)
    doc = shift(opening_float=TYPED, float_corrections=[fix(1)], resolution=resolution)
    assert standing_float(doc) == 70000


def test_zero_is_a_float() -> None:
    doc = merged(opened(), fixed(fix(1, amount=0)), ctx(3))
    assert standing_float(doc) == 0 and doc.float_corrections[0].flags == []


# Rule 3: who may correct ----------------------------------------------------------------------


def test_a_manager_corrects_alone_in_her_pin_session() -> None:
    doc = merged(opened(), fixed(fix(1)), ctx(3))
    assert doc.opening_float == TYPED  # as opened, for ever
    assert [c.flags for c in doc.float_corrections] == [[]]
    assert standing_float(doc) == RIGHT
    assert SyncFlag.float_corrected in doc.flags
    assert SyncFlag.permission_missing not in doc.flags
    assert SyncFlag.identity_unverified not in doc.flags


def test_a_cashier_corrects_with_a_managers_pin() -> None:
    doc = merged(opened(), fixed(fix(1, CASHIER, approver=MANAGER)), ctx(3))
    assert [c.flags for c in doc.float_corrections] == [[]]
    assert standing_float(doc) == RIGHT and SyncFlag.float_corrected in doc.flags


def test_a_cashier_alone_is_stored_flagged_and_does_not_stand() -> None:
    doc = merged(opened(), fixed(fix(1, CASHIER)), ctx(3))
    assert [c.flags for c in doc.float_corrections] == [[SyncFlag.permission_missing]]
    assert standing_float(doc) == TYPED
    assert SyncFlag.permission_missing in doc.flags
    assert SyncFlag.float_corrected not in doc.flags


def test_an_approver_who_may_not_reopen_does_not_make_it_stand() -> None:
    doc = merged(opened(), fixed(fix(1, WAITER, approver=CASHIER)), ctx(3))
    assert [c.flags for c in doc.float_corrections] == [[SyncFlag.permission_missing]]
    assert standing_float(doc) == TYPED


def test_a_proof_for_another_amount_or_reason_does_not_check() -> None:
    base = fix(1, CASHIER)
    for proof in (fix_proof(MANAGER, base, amount=60000), fix_proof(MANAGER, base, reason="Otro")):
        forged = base.model_copy(update={"authorized_by": MANAGER, "authorization_proof": proof})
        doc = merged(opened(), fixed(forged), ctx(3))
        assert [c.flags for c in doc.float_corrections] == [[SyncFlag.identity_unverified]]
        assert standing_float(doc) == TYPED
        assert SyncFlag.identity_unverified in doc.flags


def test_a_recount_proof_never_passes_for_a_correction() -> None:
    base = fix(1, CASHIER)
    message = pin.recount_authorization_message(
        MANAGER, DEVICE0, shift().id, base.at, by=CASHIER, counted_cash=RIGHT, reason=REASON
    )
    forged = base.model_copy(
        update={"authorized_by": MANAGER, "authorization_proof": pin.prove(KEYS[MANAGER], message)}
    )
    doc = merged(opened(), fixed(forged), ctx(3))
    assert doc.float_corrections[0].flags == [SyncFlag.identity_unverified]


def test_a_manager_with_no_proof_or_a_proof_with_no_manager_is_flagged() -> None:
    no_proof = fix(1, CASHIER, authorized_by=MANAGER)
    signed = fix(2, CASHIER, approver=MANAGER)
    no_manager = signed.model_copy(update={"authorized_by": None})
    # a manager's own correction carrying a stray proof is held too
    stray = fix(3, MANAGER).model_copy(update={"authorization_proof": signed.authorization_proof})
    for one in (no_proof, no_manager, stray):
        doc = merged(opened(), fixed(one), ctx(3))
        assert SyncFlag.identity_unverified in doc.float_corrections[0].flags, one
        assert standing_float(doc) == TYPED


def test_no_pin_session_on_the_pushing_device_is_identity_unverified() -> None:
    # Marisol's session is on the other tablet only
    context = replace(ctx(3), pin_sessions=[s for s in SESSIONS if s.staff_id != MANAGER])
    doc = merged(opened(), fixed(fix(1)), context)
    assert doc.float_corrections[0].flags == [SyncFlag.identity_unverified]
    assert standing_float(doc) == TYPED


def test_flags_a_device_sends_are_ignored_for_a_new_correction() -> None:
    claims_clean = fix(1, CASHIER, flags=[])
    claims_held = fix(2, MANAGER, t=60, flags=[SyncFlag.permission_missing])
    doc = merged(opened(), fixed(claims_clean, claims_held), ctx(3))
    by_id = {c.id: c.flags for c in doc.float_corrections}
    assert by_id == {claims_clean.id: [SyncFlag.permission_missing], claims_held.id: []}


def test_unchecked_staff_and_proofs_check_nothing() -> None:
    context = replace(ctx(3), staff=None, proof_keys=UNCHECKED)
    doc = merged(opened(), fixed(fix(1, WAITER, authorized_by=CASHIER)), context)
    assert doc.float_corrections[0].flags == [] and standing_float(doc) == RIGHT


def test_the_managers_proof_signs_the_reason_as_typed_before_it_is_masked() -> None:
    typed = "Error de captura, tarjeta 4242 4242 4242 4242"
    doc = merged(opened(), fixed(fix(1, CASHIER, approver=MANAGER, reason=typed)), ctx(3))
    (kept,) = doc.float_corrections
    assert kept.flags == [] and "4242 4242 4242 4242" not in kept.reason
    assert SyncFlag.reference_redacted in doc.flags
    assert standing_float(doc) == RIGHT


def test_a_correction_on_a_new_shift_is_judged_too() -> None:
    doc = merged(None, fixed(fix(1, CASHIER)), ctx(3))
    assert doc.float_corrections[0].flags == [SyncFlag.permission_missing]
    good = merged(None, fixed(fix(2)), ctx(3))
    assert good.float_corrections[0].flags == [] and standing_float(good) == RIGHT


# Rules 1, 4 and 6: added by id, kept as stored -------------------------------------------------


def test_a_held_correction_stays_exactly_as_stored() -> None:
    held = merged(opened(), fixed(fix(1, CASHIER)), ctx(3))
    assert [c.flags for c in held.float_corrections] == [[SyncFlag.permission_missing]]
    rewritten = fix(1, MANAGER, amount=90000, flags=[])
    again = merged(held, fixed(rewritten, t=240), ctx(5))
    assert again.float_corrections == held.float_corrections
    assert standing_float(again) == TYPED


def test_a_push_without_the_corrections_keeps_them() -> None:
    held = merged(opened(), fixed(fix(1)), ctx(3))
    later = merged(held, shift(t=600, opening_float=TYPED), ctx(10))
    assert later.float_corrections == held.float_corrections
    assert standing_float(later) == RIGHT and SyncFlag.float_corrected in later.flags


def test_the_opening_float_never_changes() -> None:
    held = merged(opened(), fixed(fix(1)), ctx(3))
    moved = merged(held, shift(t=600, opening_float=RIGHT, float_corrections=[]), ctx(10))
    assert moved.opening_float == TYPED and standing_float(moved) == RIGHT


def test_any_order_of_arrival_ends_the_same() -> None:
    mine = fixed(fix(1, t=120), t=180)  # Marisol on tablet 0
    theirs = fixed(
        fix(2, CASHIER, t=150, amount=45000, approver=MANAGER, device=OTHER_TABLET), t=200
    )
    wrong = fixed(fix(3, WAITER, t=160, amount=1), t=210)  # a waiter alone on tablet 0
    pushes = [(mine, DEVICE0), (theirs, OTHER_TABLET), (wrong, DEVICE0)]
    ends = []
    for order in itertools.permutations(pushes):
        doc = opened()
        for minute, (pushed, device) in enumerate(order, start=3):
            doc = merged(doc, pushed, ctx(minute, device))
        ends.append((doc.float_corrections, doc.flags, standing_float(doc)))
    assert all(end == ends[0] for end in ends)
    corrections, flags, standing = ends[0]
    assert [c.flags for c in corrections] == [[], [], [SyncFlag.permission_missing]]
    assert standing == 45000  # the latest that stands: 14:02:30
    assert {SyncFlag.float_corrected, SyncFlag.permission_missing} <= set(flags)


def test_past_the_cap_the_held_stay_and_the_new_are_dropped() -> None:
    full = [fix(n, t=60 + n) for n in range(FLOAT_CORRECTIONS_MAX)]
    held = merged(opened(), fixed(*full[:10]), ctx(3))
    held = merged(held, fixed(*full[10:]), ctx(4))
    assert len(held.float_corrections) == FLOAT_CORRECTIONS_MAX
    assert SyncFlag.permission_missing not in held.flags
    over = merged(held, fixed(fix(99, t=30)), ctx(5))
    assert over.float_corrections == held.float_corrections
    assert SyncFlag.permission_missing in over.flags


# Rule 5: a close after a correction -----------------------------------------------------------


def _close_from(float_: int, counted: int, t: float = 600) -> p.ShiftClose:
    close = shift_close(t, counted)
    return close.model_copy(update={"opening_float": float_})


def test_a_close_summed_from_the_corrected_float_is_no_foreign_float() -> None:
    held = merged(opened(), fixed(fix(1)), ctx(3))
    assert RIGHT in floats_the_shift_had(held)
    closed = merged(held, fixed(close=_close_from(RIGHT, RIGHT), t=600), ctx(11))
    assert SyncFlag.totals_mismatch not in closed.flags
    # the correction and the close in one push too
    together = merged(opened(), fixed(fix(1), close=_close_from(RIGHT, RIGHT), t=600), ctx(11))
    assert SyncFlag.totals_mismatch not in together.flags
    # a float no one ever had still is
    foreign = merged(held, fixed(close=_close_from(12345, RIGHT), t=600), ctx(11))
    assert SyncFlag.totals_mismatch in foreign.flags


def _no_manager_session(minute: float) -> PushContext:
    return replace(ctx(minute), pin_sessions=[s for s in SESSIONS if s.staff_id != MANAGER])


def test_a_close_summed_from_a_flagged_correction_is_a_foreign_float() -> None:
    # review fix 1: only a correction that stands gives the shift a float; Marisol's correction
    # with no PIN session on the tablet is flagged, so a close summed from it goes to review
    held = merged(opened(), fixed(fix(1)), _no_manager_session(3))
    assert held.float_corrections[0].flags == [SyncFlag.identity_unverified]
    assert RIGHT not in floats_the_shift_had(held)
    later = merged(held, fixed(close=_close_from(RIGHT, RIGHT), t=600), ctx(11))
    assert SyncFlag.totals_mismatch in later.flags
    # the flagged correction and the close in one push
    together = merged(
        opened(), fixed(fix(1), close=_close_from(RIGHT, RIGHT), t=600), _no_manager_session(11)
    )
    assert together.float_corrections[0].flags == [SyncFlag.identity_unverified]
    assert SyncFlag.totals_mismatch in together.flags
    # one that stands is no foreign float, in one push or two
    good = merged(opened(), fixed(fix(1), close=_close_from(RIGHT, RIGHT), t=600), ctx(11))
    assert good.float_corrections[0].flags == []
    assert SyncFlag.totals_mismatch not in good.flags


# Review fix 2: a resolution always wins ---------------------------------------------------------


def test_with_a_resolution_no_correction_raises_float_corrected() -> None:
    resolution = p.ShiftResolution(at=at(300), by=MANAGER, opening_float=70000, counted_cash=None)
    held = merged(opened(), fixed(fix(1)), ctx(3))
    assert SyncFlag.float_corrected in held.flags
    cleared = held.model_copy(update={"resolution": resolution})
    again = merged(cleared, fixed(fix(2, t=200), t=240), ctx(5))
    assert [c.flags for c in again.float_corrections] == [[], []]
    assert standing_float(again) == 70000
    assert SyncFlag.float_corrected not in again.flags


# Review fixes 4 and 5: a correction after the count, or off the clock ---------------------------


def _both_orders(correction_at: float) -> list[tuple[p.Shift, p.ShiftReport]]:
    """Marisol's correction on tablet 0 and Beto's close on the other tablet (summed from the
    float he knew, as opened; the close is at 14:10), pushed in each order: the documents as
    merged (less `received`, which records when each push arrived) and their cortes."""
    correction = (fixed(fix(1, t=correction_at), t=correction_at), DEVICE0)
    close = (fixed(close=_close_from(TYPED, TYPED), t=600), OTHER_TABLET)
    ends = []
    for order in ([correction, close], [close, correction]):
        doc = opened()
        for minute, (pushed, device) in enumerate(order, start=12):
            doc = merged(doc, pushed, ctx(minute, device))
        ends.append((doc, _report(doc, [], [])))
    return ends


def test_a_correction_and_the_close_end_the_same_in_either_order() -> None:
    # review round 2: the rule is read from the document on every merge, never frozen at arrival
    for correction_at in (300, 650):  # before the close (14:05), after it (14:10:50)
        (first, first_report), (second, second_report) = _both_orders(correction_at)
        assert first.model_dump(exclude={"received"}) == second.model_dump(exclude={"received"})
        arrival = {"shift": {"received"}}  # the report carries the shift, `received` too
        assert first_report.model_dump(exclude=arrival) == second_report.model_dump(exclude=arrival)
        assert [c.flags for c in first.float_corrections] == [[]]  # no arrival-time flag


def test_an_honest_correct_then_close_stands_in_either_order() -> None:
    for doc, report in _both_orders(300):
        assert standing_float(doc) == RIGHT and report.opening_float == RIGHT
        assert report.float_correction == doc.float_corrections[0]
        assert SyncFlag.float_corrected in doc.flags
        assert SyncFlag.shift_closed not in doc.flags


def test_a_correction_dated_after_the_close_never_counts_in_either_order() -> None:
    for doc, report in _both_orders(650):
        assert standing_float(doc) == TYPED and report.opening_float == TYPED
        assert report.float_correction is None and report.float_corrected_from is None
        assert SyncFlag.shift_closed in doc.flags  # the office clears the float
        assert SyncFlag.float_corrected not in doc.flags
        assert RIGHT not in floats_the_shift_had(doc)


def test_a_close_summed_from_a_correction_dated_after_it_is_a_foreign_float() -> None:
    held = merged(opened(), fixed(fix(1, t=650), t=650), ctx(11))
    closed = merged(held, fixed(close=_close_from(RIGHT, RIGHT), t=600), ctx(12))
    assert SyncFlag.totals_mismatch in closed.flags
    together = merged(opened(), fixed(fix(1, t=650), close=_close_from(RIGHT, RIGHT)), ctx(12))
    assert SyncFlag.totals_mismatch in together.flags
    # summed from one dated before it: no foreign float, in one push or two
    fine = merged(
        merged(opened(), fixed(fix(1, t=550)), ctx(10)),
        fixed(close=_close_from(RIGHT, RIGHT), t=600),
        ctx(12),
    )
    assert SyncFlag.totals_mismatch not in fine.flags
    one = merged(opened(), fixed(fix(1, t=550), close=_close_from(RIGHT, RIGHT)), ctx(12))
    assert SyncFlag.totals_mismatch not in one.flags


def test_a_reset_clock_close_gives_no_instant_to_judge_corrections_by() -> None:
    # a close dated long before the opening (a reset clock, #296) is kept flagged with none held;
    # a correction after its bogus instant is no correction after the count
    tolerance = ctx(3).clock_skew_tolerance.total_seconds()
    reset = _close_from(TYPED, TYPED, t=-3 * tolerance)
    doc = merged(opened(), fixed(fix(1), close=reset), ctx(3))
    assert doc.close == reset and SyncFlag.clock_skew in doc.flags
    assert doc.float_corrections[0].flags == [] and standing_float(doc) == RIGHT
    assert SyncFlag.shift_closed not in doc.flags
    later = merged(merged(opened(), fixed(close=reset), ctx(3)), fixed(fix(1), t=200), ctx(4))
    assert standing_float(later) == RIGHT and SyncFlag.shift_closed not in later.flags


def test_a_new_correction_long_before_the_opening_is_clock_skew() -> None:
    # the tolerance is 5 minutes: 2x before `opened_at` is still the tablets' spread
    tolerance = ctx(3).clock_skew_tolerance.total_seconds()
    edge = merged(opened(), fixed(fix(1, t=-2 * tolerance + 1)), ctx(3))
    assert SyncFlag.clock_skew not in edge.float_corrections[0].flags
    doc = merged(opened(), fixed(fix(1, t=-2 * tolerance - 1)), ctx(3))
    assert SyncFlag.clock_skew in doc.float_corrections[0].flags
    assert standing_float(doc) == TYPED and SyncFlag.clock_skew in doc.flags


def test_a_new_correction_past_the_servers_clock_is_clock_skew() -> None:
    tolerance = ctx(3).clock_skew_tolerance.total_seconds()
    doc = merged(opened(), fixed(fix(1, t=180 + tolerance + 1), t=180), ctx(3))
    assert SyncFlag.clock_skew in doc.float_corrections[0].flags
    assert standing_float(doc) == TYPED and SyncFlag.clock_skew in doc.flags
    # with no server clock known, only the opening bounds it
    unknown = replace(ctx(3), received_at=None)
    free = merged(opened(), fixed(fix(1, t=180 + tolerance + 1), t=180), unknown)
    assert SyncFlag.clock_skew not in free.float_corrections[0].flags


def test_an_opening_dated_past_the_servers_clock_does_not_bound_a_correction() -> None:
    # review round 2, as `merge._before`: then the opening's clock is the wrong one
    tolerance = ctx(3).clock_skew_tolerance.total_seconds()
    ahead = at(180 + tolerance + 3600)  # an hour past the server's clock at 14:03
    future = merged(None, shift(opening_float=TYPED, opened_at=ahead), ctx(1))
    doc = merged(future, fixed(fix(1), opened_at=ahead), ctx(3))
    assert doc.float_corrections[0].flags == [] and standing_float(doc) == RIGHT
    # an opening within the tolerance of the server's clock still bounds it
    near_s = 180 + tolerance
    near = at(near_s)
    held = merged(None, shift(opening_float=TYPED, opened_at=near), ctx(3))
    early = merged(held, fixed(fix(1, t=near_s - 2 * tolerance - 1), opened_at=near), ctx(3))
    assert SyncFlag.clock_skew in early.float_corrections[0].flags


# Rules 7 and 8: the corte, and no cash movement -----------------------------------------------


def test_the_corte_sums_from_the_corrected_float_and_names_the_correction() -> None:
    held = merged(opened(), fixed(fix(1, CASHIER, approver=MANAGER)), ctx(3))
    closed = merged(held, fixed(close=_close_from(RIGHT, RIGHT), t=600), ctx(11))
    report = _report(closed, [], [])
    assert report.opening_float == RIGHT
    assert report.expected_cash == RIGHT and report.difference == 0  # no false "Sobra"
    assert report.float_correction == closed.float_corrections[0]
    assert report.float_corrected_from == TYPED
    names = {CASHIER: "Beto", MANAGER: "Marisol"}
    named = shift_report(closed, [], [], location_name="Centro", shifts=[], names=names)
    assert {CASHIER, MANAGER} <= set(named.staff_names)


def test_the_corte_names_no_correction_when_none_or_a_resolution_stands() -> None:
    plain = _report(opened(), [], [])
    assert (plain.float_correction, plain.float_corrected_from) == (None, None)
    flagged = merged(opened(), fixed(fix(1, CASHIER)), ctx(3))
    report = _report(flagged, [], [])
    assert (report.opening_float, report.float_correction, report.float_corrected_from) == (
        TYPED,
        None,
        None,
    )
    resolution = p.ShiftResolution(at=at(300), by=MANAGER, opening_float=70000, counted_cash=None)
    cleared = merged(opened(), fixed(fix(1)), ctx(3)).model_copy(update={"resolution": resolution})
    resolved = _report(cleared, [], [])
    assert (resolved.opening_float, resolved.float_correction) == (70000, None)
    assert resolved.float_corrected_from is None


def test_a_correction_is_no_cash_movement() -> None:
    request = PushRequest(
        device_id=DEVICE0,
        location_id=LOC,
        sent_at=at(180),
        shifts=as_json([fixed(fix(1))]),
        pin_sessions=as_json([s for s in SESSIONS if s.device_id == DEVICE0]),
    )
    done = merge_push(request, StoredDocuments(), ctx(3))
    assert done.cash_movements == []
    (doc,) = done.shifts
    assert standing_float(doc) == RIGHT


def test_the_verifier_key_is_the_test_devices() -> None:
    """The keys above are device 0's (`pos_documents`): a guard on the fixtures themselves."""
    assert (
        pin.proof_key(VERIFIER_KEY, pin.pin_key("4321", MANAGER.bytes, pin.MIN_ITERATIONS))
        == (KEYS[MANAGER])
    )
