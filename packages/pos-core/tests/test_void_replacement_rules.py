"""#626 (proposed, the recommended default): what may replace a void the server holds, and how
two voids at one instant are ordered (contract 03 section 5.1 rules 2 and 2c).

A manager allowed a waiter to void a sent taco as waste (`was_prepared` true) at second 10, on
device 0, and the server holds it. Since #620 an earlier void replaces it only with a proof of
its own. Since #626, when it would change `was_prepared` (waste back into stock, or the
reverse), that proof must be a PIN typed for exactly that void (`authorized_by` and its
`authorization_proof`): a PIN session covers any act of its person on the device for up to 12
hours, so it vouches for no such change of a void already held. And when the line was sent,
the person who voids or the one who authorizes must hold `pos.void`, as for any void of a sent
line: otherwise the held void stays and the order is flagged `identity_unverified`.
"""

import datetime as dt
from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    authorization,
    edit,
    line,
    order,
    pin_session,
    uid,
    void,
    with_line,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order

L1 = uid(2, 1)
ONE_MS = dt.timedelta(milliseconds=1)
SESSIONS = [
    pin_session(1, WAITER, t=0),
    pin_session(2, MANAGER, t=0),
    pin_session(3, CASHIER, t=0),
]
"""Everyone typed their PIN on device 0 at second 0."""
CHECKED = replace(CTX, device_id=DEVICE0, proof_keys=PROOF_KEYS, staff=STAFF, pin_sessions=SESSIONS)

BASE = order([line(1), line(2, t=1)])
SENT = edit(BASE, 5, lines=[x.model_copy(update={"sent_at": at(5)}) for x in BASE.lines])


def _authorized(t: float, by: p.LineVoid | None = None, *, who: UUID = MANAGER) -> p.LineVoid:
    """A void at second `t` by the waiter, allowed by `who` with the proof of a PIN typed for it
    then."""
    base = by or void(t, by=WAITER)
    return base.model_copy(
        update={
            "at": at(t),
            "authorized_by": who,
            "authorization_proof": authorization(who, "void", L1, t=t),
        }
    )


WASTE = _authorized(10, void(10, by=WAITER, was_prepared=True))


def _voided(document: p.Order, held: p.LineVoid, t: float) -> p.Order:
    return edit(document, t, lines=with_line(document, L1, void=held))


def _held(document: p.Order = SENT, held: p.LineVoid = WASTE) -> p.Order:
    merged = merge_order(None, _voided(document, held, 10), CHECKED)
    assert merged.result.flags == [] and merged.document is not None
    return merged.document


def _push(stored: p.Order, rewrite: p.LineVoid) -> tuple[p.LineVoid | None, list[SyncFlag]]:
    merged = merge_order(stored, _voided(stored, rewrite, 20), CHECKED)
    assert merged.document is not None
    return merged.document.lines[0].void, merged.result.flags


# Item 1: a proven replacement of a sent line's void needs `pos.void`, like any such void ----


def test_a_waiter_cannot_replace_a_managers_waste_with_her_own_proven_void() -> None:
    """She is in her own session and types her own PIN for the earlier void: it is proven, but
    neither she nor the cashier may void a sent line, so the manager's waste stays."""
    for who in (WAITER, CASHIER):
        earlier = _authorized(8, void(8, by=WAITER, was_prepared=False), who=who)
        kept, flags = _push(_held(), earlier)
        assert (kept, flags) == (WASTE, [SyncFlag.identity_unverified]), who


def test_a_proven_replacement_by_someone_allowed_to_void_stands() -> None:
    earlier = _authorized(8, void(8, by=WAITER, was_prepared=False), who=MANAGER)
    assert _push(_held(), earlier) == (earlier, [])


def test_a_line_the_kitchen_never_received_needs_no_permission_to_replace_its_void() -> None:
    """Taking back an unsent line needs nobody's permission (`permission_missing`), so neither
    does replacing its void: the proof is still asked."""
    held = _held(BASE, _authorized(10, void(10, by=WAITER), who=WAITER))
    earlier = _authorized(8, void(8, by=WAITER, was_prepared=True), who=WAITER)
    assert _push(held, earlier) == (earlier, [])


# Items 2 and 10: a PIN session alone proves no replacement --------------------------------


def test_a_session_alone_does_not_prove_a_void_one_millisecond_before_the_held_one() -> None:
    """The manager voided the taco as waste in her own session. Her session, still open, would
    vouch for any void of hers up to 12 hours: an earlier void that puts the taco back in stock
    with no PIN typed for it is no new proof, even 1 ms before."""
    own = void(10, by=MANAGER, was_prepared=True)
    held = _held(SENT, own)
    for earlier_at in (at(10) - ONE_MS, at(9)):
        earlier = void(10, by=MANAGER).model_copy(update={"at": earlier_at})
        kept, flags = _push(held, earlier)
        assert (kept, flags) == (own, [SyncFlag.identity_unverified]), earlier_at


def test_the_same_void_with_a_pin_typed_for_it_stands() -> None:
    own = void(10, by=MANAGER, was_prepared=True)
    earlier = _authorized(9, void(9, by=MANAGER), who=MANAGER)
    assert _push(_held(SENT, own), earlier) == (earlier, [])


def test_a_session_still_proves_an_earlier_void_that_keeps_was_prepared() -> None:
    """Two tablets voided the taco offline, with other reasons: inventory comes out the same,
    so the session proves the earlier one as before and the earliest stands."""
    own = void(10, by=MANAGER, was_prepared=True)
    earlier = void(9, by=MANAGER, was_prepared=True).model_copy(
        update={"reason_code": "cliente_cambio"}
    )
    assert _push(_held(SENT, own), earlier) == (earlier, [])


# Item 7: two voids at one instant are ordered by what they say, not by how `at` is written --


def test_same_instant_voids_are_ordered_in_utc_so_no_offset_sorts_first() -> None:
    """With no PIN checks (the earliest stands as before), two voids of one line at the same
    instant: the one whose words sort first stands, whichever offset the other's `at` is
    written in and whichever arrives first."""
    first = void(10).model_copy(update={"reason_code": "a_first"})
    far_west = at(10).astimezone(dt.timezone(dt.timedelta(hours=-12)))
    second = void(10).model_copy(update={"reason_code": "b_second", "at": far_west})
    for one, two in ((first, second), (second, first)):
        held = merge_order(None, _voided(SENT, one, 10), CTX).document
        assert held is not None
        merged = merge_order(held, _voided(SENT, two, 20), CTX).document
        assert merged is not None and merged.lines[0].void == first, (one, two)
