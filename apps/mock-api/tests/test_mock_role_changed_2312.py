"""TM-2312 (waiter loop r164) in the mock: a manager changes the role of a person who is signed in
on a tablet. From then on the server judges what that person sends by the role they hold when it
arrives, never by the role their PIN session started with: a discount the demoted manager gives
alone is stored and flagged `permission_missing`, a dish a waiter moved to the kitchen rings is
stored and flagged too (never refused: the sale happened), and a manager's PIN approval of an
"Agotado" from the demoted manager is refused before anything is stored. The token of the
session he already had answers with the new role at once. Each test pairs its own tablet in its
own `X-Mock-Scope`, so the people it adds are its own."""

import datetime as dt
from decimal import Decimal
from uuid import uuid4

from fastapi.testclient import TestClient
from test_mock_personal_al_momento_1764 import MANAGER, Tablet

from tamal_contracts import identity as i
from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.availability import SoldOutUntil, proof_subject
from tamal_contracts.money import compute_order
from tamal_contracts.permissions import Permission, Role
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
LOC = str(demo.LOC)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
NONE = p.LineAmounts(gross=0, discount=0, net=0, tax=0)
GRINGA = next(m for m in demo.ITEM.values() if m.name == "Gringa de pastor")
# The last dish but two: the mark tests of #1244, #1664 and #1728 use the last two.
DISH = demo.MENU_ITEMS[-3].id


class Person:
    """Someone Personal added with a PIN, signed in on `tablet` 40 minutes ago."""

    def __init__(self, tablet: Tablet, name: str, role: Role, digits: str) -> None:
        self.tablet = tablet
        body = {"display_name": name, "role": role.value, "location_ids": [LOC], "pin": digits}
        made = client.post("/v1/staff", json=body, headers=MANAGER | tablet.scope)
        assert made.status_code == 201, made.text
        self.staff = i.Staff.model_validate(made.json())
        self.id = self.staff.id
        verifier = next(s.pin for s in tablet.snapshot().staff if s.id == self.id)
        assert verifier is not None
        self.verifier = verifier
        key = pin.check_pin(verifier, pin.unb64(tablet.pairing.verifier_key_b64), digits)
        assert key is not None
        self.key = key
        device, when = tablet.pairing.device.id, dt.datetime.now(dt.UTC) - dt.timedelta(minutes=40)
        session_id = uuid4()
        self.session = p.PinSession(
            id=session_id,
            staff_id=self.id,
            device_id=device,
            started_at=when,
            proof=pin.prove(key, pin.session_message(session_id, self.id, device, when)),
        )

    def becomes(self, role: Role) -> None:
        """A manager changes their role in Personal while they are still signed in."""
        changed = client.patch(
            f"/v1/staff/{self.id}",
            json={"role": role.value, "version": self.staff.version},
            headers=MANAGER | self.tablet.scope,
        )
        assert changed.status_code == 200, changed.text
        self.staff = i.Staff.model_validate(changed.json())
        assert self.staff.role is role

    def order(self, folio: str, *, discount: bool) -> p.Order:
        """A table with a Gringa this person rang, with their own 50 % discount when asked."""
        now = dt.datetime.now(dt.UTC)
        at, check, device = now - dt.timedelta(minutes=20), uuid4(), self.tablet.pairing.device.id
        line = p.OrderLine(
            id=uuid4(),
            check_id=check,
            menu_item_id=GRINGA.id,
            name=GRINGA.name,
            kind=GRINGA.kind,
            qty=Decimal(1),
            price=GRINGA.price,
            tax_rate=GRINGA.tax_rate,
            created_at=at,
            created_by=self.id,
            device_id=device,
            amounts=NONE,
        )
        off = p.Discount(
            kind=p.DiscountKind.percent,
            percent=Decimal(50),
            reason_code="promo",
            at=now - dt.timedelta(minutes=10),
            by=self.id,
        )
        return compute_order(
            p.Order(
                id=uuid4(),
                location_id=demo.LOC,
                business_date=demo.TODAY,
                folio=folio,
                channel=p.OrderChannel.dine_in,
                status=p.OrderStatus.open,
                opened_at=at,
                opened_by=self.id,
                assigned_to=self.id,
                device_id=device,
                updated_at=now - dt.timedelta(minutes=5),
                checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=ZERO)],
                lines=[line.model_copy(update={"discount": off})] if discount else [line],
                totals=ZERO,
            )
        )

    def push(self, order: p.Order) -> PushResult:
        body = PushRequest(
            device_id=self.tablet.pairing.device.id,
            location_id=demo.LOC,
            sent_at=dt.datetime.now(dt.UTC),
            pin_sessions=as_json([self.session]),
            orders=as_json([order]),
        )
        answer = client.post(
            "/v1/pos/sync/push",
            content=body.model_dump_json(),
            headers=self.tablet.headers | {"content-type": "application/json"},
        )
        assert answer.status_code == 200, answer.text
        [result] = [
            r for r in PushResponse.model_validate(answer.json()).results if r.id == order.id
        ]
        assert result.outcome is not PushOutcome.rejected, result
        assert p.SyncFlag.identity_unverified not in result.flags, result  # his session checks
        return result


def test_a_demoted_managers_own_discount_is_stored_and_flagged() -> None:
    rene = Person(Tablet(str(uuid4())), "Rene", Role.manager, "1515")
    assert p.SyncFlag.permission_missing not in rene.push(rene.order("R-1", discount=True)).flags
    rene.becomes(Role.waiter)
    # the same tablet, the same PIN session: he still had the manager's screens on it
    flagged = rene.push(rene.order("R-2", discount=True))
    assert p.SyncFlag.permission_missing in flagged.flags
    assert p.SyncFlag.permission_missing in STATE.orders[flagged.id][1].flags
    # ringing a dish is still a waiter's, so a table of his with no discount stands
    assert p.SyncFlag.permission_missing not in rene.push(rene.order("R-3", discount=False)).flags


def test_a_waiter_moved_to_the_kitchen_rings_and_it_is_stored_and_flagged() -> None:
    omar = Person(Tablet(str(uuid4())), "Omar", Role.waiter, "2424")
    assert p.SyncFlag.permission_missing not in omar.push(omar.order("O-1", discount=False)).flags
    omar.becomes(Role.kitchen)
    flagged = omar.push(omar.order("O-2", discount=False))
    assert p.SyncFlag.permission_missing in flagged.flags
    assert flagged.id in STATE.orders  # kept as sent: the sale happened


def test_the_session_he_already_had_answers_with_the_new_role() -> None:
    tablet = Tablet(str(uuid4()))
    rene = Person(tablet, "Rene", Role.manager, "1616")
    token = tablet.start(tablet.session(rene.verifier, rene.id, "1616"))  # his PIN, now
    assert isinstance(token, str), token
    before = client.get("/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert before.status_code == 200, before.text
    assert Permission.pos_discount in i.Me.model_validate(before.json()).permissions
    rene.becomes(Role.waiter)
    after = client.get("/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert after.status_code == 200, after.text
    me = i.Me.model_validate(after.json())
    assert me.role is Role.waiter
    assert Permission.pos_discount not in me.permissions
    assert Permission.pos_shift not in me.permissions  # Caja's reads are not his any more


def test_a_demoted_managers_pin_approval_is_refused_before_anything_is_stored() -> None:
    tablet = Tablet(str(uuid4()))
    rene = Person(tablet, "Rene", Role.manager, "1717")
    rene.becomes(Role.waiter)
    held = next(m for m in STATE.menu_items() if m.id == DISH)
    clock = STATE.availability_clock.get(DISH)
    at = dt.datetime.now(dt.UTC)
    subject = proof_subject(False, SoldOutUntil.day_end)
    message = pin.authorization_message(rene.id, tablet.pairing.device.id, subject, DISH, at)
    answer = client.put(
        f"/v1/pos/menu-items/{DISH}/availability",
        json={
            "is_available": False,
            "changed_at": at.isoformat(),
            "authorized_by": str(rene.id),
            "authorization_proof": pin.prove(rene.key, message),
        },
        headers=tablet.headers,
    )
    assert answer.status_code == 403, answer.text
    assert next(m for m in STATE.menu_items() if m.id == DISH) == held
    assert STATE.availability_clock.get(DISH) == clock
