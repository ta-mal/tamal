"""TM-162: a push merged and stored for real (`mermia_api.pos.push_apply`), against the local
database as the backend. Each push commits, as the endpoint's will.

Issue #162 "Done when": the same batch twice gives the same result and no duplicates; two
devices that add different lines to one order offline both keep their line; amounts that
disagree are stored with the server's and come back `totals_mismatch`.
"""

from uuid import UUID, uuid4

import pytest
from push_rig import T0, Rig, at

from mermia_api.pos.push_apply import IdempotencyConflict
from mermia_api.pos.push_store import DeviceRevoked, UnknownDevice
from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRejection

pytestmark = pytest.mark.db

ORDER_PARTS = "select count(*) from public.{} where order_id = %s"


def outcomes(response: object) -> list[str]:
    return [r.outcome.value for r in response.results]  # type: ignore[attr-defined]


def test_a_push_is_stored_whole_with_its_audit_and_who_did_it(rig: Rig) -> None:
    tablet = rig.device()
    waiter, manager = rig.person("waiter"), rig.person("manager")
    shift = p.Shift(
        id=uuid4(), location_id=rig.here, device_id=tablet, business_date=T0.date(),
        opened_at=at(-30), opened_by=manager, opening_float=100000,
        status=p.ShiftStatus.open, updated_at=at(-30),
    )  # fmt: skip
    check = uuid4()
    lines = [rig.line(tablet, check, waiter, price=2800, qty="2"), rig.line(tablet, check, waiter)]
    payment = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.cash, amount=8400,
        created_at=at(5), created_by=manager, device_id=tablet,
    )  # fmt: skip
    order = rig.order(tablet, waiter, lines, check=check, payments=[payment])
    movement = p.CashMovement(
        id=uuid4(), shift_id=shift.id, kind=p.CashMovementKind.cash_out, amount=5000,
        reason_code="insumos", created_at=at(6), created_by=manager, device_id=tablet,
    )  # fmt: skip
    sessions = [rig.session(tablet, waiter, at(-1)), rig.session(tablet, manager, at(-40))]

    answer = rig.push(
        tablet, orders=[order], shifts=[shift], cash=[movement], sessions=sessions, sent=at(10)
    )

    assert outcomes(answer) == ["applied"] * 5
    assert all(r.flags == [] for r in answer.results), answer.results
    stored = rig.stored(order.id)
    assert stored == order  # the device's document, with the server's amounts: equal
    assert stored is not None and stored.totals.total == 8400 and stored.totals.paid == 8400
    for doc_id in (order.id, shift.id, movement.id, sessions[0].id):
        applied = rig.count(
            "select count(*) from public.audit_log"
            " where entity_id = %s and action like '%%.push_applied'",
            doc_id,
        )
        assert applied == 1, doc_id

    # work by someone with no PIN session on the device is stored and flagged, never refused
    cook = rig.person("kitchen")
    unproven = rig.order(tablet, cook, [rig.line(tablet, check2 := uuid4(), cook)], check=check2)
    answer = rig.push(tablet, orders=[unproven], sent=at(10))
    assert outcomes(answer) == ["applied"]
    # a cook may not sell either (#838): both flags, in the contract's order
    assert answer.results[0].flags == [
        p.SyncFlag.permission_missing,
        p.SyncFlag.identity_unverified,
    ]


def test_the_same_push_twice_changes_nothing(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    check = uuid4()
    order = rig.order(tablet, waiter, [rig.line(tablet, check, waiter)], check=check)
    session = rig.session(tablet, waiter, at(-1))
    first = rig.push(tablet, orders=[order], sessions=[session])
    head = rig.head()
    audit = rig.count("select count(*) from public.audit_log where entity_id = %s", order.id)

    again = rig.push(tablet, orders=[order], sessions=[session], sent=at(10))

    assert outcomes(first) == ["applied", "applied"]
    assert outcomes(again) == ["unchanged", "unchanged"]
    assert [r.flags for r in again.results] == [r.flags for r in first.results]
    assert rig.head() == head, "nothing written: no number taken, no device pulls it again"
    assert rig.count(ORDER_PARTS.format("pos_order_line"), order.id) == 1
    assert (
        rig.count("select count(*) from public.audit_log where entity_id = %s", order.id) == audit
    )


def test_a_key_replays_its_answer_and_refuses_other_documents(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    order = rig.order(tablet, waiter)
    first = rig.push(tablet, orders=[order], key="clave-1")
    head = rig.head()

    replay = rig.push(tablet, orders=[order], key="clave-1", sent=at(30))  # a new attempt
    assert replay == first  # the very same answer, its server_time included
    assert rig.head() == head

    other = rig.order(tablet, waiter)
    with pytest.raises(IdempotencyConflict):
        rig.push(tablet, orders=[other], key="clave-1")
    assert rig.stored(other.id) is None
    # another device's key is its own
    assert outcomes(rig.push(rig.device(), orders=[rig.order(tablet, waiter)], key="clave-1")) == [
        "applied"
    ]


def test_two_devices_add_lines_offline_and_the_order_keeps_both(rig: Rig) -> None:
    a, b = rig.device(), rig.device()
    waiter = rig.person("waiter")
    check = uuid4()
    opened = rig.order(a, waiter, check=check)
    rig.push(a, orders=[opened], sessions=[rig.session(a, waiter, at(-1))])
    rig.push(b, sessions=[rig.session(b, waiter, at(-1))])
    # both pulled the empty order, then went offline and each added a line
    on_a = rig.order(a, waiter, [rig.line(a, check, waiter, t=2)], check=check, id=opened.id,
                     folio=opened.folio, updated_at=at(2))  # fmt: skip
    on_b = rig.order(a, waiter, [rig.line(b, check, waiter, price=4500, t=3)], check=check,
                     id=opened.id, folio=opened.folio, updated_at=at(3))  # fmt: skip

    assert outcomes(rig.push(b, orders=[on_b])) == ["merged"]
    assert outcomes(rig.push(a, orders=[on_a])) == ["merged"]

    stored = rig.stored(opened.id)
    assert stored is not None
    assert {line.id for line in stored.lines} == {on_a.lines[0].id, on_b.lines[0].id}
    assert stored.totals.total == 2800 + 4500
    assert stored.flags == []  # each device was right about what it knew
    assert rig.count(ORDER_PARTS.format("pos_order_line"), opened.id) == 2


def test_amounts_that_disagree_are_stored_with_the_servers_and_flagged(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    check = uuid4()
    right = rig.order(tablet, waiter, [rig.line(tablet, check, waiter)], check=check)
    wrong = right.model_copy(
        update={"totals": right.totals.model_copy(update={"total": 2700, "subtotal": 2700 - 386})}
    )

    answer = rig.push(tablet, orders=[wrong], sessions=[rig.session(tablet, waiter, at(-1))])

    assert outcomes(answer) == ["applied", "applied"]
    assert answer.results[1].flags == [p.SyncFlag.totals_mismatch]
    stored = rig.stored(right.id)
    assert stored is not None
    assert stored.totals == right.totals  # the server's centavos, not the device's
    assert stored.flags == [p.SyncFlag.totals_mismatch]


def test_a_bad_document_is_rejected_alone(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    good = rig.order(tablet, waiter)
    bad = rig.order(tablet, waiter).model_dump(mode="json") | {"folio": "   ", "nota": "x"}

    answer = rig.push(tablet, orders=[good], raw_orders=[bad])

    assert outcomes(answer) == ["applied", "rejected"]
    rejected = answer.results[1]
    assert (rejected.id, rejected.code) == (UUID(bad["id"]), PushRejection.invalid)
    assert rejected.message is not None and "folio" in rejected.message
    assert "   " not in rejected.message
    assert rig.stored(UUID(bad["id"])) is None and rig.stored(good.id) is not None


def test_another_places_documents_are_rejected(rig: Rig) -> None:
    here, far = rig.device(), rig.device(rig.there)
    waiter = rig.person("waiter")
    theirs = rig.order(far, waiter, location_id=rig.there)
    far_shift = p.Shift(
        id=uuid4(), location_id=rig.there, device_id=far, business_date=T0.date(), opened_at=T0,
        opened_by=waiter, opening_float=0, status=p.ShiftStatus.open, updated_at=T0,
    )  # fmt: skip
    rig.push(far, orders=[theirs], shifts=[far_shift])
    mine = rig.order(here, waiter)
    # the same id at this location; a cash movement into the other place's shift
    copied = rig.order(here, waiter, id=theirs.id, folio=theirs.folio)
    movement = p.CashMovement(
        id=uuid4(), shift_id=far_shift.id, kind=p.CashMovementKind.cash_in, amount=100,
        reason_code="cambio", created_at=T0, created_by=waiter, device_id=here,
    )  # fmt: skip

    answer = rig.push(here, orders=[mine, copied], cash=[movement])

    assert [(r.outcome, r.code) for r in answer.results] == [
        (PushOutcome.applied, None),
        (PushOutcome.rejected, PushRejection.wrong_location),
        (PushOutcome.rejected, PushRejection.wrong_location),
    ]
    stored = rig.stored(theirs.id)
    assert stored is not None and stored.location_id == rig.there  # untouched
    # a push that names the other location rejects everything in it
    answer = rig.push(here, orders=[rig.order(here, waiter)], location=rig.there)
    assert [r.code for r in answer.results] == [PushRejection.wrong_location]


def test_an_id_of_another_order_inside_a_document_rejects_that_document(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    check = uuid4()
    first = rig.order(tablet, waiter, [rig.line(tablet, check, waiter)], check=check)
    rig.push(tablet, orders=[first], sessions=[rig.session(tablet, waiter, at(-1))])
    other_check = uuid4()
    stolen = rig.line(tablet, other_check, waiter).model_copy(update={"id": first.lines[0].id})
    second = rig.order(tablet, waiter, [stolen], check=other_check)
    fine = rig.order(tablet, waiter)

    answer = rig.push(tablet, orders=[second, fine])

    assert [(r.outcome, r.code) for r in answer.results] == [
        (PushOutcome.rejected, PushRejection.invalid),
        (PushOutcome.applied, None),
    ]
    assert rig.stored(second.id) is None
    assert rig.stored(first.id) == first


def test_a_repeated_folio_flags_both_orders(rig: Rig) -> None:
    a, b = rig.device(), rig.device()
    waiter = rig.person("waiter")
    first = rig.order(a, waiter, folio="X-0001")
    rig.push(a, orders=[first])
    twin = rig.order(b, waiter, folio="X-0001")

    answer = rig.push(b, orders=[twin])

    assert p.SyncFlag.duplicate_folio in answer.results[0].flags
    for order_id in (first.id, twin.id):
        stored = rig.stored(order_id)
        assert stored is not None and p.SyncFlag.duplicate_folio in stored.flags
    # the flag stays, and a repeat is still unchanged
    assert outcomes(rig.push(b, orders=[twin])) == ["unchanged"]


def test_an_unknown_or_unpaired_device_writes_nothing(rig: Rig) -> None:
    waiter = rig.person("waiter")
    tablet = rig.device()
    with pytest.raises(UnknownDevice):
        rig.push(uuid4(), orders=[rig.order(tablet, waiter)], location=rig.here)
    # TM-159: a token the device no longer has (un-paired and paired again since the lookup)
    paired_with = rig.token_hashes[tablet]
    rig.token_hashes[tablet] = "0" * 64
    with pytest.raises(UnknownDevice):
        rig.push(tablet, orders=[rig.order(tablet, waiter)], location=rig.here)
    rig.token_hashes[tablet] = paired_with
    rig.conn.execute("update public.pos_device set revoked_at = now() where id = %s", (tablet,))
    rig.conn.commit()
    order = rig.order(tablet, waiter)
    with pytest.raises(DeviceRevoked):
        rig.push(tablet, orders=[order], location=rig.here)
    assert rig.stored(order.id) is None
