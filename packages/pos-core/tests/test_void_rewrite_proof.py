"""#620: a void the server holds changes only with a new PIN proof (contract 03 section 5.1
rule 2c, section 5.7).

A manager allowed a waiter to void a sent taco as waste (`was_prepared` true) at second 10, on
device 0, and the server holds it. A device that pushes an earlier void of that line, or one at
the same instant that sorts first, would replace it under "the earliest stands". That void is
asked for the same proof as a first void; without it the server keeps the one it holds and
flags the order `identity_unverified`. It refuses nothing.
"""

import datetime as dt
from dataclasses import replace
from itertools import permutations

from pos_documents import (
    CTX,
    DEVICE0,
    LOC,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    authorization,
    edit,
    event,
    line,
    order,
    pin_session,
    uid,
    void,
    with_line,
)

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRequest, as_json
from tamal_pos_core import PushContext, StoredDocuments, merge_order, merge_push
from tamal_pos_core.merge_voids import MergeSight

L1 = uid(2, 1)
SUB_MS = dt.timedelta(microseconds=500)
ANA = pin_session(1, WAITER, t=0)
"""The waiter typed her PIN on device 0 at second 0."""
CHECKED = replace(CTX, device_id=DEVICE0, proof_keys=PROOF_KEYS, staff=STAFF, pin_sessions=[ANA])


def _void(t: float, *, proof_t: float | None = None, was_prepared: bool = False) -> p.LineVoid:
    """The waiter's void at second `t`, allowed by the manager; with the manager's proof made
    at second `proof_t` (None: no proof)."""
    proof = None if proof_t is None else authorization(MANAGER, "void", L1, t=proof_t)
    return void(t, by=WAITER, authorized_by=MANAGER, was_prepared=was_prepared).model_copy(
        update={"authorization_proof": proof}
    )


BASE = order([line(1), line(2, t=1)])
SENT = edit(BASE, 5, lines=[x.model_copy(update={"sent_at": at(5)}) for x in BASE.lines])
WASTE = _void(10, proof_t=10, was_prepared=True)


def _voided(document: p.Order, held: p.LineVoid, t: float) -> p.Order:
    return edit(document, t, lines=with_line(document, L1, void=held))


def _held() -> p.Order:
    merged = merge_order(None, _voided(SENT, WASTE, 10), CHECKED)
    assert merged.result.flags == [] and merged.document is not None
    return merged.document


def _push(stored: p.Order, rewrite: p.LineVoid) -> tuple[p.LineVoid | None, list[SyncFlag]]:
    """The void the server holds for the taco after the push, and the order's flags."""
    merged = merge_order(stored, _voided(SENT, rewrite, 20), CHECKED)
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    assert merged.document.flags == merged.result.flags
    return merged.document.lines[0].void, merged.result.flags


def test_an_earlier_void_with_no_proof_does_not_replace_the_held_one() -> None:
    kept, flags = _push(_held(), _void(8, was_prepared=False))
    assert kept == WASTE
    assert flags == [SyncFlag.identity_unverified]


def test_a_proof_for_another_instant_or_line_does_not_count() -> None:
    for rewrite in (
        _void(8, proof_t=10),  # the held void's proof, reused at another instant
        _void(8, proof_t=8).model_copy(
            update={"authorization_proof": authorization(MANAGER, "void", uid(2, 2), t=8)}
        ),
    ):
        kept, flags = _push(_held(), rewrite)
        assert (kept, flags) == (WASTE, [SyncFlag.identity_unverified]), rewrite


def test_a_void_at_the_same_instant_that_sorts_first_needs_a_proof_too() -> None:
    """Same `at`: the one whose JSON sorts first would stand, so `false` beats `true`. The
    held void's own proof checks for it (the proof names the line, the device and the instant,
    not the reason or `was_prepared`), so it is no new proof: a device that kept it cannot turn
    the waste into a dish back in stock with it."""
    reused = _void(10, proof_t=10, was_prepared=False)
    kept, flags = _push(_held(), reused)
    assert (kept, flags) == (WASTE, [SyncFlag.identity_unverified])
    other_reason = WASTE.model_copy(update={"reason_code": "a_typo"})
    kept, flags = _push(_held(), other_reason)
    assert (kept, flags) == (WASTE, [SyncFlag.identity_unverified])
    # someone with no session on the device, whose id sorts before the waiter's
    stranger = void(10, by=uid(0, 10), was_prepared=True)
    kept, flags = _push(_held(), stranger)
    assert (kept, flags) == (WASTE, [SyncFlag.identity_unverified])


def _respelled(proof: str) -> str:
    """The same proof bytes in another base64 spelling: the last letter's two spare bits."""
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    last = alphabet.index(proof[-2])
    return proof[:-2] + alphabet[last ^ 1] + "="


def test_nothing_at_the_held_voids_millisecond_replaces_it() -> None:
    """Whatever proved the held void proves another one at its millisecond: no new proof."""
    assert WASTE.authorization_proof is not None
    respelled = _respelled(WASTE.authorization_proof)
    assert pin.unb64(respelled) == pin.unb64(WASTE.authorization_proof)
    far_west = WASTE.at.astimezone(dt.timezone(dt.timedelta(hours=-12)))
    cases = [
        WASTE.model_copy(update={"was_prepared": False}),
        WASTE.model_copy(update={"was_prepared": False, "at": far_west}),
    ]
    for rewrite in cases:
        assert (_push(_held(), rewrite)) == (WASTE, [SyncFlag.identity_unverified]), rewrite
    # Since #626 the offset of `at` orders nothing (rule 2), and the respelled proof sorts after
    # the held one, so this void never stood: nothing is asked (the contract now refuses that
    # spelling anyway).
    respelled_void = WASTE.model_copy(
        update={"was_prepared": False, "at": far_west, "authorization_proof": respelled}
    )
    assert _push(_held(), respelled_void) == (WASTE, [])
    # earlier, but within the same millisecond: the proof message counts whole milliseconds
    late_in_ms = _void(10, was_prepared=True).model_copy(update={"at": at(10) + SUB_MS})
    proof = pin.prove(
        PROOF_KEYS[MANAGER],
        pin.authorization_message(MANAGER, DEVICE0, "void", L1, late_in_ms.at),
    )
    late_in_ms = late_in_ms.model_copy(update={"authorization_proof": proof})
    held = merge_order(None, _voided(SENT, late_in_ms, 10), CHECKED).document
    assert held is not None and held.flags == []
    earlier = late_in_ms.model_copy(update={"was_prepared": False, "at": at(10)})
    assert (
        pin.instant_ms(earlier.at) == pin.instant_ms(late_in_ms.at) and earlier.at < late_in_ms.at
    )
    merged = merge_order(held, _voided(SENT, earlier, 20), CHECKED)
    assert merged.document is not None and merged.document.lines[0].void == late_in_ms
    assert merged.result.flags == [SyncFlag.identity_unverified]


def test_a_void_proven_by_a_session_alone_is_no_new_proof_at_its_millisecond() -> None:
    """The manager voids the taco as waste in her own session, with nobody to authorize it.
    The same session would prove a void with other words at that instant."""
    ctx = replace(CHECKED, pin_sessions=[ANA, pin_session(2, MANAGER, t=0)])
    own = void(10, by=MANAGER, was_prepared=True)
    held = merge_order(None, _voided(SENT, own, 10), ctx).document
    assert held is not None and held.flags == []
    rewrite = own.model_copy(update={"was_prepared": False})
    merged = merge_order(held, _voided(SENT, rewrite, 20), ctx)
    assert merged.document is not None and merged.document.lines[0].void == own
    assert merged.result.flags == [SyncFlag.identity_unverified]


def test_an_order_named_twice_in_one_push_is_asked_the_same() -> None:
    held = _held()
    request = PushRequest(
        device_id=DEVICE0,
        location_id=LOC,
        sent_at=at(20),
        orders=as_json([_voided(SENT, _void(8, proof_t=10), 20), _voided(SENT, _void(9), 21)]),
    )
    merged = merge_push(request, StoredDocuments(orders={held.id: held}), CHECKED)
    assert [r.flags for r in merged.results] == [[SyncFlag.identity_unverified]] * 2
    assert merged.orders[0].lines[0].void == WASTE


def test_the_held_void_sent_back_cut_to_the_millisecond_is_no_change() -> None:
    """A tablet that keeps times to the millisecond pushes the whole order again: the held void
    comes back with its `at` cut (and maybe its proof spelled otherwise). Nothing changed."""
    exact = WASTE.model_copy(update={"at": at(10) + SUB_MS})
    exact = exact.model_copy(
        update={
            "authorization_proof": pin.prove(
                PROOF_KEYS[MANAGER],
                pin.authorization_message(MANAGER, DEVICE0, "void", L1, exact.at),
            )
        }
    )
    held = merge_order(None, _voided(SENT, exact, 10), CHECKED).document
    assert held is not None and exact.authorization_proof is not None
    far_west = dt.timezone(dt.timedelta(hours=-12))
    for proof in (exact.authorization_proof, _respelled(exact.authorization_proof)):
        # #626 item 9: cut, and cut and written in another offset
        for cut_at in (at(10), at(10).astimezone(far_west)):
            cut = exact.model_copy(update={"at": cut_at, "authorization_proof": proof})
            merged = merge_order(held, _voided(SENT, cut, 10), CHECKED)
            assert merged.document is not None and merged.document.lines[0].void == exact
            assert merged.result.flags == [], (proof, cut_at)


def test_a_session_already_open_does_not_prove_an_earlier_void_with_no_authorizer() -> None:
    """Rule 2c since #626: the manager's open session vouches for any void of hers, so an
    earlier one that turns her waste into a dish back in stock needs a PIN typed for it
    (`test_void_replacement_rules`)."""
    ctx = replace(CHECKED, pin_sessions=[ANA, pin_session(2, MANAGER, t=0)])
    own = void(10, by=MANAGER, was_prepared=True)
    held = merge_order(None, _voided(SENT, own, 10), ctx).document
    assert held is not None
    earlier = void(9, by=MANAGER, was_prepared=False)
    merged = merge_order(held, _voided(SENT, earlier, 20), ctx)
    assert merged.document is not None and merged.document.lines[0].void == own
    assert merged.result.flags == [SyncFlag.identity_unverified]


def test_two_voids_in_one_millisecond_by_different_people_keep_the_first_to_arrive() -> None:
    ctx = replace(CHECKED, pin_sessions=[ANA, pin_session(2, MANAGER, t=0)])
    hers, his = void(10, by=WAITER, authorized_by=None), void(10, by=MANAGER, was_prepared=True)
    for first, second in ((hers, his), (his, hers)):
        held = merge_order(None, _voided(SENT, first, 10), ctx).document
        assert held is not None and SyncFlag.identity_unverified not in held.flags
        merged = merge_order(held, _voided(SENT, second, 20), ctx).document
        assert merged is not None and merged.lines[0].void == first
        # #626 item 9: the second is held back, flagged, when it would have stood (it sorts
        # first); one that sorts after the held void never stood, so it is asked nothing
        would_stand = min(first, second, key=lambda v: v.model_dump_json()) == second
        assert (SyncFlag.identity_unverified in merged.flags) == would_stand, second


def test_an_earlier_void_with_its_own_proof_stands() -> None:
    proven = _void(8, proof_t=8, was_prepared=False)
    kept, flags = _push(_held(), proven)
    assert (kept, flags) == (proven, [])


def test_a_later_void_never_stood_so_nothing_is_asked() -> None:
    kept, flags = _push(_held(), _void(30, was_prepared=False))
    assert (kept, flags) == (WASTE, [])


def test_the_held_void_stays_on_every_later_push() -> None:
    held = _held()
    first = merge_order(held, _voided(SENT, _void(8), 20), CHECKED).document
    assert first is not None
    again = merge_order(first, _voided(SENT, _void(8), 30), CHECKED).document
    assert again is not None and again.lines[0].void == WASTE
    assert again.flags == [SyncFlag.identity_unverified]


def test_the_rest_of_the_push_is_merged() -> None:
    held = _held()
    more = _voided(SENT, _void(8), 20)
    more = edit(more, 20, lines=[*more.lines, line(3, t=20)])
    merged = merge_order(held, more, CHECKED).document
    assert merged is not None
    assert [x.id for x in merged.lines] == [L1, uid(2, 2), uid(2, 3)]
    assert merged.lines[0].void == WASTE


def test_whole_pushes_end_the_same_whatever_the_order_when_each_void_is_proven() -> None:
    """Two proven voids from one device: the earliest stands, in any order of arrival."""
    first, second = _void(8, proof_t=8), _void(10, proof_t=10, was_prepared=True)
    held = merge_order(None, SENT, CHECKED).document
    assert held is not None
    for one, two in permutations([first, second]):
        a = merge_order(held, _voided(SENT, one, 20), CHECKED).document
        assert a is not None
        b = merge_order(a, _voided(SENT, two, 30), CHECKED).document
        assert b is not None
        assert (b.lines[0].void, b.flags) == (first, [])


def test_a_whole_push_keeps_the_held_void_and_answers_with_the_flag() -> None:
    held = _held()
    request = PushRequest(
        device_id=DEVICE0,
        location_id=LOC,
        sent_at=at(20),
        pin_sessions=as_json([ANA]),
        orders=as_json([_voided(SENT, _void(8), 20)]),
    )
    ctx: PushContext = replace(CHECKED, pin_sessions=[])
    merged = merge_push(request, StoredDocuments(orders={held.id: held}), ctx)
    assert [r.flags for r in merged.results] == [[], [SyncFlag.identity_unverified]]
    assert merged.orders[0].lines[0].void == WASTE


def _merged_at(document: p.Order, t: float) -> p.Order:
    """The order merged into another at second `t`, its `merged_out` event by the waiter, who
    is in at device 0 (the event itself is proven)."""
    out = event(50, "merged_out", t=t, by=WAITER)
    return edit(document, t, merged_into_order_id=uid(9, 2), events=[*document.events, out])


def _with_copy(t: float, held: p.Order | None = None) -> MergeSight:
    """The push also brings the other order, with its `merged_in` event and a new, sent copy of
    the taco at second `t` (#626: else the merge moved nothing); `held`: what the server held
    for the merged order."""
    copy = line(10, t=t).model_copy(update={"sent_at": at(t)})
    merged_in = event(51, "merged_in", t=t, by=WAITER)
    target = order([copy], id=uid(9, 2), folio="A-0002", events=[merged_in])
    return MergeSight(orders={target.id: target}, held={} if held is None else {held.id: held})


def test_a_merge_dated_at_the_held_void_does_not_turn_it_not_prepared() -> None:
    """#612 stores a merge's void not prepared. A merge pushed after the server holds a waste
    void, dated at its instant, would turn that waste into a dish back in stock with no proof
    behind the void. Since #626 a merge moves only what its own push voids, so the held void
    stays as it was; were it moved anyway, `held_voids` would put it back and flag the order."""
    held = _held()
    for pushed in (_merged_at(_voided(SENT, WASTE, 10), 10), _merged_at(SENT, 10)):
        merged = merge_order(held, pushed, CHECKED, sight=_with_copy(10, held))
        assert merged.document is not None
        assert merged.document.merged_into_order_id == uid(9, 2)  # the merge itself is kept
        assert merged.document.lines[0].void == WASTE
        assert merged.result.flags == []
        unaware = merge_order(held, pushed, CHECKED, sight=_with_copy(10))
        assert unaware.document is not None and unaware.document.lines[0].void == WASTE
        assert unaware.result.flags == [SyncFlag.identity_unverified]


def test_a_merge_and_its_voids_in_one_push_are_no_waste_as_before() -> None:
    """Rule 17: the app voids and merges in one action and one push; nothing was held."""
    held = merge_order(None, SENT, CHECKED).document
    assert held is not None
    as_waste = _void(3600, proof_t=3600, was_prepared=True)
    pushed = _merged_at(_voided(SENT, as_waste, 3600), 3600)
    merged = merge_order(held, pushed, CHECKED, sight=_with_copy(3600, held))
    assert merged.document is not None and merged.result.flags == []
    stored_void = merged.document.lines[0].void
    assert stored_void == as_waste.model_copy(update={"was_prepared": False})
    # #626: with no copy in sight the dish is on no order, so the void stays as sent
    alone = merge_order(held, pushed, CHECKED).document
    assert alone is not None and alone.lines[0].void == as_waste


def test_with_no_proof_checks_the_earliest_stands_as_before() -> None:
    held = _held()
    merged = merge_order(held, _voided(SENT, _void(8), 20), CTX).document
    assert merged is not None and merged.lines[0].void == _void(8)
