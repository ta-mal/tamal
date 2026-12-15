"""#903: the hold of a QR fact a device made rides on its own mark (`SyncFlag.device_qr_fact`,
server-owned and sticky), so it ends with its cause and no other: an unrelated
`permission_missing` on an order with the server's own QR payment clears when its cause does,
and a device can neither wash out the hold of its own QR fact nor make a server one stick."""

from collections.abc import Callable
from itertools import permutations

from pos_documents import MANAGER, edit, event, line, order
from qr_documents import KNOWS, qr_event, qr_payment

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order, merge_server_facts

BASE = order([line(1)])
DUE = BASE.totals.total
Step = Callable[[p.Order | None], p.Order]
HELD = [SyncFlag.permission_missing, SyncFlag.device_qr_fact]


def _device(doc: p.Order) -> Step:
    def run(stored: p.Order | None) -> p.Order:
        merged = merge_order(stored, doc, KNOWS).document
        assert merged is not None
        return merged

    return run


def _server(**facts: object) -> Step:
    def run(stored: p.Order | None) -> p.Order:
        assert stored is not None
        merged = merge_server_facts(stored, KNOWS, **facts).document  # type: ignore[arg-type]
        return merged if merged is not None else stored

    return run


def _end(steps: tuple[Step, ...]) -> p.Order:
    stored: p.Order | None = merge_order(None, BASE, KNOWS).document
    for step in steps:
        stored = step(stored)
    assert stored is not None
    return stored


# One unrelated cause, `permission_missing`: a reopening nobody is named for, then covered by an
# event of a manager (#837).
REOPENED = edit(BASE, 10, reopen_count=1)
COVERED = edit(BASE, 20, reopen_count=1, events=[event(80, "reopened", t=9, by=MANAGER)])
SERVER_QR = _server(payments=[qr_payment(50, DUE)], events=[qr_event(60)])
DEVICE_QR = _device(edit(BASE, 5, payments=[qr_payment(50, DUE)], events=[qr_event(60)]))


def test_an_unrelated_hold_clears_with_its_cause_on_an_order_with_the_servers_qr_payment() -> None:
    held = _end((SERVER_QR, _device(REOPENED)))
    assert held.flags == [SyncFlag.permission_missing]
    assert _end((SERVER_QR, _device(REOPENED), _device(COVERED))).flags == []


def test_the_servers_qr_payment_and_the_unrelated_cause_end_the_same_in_any_order() -> None:
    steps = (SERVER_QR, _device(REOPENED), _device(COVERED), _device(REOPENED))
    for arrival in permutations(steps):
        assert _end(arrival).flags == []


def test_a_device_qr_fact_stays_held_whatever_happens_to_the_other_cause() -> None:
    assert _end((DEVICE_QR,)).flags == HELD
    assert _end((DEVICE_QR, _device(REOPENED), _device(COVERED))).flags == HELD


def test_both_causes_end_held_in_any_order_of_arrival() -> None:
    steps = (DEVICE_QR, _device(REOPENED), _device(COVERED))
    ends = {tuple(_end(arrival).flags) for arrival in permutations(steps)}
    assert ends == {tuple(HELD)}
    assert len({_end(arrival).model_dump_json() for arrival in permutations(steps)}) == 1


def test_a_device_cannot_wash_the_hold_out_by_sending_no_flags_or_the_server_facts_back() -> None:
    held = _end((DEVICE_QR,))
    washed = held.model_copy(update={"flags": []})
    assert _end((DEVICE_QR, _device(washed))).flags == HELD
    assert _end((DEVICE_QR, _device(edit(washed, 30, note="x")))).flags == HELD


def test_a_device_cannot_make_a_server_qr_fact_stick_by_sending_the_mark() -> None:
    forged = edit(BASE, 40, flags=HELD)
    assert _end((SERVER_QR, _device(forged))).flags == []


def test_the_servers_facts_sent_back_as_pulled_raise_nothing() -> None:
    pulled = _end((SERVER_QR,))
    assert _end((SERVER_QR, _device(pulled))).flags == []


def test_the_servers_own_facts_arriving_after_a_device_made_one_keep_the_hold() -> None:
    assert _end((DEVICE_QR, SERVER_QR)).flags == HELD
