"""TM-159: a stored PIN session stands behind later work only while its proof still checks
with the pushing device's keys (contract 03 section 5.7: "whose proof checks").

A device un-paired and paired again gets a new verifier key (section 5.8), so every proof key the
server works out for it is new. A session it pushed under its first pairing must not vouch for
work that arrives after the second, however close in time: that work comes in flagged
`identity_unverified`, as the contract says for what an un-paired device had not sent.
"""

from dataclasses import replace

from pos_documents import CTX, DEVICE0, LOC, PROOF_KEYS, WAITER, at, event, line, order, pin_session

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push

NEW_VERIFIER_KEY = bytes(range(32, 64))
"""What device 0 got when it was paired again: its proof keys are no longer `PROOF_KEYS`."""
_PIN_KEY = pin.pin_key("1234", WAITER.bytes, pin.MIN_ITERATIONS)  # the waiter's PIN, as before
REPAIRED = replace(
    CTX, proof_keys={WAITER: pin.proof_key(NEW_VERIFIER_KEY, _PIN_KEY)}, pin_sessions=[]
)
FIRST = replace(CTX, proof_keys=PROOF_KEYS)


def _push(sessions: list[p.PinSession]) -> PushRequest:
    """An order the waiter opened a minute after the session started, from device 0."""
    mine = order([line(1, by=WAITER)], events=[event(1, "opened", by=WAITER)])
    return PushRequest(
        device_id=DEVICE0,
        location_id=LOC,
        sent_at=at(60),
        pin_sessions=as_json(sessions),
        orders=as_json([mine]),
    )


def test_a_session_of_an_earlier_pairing_stands_behind_nothing_new() -> None:
    ana = pin_session(1, WAITER, t=0)  # proven under the first pairing's key
    server = StoredDocuments(pin_sessions={ana.id: ana})
    assert merge_push(_push([]), server, FIRST).results[0].flags == []
    after = merge_push(_push([]), server, REPAIRED)
    assert after.results[0].flags == [SyncFlag.identity_unverified]


def test_pushing_that_session_again_does_not_bring_it_back() -> None:
    ana = pin_session(1, WAITER, t=0)
    server = StoredDocuments(pin_sessions={ana.id: ana})
    again = merge_push(_push([ana]), server, REPAIRED)
    assert [r.flags for r in again.results] == [[], [SyncFlag.identity_unverified]]
