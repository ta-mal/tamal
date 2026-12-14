"""TM-157: the back office reads and manages the POS staff and their PINs on the real API
(`/v1/staff`, `PUT /v1/staff/{id}/pin`), against the database.

- CRUD: a key replays the first 201; a PATCH bumps the version, the same values again change nothing
  and write no audit row; a stale `version` is 409; DELETE deactivates and keeps the person.
- PINs: what is stored is the salt, the sealed pin key and the lookups the server secret makes; two
  active people of a location with one PIN is 409 (by create, by PUT and by re-activating); a
  deactivated person frees the PIN; the new verifier reaches a device's snapshot and a deactivated
  person leaves it; after too many collisions the answer is 429.
- Nothing of a PIN, in any form (digits, hex, base64, the pin key, the lookup), is in an answer, an
  audit row, a stored idempotency key or a log line.
- Roles: a manager makes and changes only cashier, waiter and kitchen and touches only those people
  (403, logged with ids); an owner or admin any role but support (422).
- Scope: a person is reached only when every location they work at is in the writer's scope (404
  otherwise); another tenant's person and location are 404 and nothing of theirs changes.
"""

import json
import logging
import re
import secrets
import threading
import time
from collections.abc import Iterator
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from menu_rig import Menu, error, menu_rig
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO, TENANT
from route_rig import SECRETS, auth

from mermia_api.v1.staff import _derive
from tamal_contracts import pin
from tamal_contracts.identity import PinVerifier

pytestmark = pytest.mark.db

STAFF = "/v1/staff"


_UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
_HEX_ID = r"[0-9a-fA-F]{32,}"  # a request id, a key hash: opaque, with no dashes
_TIMESTAMP = r"\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?"


def shows(form: str, text: str, plain: bool = False) -> bool:
    """Is `form` in `text`? The PIN's own digits (`plain`) are not found inside a longer run of
    digits, and ids and timestamps are blanked first, so the digits of an id or the fraction of
    a timestamp are not the PIN (TM-623). A letter or punctuation next to the digits still
    counts (`123456x`, `\\n123456`, `pin%3D123456`). Every other form stays a substring check."""
    if not plain:
        return form in text
    blanked = re.sub(f"{_UUID}|{_HEX_ID}|{_TIMESTAMP}", " ", text)
    return re.search(rf"(?<!\d){form}(?!\d)", blanked) is not None


def test_plain_digits_of_a_pin_are_a_leak_only_as_a_whole_number() -> None:
    for leak in (
        '{"pin":"698727"}',
        "pin 698727.",
        "pin=698727 ok",
        "698727",
        "(698727)",
        "invalid pin 698727x",
        "line\\n698727",
        "pin%3D698727",
    ):
        assert shows("698727", leak, plain=True), leak
    for chance in (
        '{"id":"01a2698727088864"}',
        "2026-12-12T10:11:12.698727+00:00",
        "id 3f698727-0000-4000-8000-00000000abcd",
        '{"request_id":"3fa2c1ab698727de' + "0" * 16 + '"}',
        "6987271",
        "1698727",
    ):
        assert not shows("698727", chance, plain=True), chance
    assert shows("abc", "xabcx") and not shows("abc", "xabx")
    assert shows("698727", "pin 698727", plain=False) and not shows("698727", "x", plain=False)


class Team:
    def __init__(self, m: Menu) -> None:
        self.m = m
        self.run = uuid4().hex[:8]
        self.users: list[UUID] = [OWNER, MANAGER]
        self.ids: list[UUID] = []
        self.pins: list[str] = []
        a = m.qr.admin
        row = a.execute("select clock_timestamp()").fetchone()
        assert row is not None
        self.started: datetime = row[0]
        self.tenant2, self.location2, self.person2 = uuid4(), uuid4(), uuid4()
        a.execute("set session_replication_role = replica")
        a.execute(
            "insert into public.tenant (id, name) values (%s, %s)",
            (self.tenant2, f"TM-157 {self.run}"),
        )
        a.execute(
            "insert into public.location (id, tenant_id, name, timezone)"
            " values (%s, %s, 'Ajena', 'America/Mexico_City')",
            (self.location2, self.tenant2),
        )
        a.execute(
            "insert into public.staff (id, tenant_id, display_name, pos_role)"
            " values (%s, %s, 'Ajena', 'cashier')",
            (self.person2, self.tenant2),
        )
        a.execute(
            "insert into public.staff_location (tenant_id, staff_id, location_id)"
            " values (%s, %s, %s)",
            (self.tenant2, self.person2, self.location2),
        )
        a.execute("set session_replication_role = origin")
        self.person2_before = self.snapshot_of(self.person2)

    # What the tests need -------------------------------------------------------------------
    def name(self, text: str) -> str:
        return f"{text} {self.run}"

    def new_pin(self) -> str:
        """A 6-digit PIN no one else uses in this run (the seed has no PINs)."""
        while True:
            candidate = str(secrets.randbelow(900_000) + 100_000)
            if candidate not in self.pins:
                self.pins.append(candidate)
                return candidate

    def call(self, method: str, url: str, user: UUID = OWNER, **kw: Any) -> Any:
        key = kw.pop("key", None)
        headers = {**self.m.qr.bearer(user), **({"Idempotency-Key": key} if key else {})}
        return self.m.qr.api.request(method, url, headers=headers, **kw)

    def create(self, body: dict[str, Any], user: UUID = OWNER, key: str | None = None) -> Any:
        answer = self.call("POST", STAFF, user, json=body, key=key)
        if answer.status_code == 201 and UUID(answer.json()["id"]) not in self.ids:
            self.ids.append(UUID(answer.json()["id"]))
        return answer

    def person(
        self,
        role: str = "cashier",
        locations: tuple[UUID, ...] = (CENTRO,),
        user: UUID = OWNER,
        pin_code: str | None = None,
        name: str = "Ana",
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "display_name": self.name(name),
            "role": role,
            "location_ids": [str(x) for x in locations],
        }
        if pin_code:
            body["pin"] = pin_code
        answer = self.create(body, user)
        assert answer.status_code == 201, answer.text
        made: dict[str, Any] = answer.json()
        return made

    def put_pin(self, person: str, pin_code: str, user: UUID = OWNER) -> Any:
        return self.call("PUT", f"{STAFF}/{person}/pin", user, json={"pin": pin_code})

    def read(self, person: str, user: UUID = OWNER) -> Any:
        return self.call("GET", f"{STAFF}/{person}", user)

    def row(self, person: str | UUID) -> tuple[Any, ...]:
        found = self.m.qr.admin.execute(
            "select display_name, pos_role::text, is_active, version, pin_salt, pin_key_sealed,"
            " pin_iterations, pin_digits from public.staff where id = %s",
            (person,),
        ).fetchone()
        assert found is not None
        return tuple(found)

    def lookups(self, person: str | UUID) -> dict[UUID, bytes | None]:
        rows = self.m.qr.admin.execute(
            "select location_id, pin_lookup from public.staff_location where staff_id = %s",
            (person,),
        ).fetchall()
        return {r[0]: None if r[1] is None else bytes(r[1]) for r in rows}

    def snapshot_of(self, person: str | UUID) -> tuple[Any, ...]:
        return (*self.row(person), tuple(sorted(self.lookups(person).items(), key=str)))

    def audits(self, person: str) -> list[str]:
        rows = self.m.qr.admin.execute(
            "select action from public.audit_log where tenant_id = %s and entity_id = %s"
            " order by ts, id",
            (TENANT, UUID(person)),
        ).fetchall()
        return [r[0] for r in rows]

    def collisions(self) -> int:
        return int(
            self.m.qr.one(
                "select count(*) from public.audit_log where tenant_id = %s"
                " and action = 'staff.pin_collision' and ts >= %s",
                (TENANT, self.started),
            )
        )

    def count(self, name: str) -> int:
        return int(
            self.m.qr.one(
                "select count(*) from public.staff where tenant_id = %s and display_name = %s",
                (TENANT, name),
            )
        )

    def listed(self, user: UUID = OWNER, query: str = "") -> set[str]:
        found: set[str] = set()
        cursor = ""
        while True:
            body = self.call("GET", f"{STAFF}?limit=200{query}{cursor}", user).json()
            found |= {x["id"] for x in body["items"]}
            if body["next_cursor"] is None:
                return found
            cursor = f"&cursor={body['next_cursor']}"

    def held(self, person: str, location: UUID = CENTRO) -> bool:
        return bool(
            self.m.qr.one(
                "select count(*) from public.sync_change where tenant_id = %s"
                " and location_id = %s and entity_id = %s",
                (TENANT, location, UUID(person)),
            )
        )

    def cleanup(self) -> None:
        a = self.m.qr.admin
        ours = [*self.ids, self.person2]
        a.execute("set session_replication_role = replica")
        a.execute(
            "delete from public.api_idempotency_key where user_id = any(%s)",
            ([*self.users, *self.m.qr.users],),
        )
        a.execute(
            "delete from public.audit_log where entity_id = any(%s)"
            " or (tenant_id = %s and action in ('staff.pin_collision', 'staff.pin_attempt')"
            " and ts >= %s"
            " and actor_user_id = any(%s))",
            (ours, TENANT, self.started, [*self.users, *self.m.qr.users]),
        )
        a.execute("delete from public.pos_session_token where staff_id = any(%s)", (ours,))
        a.execute("delete from public.pos_pin_session where staff_id = any(%s)", (ours,))
        a.execute("delete from public.sync_change where entity_id = any(%s)", (ours,))
        a.execute("delete from public.staff_location where staff_id = any(%s)", (ours,))
        a.execute("delete from public.staff where id = any(%s)", (ours,))
        a.execute("delete from public.location where id = %s", (self.location2,))
        a.execute("delete from public.tenant where id = %s", (self.tenant2,))
        a.execute("set session_replication_role = origin")


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


@pytest.fixture
def t(m: Menu) -> Iterator[Team]:
    made = Team(m)
    try:
        yield made
    finally:
        made.cleanup()


def test_the_owner_makes_changes_lists_and_deactivates_a_person(t: Team) -> None:
    key = f"staff-{uuid4()}"
    body: dict[str, Any] = {
        "display_name": t.name("Ana"),
        "role": "waiter",
        "location_ids": [str(CENTRO)],
    }
    first = t.create(body, OWNER, key)
    assert first.status_code == 201, first.text
    again = t.create(body, OWNER, key)
    assert again.status_code == 201 and again.json() == first.json(), "the key replays the answer"
    assert len(t.ids) == 1 and t.count(body["display_name"]) == 1
    ana = first.json()
    assert (ana["role"], ana["location_ids"], ana["is_active"]) == ("waiter", [str(CENTRO)], True)
    assert (ana["has_pin"], ana["user_id"], ana["version"], "pin" in ana) == (False, None, 1, False)
    assert t.audits(ana["id"]) == ["staff.created"]
    assert t.held(ana["id"]), "in the devices' next pull"
    assert t.read(ana["id"]).json() == ana
    assert ana["id"] in t.listed() and ana["id"] in t.listed(MANAGER)

    other = {**body, "display_name": t.name("Ana otra")}
    assert t.create(other, OWNER, key).json()["error"]["code"] == "idempotency_conflict"

    r = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"display_name": t.name("Bea"), "version": 1})
    assert (r.status_code, r.json()["version"], r.json()["display_name"]) == (
        200,
        2,
        t.name("Bea"),
    )
    same = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"display_name": t.name("Bea")})
    assert (same.status_code, same.json()["version"]) == (200, 2), "same values: no change"
    assert t.audits(ana["id"]) == ["staff.created", "staff.updated"]
    stale = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"role": "kitchen", "version": 1})
    assert error(stale)[:2] == (409, "version_conflict")
    assert t.row(ana["id"])[1] == "waiter"
    for bad in (
        {"display_name": None},
        {"role": None},
        {"location_ids": None},
        {"is_active": None},
    ):
        r = t.call("PATCH", f"{STAFF}/{ana['id']}", json=bad)
        assert error(r)[:2] == (422, "validation_error"), bad
    many: tuple[dict[str, Any], ...] = ({"location_ids": []}, {"location_ids": [str(CENTRO)] * 2})
    for lists in many:
        r = t.call("PATCH", f"{STAFF}/{ana['id']}", json=lists)
        assert error(r)[:2] == (422, "validation_error"), lists
    r = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"role": "support"})
    assert error(r) == (422, "validation_error", ["role"])
    r = t.call(
        "PATCH",
        f"{STAFF}/{ana['id']}",
        json={"role": "kitchen", "location_ids": [str(CENTRO), str(POLANCO)]},
    )
    assert r.status_code == 200
    assert (r.json()["role"], sorted(r.json()["location_ids"])) == (
        "kitchen",
        sorted([str(CENTRO), str(POLANCO)]),
    )
    assert t.held(ana["id"], POLANCO)

    assert t.call("DELETE", f"{STAFF}/{ana['id']}").status_code == 204
    assert t.call("DELETE", f"{STAFF}/{ana['id']}").status_code == 204, "again: nothing changes"
    assert t.audits(ana["id"]).count("staff.archived") == 1
    gone = t.read(ana["id"]).json()
    assert (gone["is_active"], gone["display_name"]) == (False, t.name("Bea")), "kept, not deleted"
    assert ana["id"] not in t.listed()
    assert ana["id"] in t.listed(query="&include_inactive=true")
    back = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"is_active": True})
    assert (back.status_code, back.json()["is_active"]) == (200, True)

    for wrong in (
        {"display_name": " ", "role": "cashier", "location_ids": [str(CENTRO)]},
        {"display_name": "x" * 121, "role": "cashier", "location_ids": [str(CENTRO)]},
        {"display_name": "Ana", "role": "support", "location_ids": [str(CENTRO)]},
        {"display_name": "Ana", "role": "cashier", "location_ids": []},
        {"display_name": "Ana", "role": "cashier", "location_ids": [str(CENTRO), str(CENTRO)]},
    ):
        assert t.create(wrong).status_code == 422, wrong


def test_a_pin_is_stored_as_the_pos_needs_it_and_reaches_the_device_snapshot(t: Team) -> None:
    typed = t.new_pin()
    ana = t.person(pin_code=typed, locations=(CENTRO, POLANCO))
    assert (ana["has_pin"], "pin" in ana) == (True, False)
    salt, sealed, iterations, digits = t.row(ana["id"])[4:]
    key = SECRETS.open_pin_key(TENANT, UUID(ana["id"]), bytes(sealed))
    assert key == pin.pin_key(typed, bytes(salt), iterations) and digits == 6
    assert iterations >= pin.MIN_ITERATIONS
    assert t.lookups(ana["id"]) == {
        CENTRO: SECRETS.pin_lookup(CENTRO, typed),
        POLANCO: SECRETS.pin_lookup(POLANCO, typed),
    }
    assert SECRETS.pin_lookup(CENTRO, typed) != SECRETS.pin_lookup(POLANCO, typed)

    code = t.m.qr.code(CENTRO)
    paired = t.m.qr.pair(code).json()
    token, vkey = paired["device_token"], pin.unb64(paired["verifier_key_b64"])

    def staff_of_snapshot() -> dict[str, Any]:
        answer = t.m.qr.api.get(
            "/v1/pos/snapshot", params={"location_id": str(CENTRO)}, headers=auth(token)
        )
        assert answer.status_code == 200, answer.text
        return {x["id"]: x for x in answer.json()["staff"]}

    mine = staff_of_snapshot()[ana["id"]]
    verifier = PinVerifier.model_validate(mine["pin"])
    assert pin.check_pin(verifier, vkey, typed) is not None, "the device accepts the PIN"
    assert pin.check_pin(verifier, vkey, "000000") is None
    assert (mine["role"], mine["is_active"]) == ("cashier", True)

    new = t.new_pin()
    assert t.put_pin(ana["id"], new).status_code == 204
    verifier = PinVerifier.model_validate(staff_of_snapshot()[ana["id"]]["pin"])
    assert pin.check_pin(verifier, vkey, new) is not None
    assert pin.check_pin(verifier, vkey, typed) is None, "the old PIN no longer works"
    assert t.read(ana["id"]).json()["version"] == 2 and t.audits(ana["id"]) == [
        "staff.created",
        "staff.pin_set",
    ]
    assert t.lookups(ana["id"])[CENTRO] == SECRETS.pin_lookup(CENTRO, new)

    assert t.call("DELETE", f"{STAFF}/{ana['id']}").status_code == 204
    assert ana["id"] not in staff_of_snapshot(), "a deactivated person leaves the snapshot"
    after = t.row(ana["id"])
    assert after[2] is False and after[3] > 2, "kept, with its history"


def test_two_active_people_of_a_location_cannot_share_a_pin(t: Team) -> None:
    shared = t.new_pin()
    ana = t.person(pin_code=shared)
    bea_name = t.name("Bea")
    dup = t.create(
        {"display_name": bea_name, "role": "waiter", "location_ids": [str(CENTRO)], "pin": shared}
    )
    assert error(dup)[:2] == (409, "conflict") and shared not in dup.text
    assert t.count(bea_name) == 0, "nothing was made"
    assert t.collisions() == 1, "and the collision was kept in the log"

    bea = t.person(name="Bea")
    r = t.put_pin(bea["id"], shared)
    assert error(r)[:2] == (409, "conflict")
    assert t.read(bea["id"]).json()["has_pin"] is False and t.row(bea["id"])[3] == 1
    assert t.put_pin(ana["id"], shared).status_code == 204, "one's own PIN again is not a clash"

    elsewhere = t.person(locations=(POLANCO,), pin_code=shared, name="Polanco")
    assert elsewhere["has_pin"] is True, "another location may use the same PIN"
    both = t.create(
        {
            "display_name": t.name("Dos"),
            "role": "waiter",
            "location_ids": [str(POLANCO), str(CENTRO)],
            "pin": shared,
        }
    )
    assert error(both)[:2] == (409, "conflict"), "a clash at one of the locations is a clash"

    assert t.call("DELETE", f"{STAFF}/{ana['id']}").status_code == 204
    assert t.put_pin(bea["id"], shared).status_code == 204, "a deactivated person frees the PIN"
    # TM-694: a person brought back never has the old PIN, so it cannot clash with Bea's
    back = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"is_active": True})
    assert (back.status_code, back.json()["is_active"], back.json()["has_pin"]) == (
        200,
        True,
        False,
    )
    assert t.collisions() == 3, "no new collision: the old PIN was not tried"


def test_bringing_a_person_back_clears_the_pin_and_the_old_one_never_returns(t: Team) -> None:
    old = t.new_pin()
    ana = t.person(pin_code=old)
    ben = t.person(name="Ben", pin_code=t.new_pin())
    assert t.call("DELETE", f"{STAFF}/{ana['id']}").status_code == 204
    back = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"is_active": True})
    assert (back.status_code, back.json()["is_active"], back.json()["has_pin"]) == (
        200,
        True,
        False,
    )
    assert t.lookups(ana["id"]) == {CENTRO: None}
    assert t.row(ana["id"])[4:] == (None, None, None, None)
    after = t.m.qr.one(
        "select after from public.audit_log where entity_id = %s and action = 'staff.updated'"
        " order by ts desc, id desc limit 1",
        (UUID(ana["id"]),),
    )
    assert after["pin_cleared"] == "reactivated" and after["has_pin"] is False
    assert old not in json.dumps(after)
    # the old PIN is free for a colleague, and a new one for her is set as usual
    assert t.put_pin(ben["id"], old).status_code == 204
    assert t.put_pin(ana["id"], t.new_pin()).status_code == 204
    assert t.read(ana["id"]).json()["has_pin"] is True
    # an active person with a PIN is not touched by is_active true again
    same = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"is_active": True})
    assert same.json()["has_pin"] is True


def test_bringing_a_person_back_ends_the_tokens_their_pin_sessions_got(t: Team) -> None:
    """TM-717: the old PIN is cleared on re-activation, so the back-office tokens it got stop."""
    ana = t.person(pin_code=t.new_pin())
    who = UUID(ana["id"])
    admin = t.m.qr.admin
    session, device = uuid4(), uuid4()
    admin.execute("set session_replication_role = replica")
    admin.execute(
        "insert into public.pos_pin_session (id, tenant_id, location_id, staff_id, device_id,"
        " started_at, proof, flags)"
        " values (%s, %s, %s, %s, %s, now(), repeat('A', 43) || '=', '{}')",
        (session, TENANT, CENTRO, who, device),
    )
    admin.execute(
        "insert into public.pos_session_token (tenant_id, location_id, pin_session_id, device_id,"
        " staff_id, token_hash, expires_at, created_at) values (%s, %s, %s, %s, %s,"
        " md5(random()::text) || md5(random()::text), now() + interval '5 minutes',"
        " now() - interval '1 minute')",
        (TENANT, CENTRO, session, device, who),
    )
    admin.execute("set session_replication_role = origin")
    count = "select count(*) from public.pos_session_token where staff_id = %s"
    assert t.m.qr.one(count, (who,)) == 1
    assert t.call("DELETE", f"{STAFF}/{ana['id']}").status_code == 204
    assert t.call("PATCH", f"{STAFF}/{ana['id']}", json={"is_active": True}).status_code == 200
    assert t.m.qr.one(count, (who,)) == 0


def test_leftover_lookups_with_no_pin_are_cleared_when_a_person_comes_back(t: Team) -> None:
    """TM-717: lookups left without a PIN (no salt) are a PIN to clear: a colleague holding the
    same lookup no longer makes the re-activation a 409."""
    ana = t.person()
    ben = t.person(name="Ben", pin_code=t.new_pin())
    assert t.call("DELETE", f"{STAFF}/{ana['id']}").status_code == 204
    t.m.qr.admin.execute(
        "update public.staff_location set pin_lookup = (select pin_lookup from"
        " public.staff_location where staff_id = %s and location_id = %s)"
        " where staff_id = %s and location_id = %s",
        (UUID(ben["id"]), CENTRO, UUID(ana["id"]), CENTRO),
    )
    assert t.lookups(ana["id"])[CENTRO] is not None and t.row(ana["id"])[4] is None
    back = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"is_active": True})
    assert (back.status_code, back.json()["is_active"], back.json()["has_pin"]) == (
        200,
        True,
        False,
    )
    assert t.lookups(ana["id"]) == {CENTRO: None}


def _leave_a_lookup(t: Team, person: str, like: str) -> None:
    """Copies `like`'s PIN lookup onto `person` (no PIN): a lookup with nothing behind it."""
    t.m.qr.admin.execute(
        "update public.staff_location set pin_lookup = (select pin_lookup from"
        " public.staff_location where staff_id = %s and location_id = %s)"
        " where staff_id = %s and location_id = %s",
        (UUID(like), CENTRO, UUID(person), CENTRO),
    )


def test_clearing_only_leftover_lookups_is_not_audited_as_a_cleared_pin(t: Team) -> None:
    """TM-737: no PIN went (has_pin false before and after), so the audit says no `pin_cleared`."""
    ana = t.person()
    ben = t.person(name="Ben", pin_code=t.new_pin())
    assert t.call("DELETE", f"{STAFF}/{ana['id']}").status_code == 204
    _leave_a_lookup(t, ana["id"], ben["id"])
    back = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"is_active": True})
    assert back.status_code == 200
    assert t.lookups(ana["id"]) == {CENTRO: None}
    after = t.m.qr.one(
        "select after from public.audit_log where entity_id = %s and action = 'staff.updated'"
        " order by ts desc, id desc limit 1",
        (UUID(ana["id"]),),
    )
    assert "pin_cleared" not in after and after["is_active"] is True


def test_renaming_an_active_person_clears_lookups_left_without_a_pin(t: Team) -> None:
    """TM-737: a leftover lookup blocks a colleague's PIN; any change to the person drops it."""
    ana = t.person()
    t.m.qr.admin.execute(
        "update public.staff_location set pin_lookup = decode(md5(random()::text)"
        " || md5(random()::text), 'hex') where staff_id = %s",
        (UUID(ana["id"]),),
    )
    assert t.lookups(ana["id"])[CENTRO] is not None and t.row(ana["id"])[4] is None
    done = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"display_name": t.name("Ana Luz")})
    assert done.status_code == 200
    assert t.lookups(ana["id"]) == {CENTRO: None}


def test_a_person_with_a_pin_and_no_place_comes_back_with_the_pin_cleared(t: Team) -> None:
    """TM-717: no place left means no lookups to write; the re-activation must not fail on it."""
    ana = t.person(pin_code=t.new_pin())
    assert t.call("DELETE", f"{STAFF}/{ana['id']}").status_code == 204
    t.m.qr.admin.execute(
        "delete from public.staff_location where staff_id = %s", (UUID(ana["id"]),)
    )
    back = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"is_active": True})
    assert (back.status_code, back.json()["is_active"], back.json()["has_pin"]) == (
        200,
        True,
        False,
    )


def test_each_person_says_whether_this_manager_may_edit_them(t: Team) -> None:
    cashier = t.person(name="Caja")
    chief = t.person("owner", name="Jefe")
    boss = t.person("manager", name="Gerente")
    polanco = t.person(locations=(POLANCO,), name="Polanco")
    both = t.person(locations=(CENTRO, POLANCO), name="Ambos")
    mine = {p["id"]: p for p in t.call("GET", f"{STAFF}?limit=100", MANAGER).json()["items"]}
    assert mine[cashier["id"]]["editable"] is True
    assert mine[chief["id"]]["editable"] is False, "only an owner touches an owner"
    assert mine[boss["id"]]["editable"] is False, "a manager touches only the POS roles"
    assert mine[both["id"]]["editable"] is False, "seen, but a location is out of scope"
    assert polanco["id"] not in mine
    assert t.read(both["id"], MANAGER).json()["editable"] is False
    assert t.read(cashier["id"], MANAGER).json()["editable"] is True
    theirs = {p["id"]: p for p in t.call("GET", f"{STAFF}?limit=100", OWNER).json()["items"]}
    assert all(theirs[p["id"]]["editable"] is True for p in (cashier, chief, boss, polanco, both))
    admin = t.m.qr.cashier("admin")
    seen = {p["id"]: p for p in t.call("GET", f"{STAFF}?limit=100", admin).json()["items"]}
    assert seen[chief["id"]]["editable"] is False and seen[boss["id"]]["editable"] is True
    # what the screen hides is what the server refuses
    r = t.call("PATCH", f"{STAFF}/{boss['id']}", MANAGER, json={"display_name": "Otro"})
    assert error(r)[:2] == (403, "forbidden")


def test_too_many_refused_pins_are_answered_429_and_nothing_is_made(t: Team) -> None:
    me = t.m.qr.cashier("admin")  # an account of its own: no collisions before this test
    taken = t.new_pin()
    t.person(pin_code=taken, user=me)
    for n in range(5):
        r = t.create(
            {
                "display_name": t.name(f"Dup{n}"),
                "role": "waiter",
                "location_ids": [str(CENTRO)],
                "pin": taken,
            },
            me,
        )
        assert error(r)[:2] == (409, "conflict"), n
    name = t.name("Libre")
    r = t.create(
        {"display_name": name, "role": "waiter", "location_ids": [str(CENTRO)], "pin": t.new_pin()},
        me,
    )
    assert error(r)[:2] == (429, "rate_limited")
    assert int(r.headers["Retry-After"]) > 0 and t.count(name) == 0
    lock = t.put_pin(t.person(name="Otra", user=me)["id"], t.new_pin(), me)
    assert lock.status_code == 429, "every PIN of that manager waits, colliding or not"
    assert t.person(name="SinPin", user=me)["has_pin"] is False, "no PIN: not held back"


def test_a_person_with_no_location_gets_a_clear_422_on_a_pin(t: Team) -> None:
    lonely = uuid4()
    t.ids.append(lonely)
    t.m.qr.admin.execute(
        "insert into public.staff (id, tenant_id, display_name, pos_role)"
        " values (%s, %s, %s, 'cashier')",
        (lonely, TENANT, t.name("Sola")),
    )
    r = t.put_pin(str(lonely), t.new_pin())
    assert error(r) == (422, "validation_error", ["location_ids"])
    assert t.row(lonely)[4:] == (None, None, None, None)


def test_the_idempotency_key_sees_the_pin_through_a_keyed_hash(t: Team) -> None:
    key = f"pin-{uuid4()}"
    body = {
        "display_name": t.name("Ana"),
        "role": "waiter",
        "location_ids": [str(CENTRO)],
        "pin": t.new_pin(),
    }
    first = t.create(body, OWNER, key)
    assert first.status_code == 201
    assert t.create(body, OWNER, key).json() == first.json()
    other = t.create({**body, "pin": t.new_pin()}, OWNER, key)
    assert error(other)[:2] == (409, "idempotency_conflict")
    stored = t.m.qr.one(
        "select fingerprint from public.api_idempotency_key where user_id = %s"
        " order by created_at desc limit 1",
        (OWNER,),
    )
    assert body["pin"] not in stored


def test_no_form_of_a_pin_is_in_an_answer_an_audit_row_a_key_or_a_log(
    t: Team, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    first, second, refused = t.new_pin(), t.new_pin(), t.new_pin()
    answers: list[str] = []

    def keep(answer: Any) -> Any:
        answers.append(answer.text + str(dict(answer.headers)))
        return answer

    ana = keep(
        t.create(
            {
                "display_name": t.name("Ana"),
                "role": "cashier",
                "location_ids": [str(CENTRO)],
                "pin": first,
            },
            OWNER,
            f"k-{uuid4()}",
        )
    ).json()
    bea = t.person(name="Bea")
    keep(t.put_pin(bea["id"], second))
    keep(t.put_pin(bea["id"], first))  # a clash
    keep(
        t.create(
            {
                "display_name": t.name("Dup"),
                "role": "waiter",
                "location_ids": [str(CENTRO)],
                "pin": first,
            }
        )
    )
    for bad in (f"{refused}x", f" {refused}", f"{refused}{refused}", "٣٣٣٣٣٣"):
        r = keep(t.put_pin(bea["id"], bad))
        assert r.status_code == 422 and refused not in r.text and bad not in r.text, bad
    assert (
        keep(t.call("PUT", f"{STAFF}/{bea['id']}/pin", json={"pin": int(refused)})).status_code
        == 422
    )
    keep(t.call("PUT", f"{STAFF}/{bea['id']}/pin", json={"pin": refused, "extra": 1}))
    keep(t.call("PUT", f"{STAFF}/{uuid4()}/pin", json={"pin": refused}))
    keep(t.read(ana["id"]))
    keep(t.call("GET", STAFF))
    keep(t.call("PATCH", f"{STAFF}/{bea['id']}", json={"role": "manager"}, user=MANAGER))
    me = t.m.qr.cashier("admin")  # until its answer is 429
    for n in range(5):
        keep(
            t.create(
                {
                    "display_name": t.name(f"Dup{n}"),
                    "role": "waiter",
                    "location_ids": [str(CENTRO)],
                    "pin": first,
                },
                me,
            )
        )
    waits = keep(
        t.create(
            {
                "display_name": t.name("Espera"),
                "role": "waiter",
                "location_ids": [str(CENTRO)],
                "pin": refused,
            },
            me,
        )
    )
    assert waits.status_code == 429
    lim = t.m.qr.cashier("admin")
    extra = [t.new_pin() for _ in range(21)]
    limited = [keep(t.put_pin(bea["id"], digits, lim)) for digits in extra]
    assert [r.status_code for r in limited][-1] == 429

    audit_rows = t.m.qr.admin.execute(
        "select coalesce(string_agg(row_to_json(a)::text, ' '), '') from public.audit_log a"
        " where tenant_id = %s and ts >= %s",
        (TENANT, t.started),
    ).fetchone()
    keys = t.m.qr.admin.execute(
        "select coalesce(string_agg(row_to_json(k)::text, ' '), '')"
        " from public.api_idempotency_key k"
        " where user_id = any(%s)",
        (t.users,),
    ).fetchone()
    assert audit_rows is not None and keys is not None
    pins = (first, second, refused, *extra)
    # TM-623: texts that spell each PIN inside an id or a number must not count as a leak.
    collisions = "".join(
        f'{{"id":"01a2{d}0888640079","at":"2026-12-12T10:11:12.{d}"}}' for d in pins
    )
    searched = [*answers, audit_rows[0], keys[0], caplog.text, collisions]
    assert len(searched[-4]) > 0 and "staff.pin_set" in searched[-4]

    salt, _, iterations, _ = t.row(ana["id"])[4:]
    stored_key = pin.pin_key(first, bytes(salt), iterations)
    for digits in pins:
        raw, lookup = digits.encode(), SECRETS.pin_lookup(CENTRO, digits)
        forms = {digits, raw.hex(), pin.b64(raw), lookup.hex(), pin.b64(lookup)}
        forms |= {"\\x" + lookup.hex(), "\\x" + raw.hex(), digits * 2}  # digits * 2: a doubled PIN
        if digits == first:
            forms |= {stored_key.hex(), pin.b64(stored_key), "\\x" + stored_key.hex()}
        for text in searched:
            for form in forms:
                assert not shows(form, text, plain=form == digits), (digits, form)
    assert "staff.write_refused" in caplog.text and bea["id"] in caplog.text


def test_a_manager_makes_and_changes_only_the_pos_roles(
    t: Team, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    cashier = t.person("cashier", user=MANAGER)
    assert cashier["role"] == "cashier"
    for role in ("manager", "admin", "owner"):
        name = t.name(f"Jefe {role}")
        r = t.create({"display_name": name, "role": role, "location_ids": [str(CENTRO)]}, MANAGER)
        assert error(r)[:2] == (403, "forbidden"), role
        assert t.count(name) == 0
    r = t.call("PATCH", f"{STAFF}/{cashier['id']}", MANAGER, json={"role": "kitchen"})
    assert (r.status_code, r.json()["role"]) == (200, "kitchen")
    before = t.snapshot_of(cashier["id"])
    for role in ("manager", "admin", "owner", "support"):
        r = t.call("PATCH", f"{STAFF}/{cashier['id']}", MANAGER, json={"role": role})
        assert r.status_code in (403, 422), role
    assert t.snapshot_of(cashier["id"]) == before

    boss = t.person("manager")
    frozen = t.snapshot_of(boss["id"])
    for method, url, body in (
        ("PATCH", f"{STAFF}/{boss['id']}", {"display_name": "Otro"}),
        ("PATCH", f"{STAFF}/{boss['id']}", {"role": "cashier"}),
        ("PATCH", f"{STAFF}/{boss['id']}", {"display_name": t.name("Jefe")}),
        ("DELETE", f"{STAFF}/{boss['id']}", None),
        ("PUT", f"{STAFF}/{boss['id']}/pin", {"pin": t.new_pin()}),
    ):
        r = t.call(method, url, MANAGER, json=body)
        assert error(r)[:2] == (403, "forbidden"), (method, url)
    assert t.snapshot_of(boss["id"]) == frozen, "nothing of the manager changed"
    refused = [x for x in caplog.records if x.getMessage().startswith("staff.write_refused")]
    assert any(boss["id"] in x.getMessage() for x in refused), "403s are logged with ids"
    assert all(str(MANAGER) in x.getMessage() for x in refused)
    assert t.audits(boss["id"]) == ["staff.created"]

    admin = t.m.qr.cashier("admin")
    t.users.append(admin)
    other = t.person("manager", user=admin)
    assert (
        t.call("PATCH", f"{STAFF}/{other['id']}", admin, json={"role": "admin"}).status_code == 200
    )
    for user in (OWNER, admin):
        r = t.create(
            {"display_name": "Soporte", "role": "support", "location_ids": [str(CENTRO)]}, user
        )
        assert error(r) == (422, "validation_error", ["role"])

    waiter = t.m.qr.cashier("waiter")
    for method, url, payload in (
        ("GET", STAFF, None),
        ("POST", STAFF, {"display_name": "A", "role": "cashier", "location_ids": [str(CENTRO)]}),
        ("PATCH", f"{STAFF}/{boss['id']}", {"display_name": "B"}),
        ("DELETE", f"{STAFF}/{boss['id']}", None),
        ("PUT", f"{STAFF}/{boss['id']}/pin", {"pin": "123456"}),
    ):
        r = t.call(method, url, waiter, json=payload)
        assert error(r)[:2] == (403, "forbidden"), (method, url)
    assert t.snapshot_of(boss["id"]) == frozen


def test_only_an_owner_touches_an_owner(t: Team, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    admin = t.m.qr.cashier("admin")
    chief = t.person("owner")  # made by an owner
    ana = t.person("cashier", pin_code=t.new_pin())
    frozen = {p["id"]: t.snapshot_of(p["id"]) for p in (chief, ana)}
    name = t.name("Otro dueño")
    r = t.create({"display_name": name, "role": "owner", "location_ids": [str(CENTRO)]}, admin)
    assert error(r)[:2] == (403, "forbidden") and t.count(name) == 0
    attempts: tuple[tuple[str, str, Any, str], ...] = (
        ("PATCH", ana["id"], {"role": "owner"}, "a new owner role"),
        ("PATCH", chief["id"], {"display_name": t.name("X")}, "an owner's name"),
        ("PATCH", chief["id"], {"role": "manager"}, "an owner's role"),
        ("PATCH", chief["id"], {"is_active": False}, "an owner's state"),
        ("DELETE", chief["id"], None, "an owner's deactivation"),
        ("PUT", f"{chief['id']}/pin", {"pin": t.new_pin()}, "an owner's PIN"),
    )
    for method, tail, body, what in attempts:
        url = tail if tail.startswith("/") else f"{STAFF}/{tail}"
        r = t.call(method, url, admin, json=body)
        assert error(r)[:2] == (403, "forbidden"), what
    assert {p["id"]: t.snapshot_of(p["id"]) for p in (chief, ana)} == frozen
    logged = [x.getMessage() for x in caplog.records if "staff.write_refused" in x.getMessage()]
    assert any(chief["id"] in x for x in logged) and any(ana["id"] in x for x in logged)
    assert all(str(admin) in x for x in logged)
    # an owner may, and an admin still does everything else
    assert t.call("PATCH", f"{STAFF}/{ana['id']}", OWNER, json={"role": "owner"}).status_code == 200
    assert (
        t.call("PATCH", f"{STAFF}/{chief['id']}", admin, json={"role": "admin"}).status_code == 403
    )
    assert t.person("manager", user=admin)["role"] == "manager"


def test_the_twenty_first_request_with_a_pin_in_an_hour_is_429_colliding_or_not(
    t: Team, monkeypatch: pytest.MonkeyPatch
) -> None:
    me, other = t.m.qr.cashier("admin"), t.m.qr.cashier("admin")
    ana = t.person(user=me)
    for n in range(20):
        assert t.put_pin(ana["id"], t.new_pin(), me).status_code == 204, n
    assert t.collisions() == 0, "none of the 20 collided"
    derived: list[int] = []
    real = _derive

    def counting(*args: Any, **kwargs: Any) -> Any:
        derived.append(1)
        return real(*args, **kwargs)

    monkeypatch.setattr("mermia_api.v1.staff._derive", counting)
    r = t.put_pin(ana["id"], t.new_pin(), me)
    assert error(r)[:2] == (429, "rate_limited") and int(r.headers["Retry-After"]) > 0
    assert not derived, "refused before any PBKDF2"
    new = t.create(
        {
            "display_name": t.name("Nueva"),
            "role": "waiter",
            "location_ids": [str(CENTRO)],
            "pin": t.new_pin(),
        },
        me,
    )
    assert error(new)[:2] == (429, "rate_limited") and not derived
    assert t.count(t.name("Nueva")) == 0
    assert t.person(name="SinPin", user=me)["has_pin"] is False, "no PIN: not counted"
    assert t.call("GET", STAFF, me).status_code == 200
    assert t.put_pin(ana["id"], t.new_pin(), other).status_code == 204, "another account is free"
    assert t.put_pin(ana["id"], t.new_pin()).status_code == 204, "and so is the owner"
    rows = t.m.qr.one(
        "select count(*) from public.audit_log where tenant_id = %s and actor_user_id = %s"
        " and action = 'staff.pin_attempt' and ts >= %s",
        (TENANT, me, t.started),
    )
    assert rows == 20, "the refused ones write nothing"


def test_a_person_is_reached_only_when_all_their_locations_are_in_scope(t: Team) -> None:
    centro = t.person()
    polanco = t.person(locations=(POLANCO,), name="Polanco")
    both = t.person(locations=(CENTRO, POLANCO), name="Ambos", pin_code=t.new_pin())
    frozen = {p["id"]: t.snapshot_of(p["id"]) for p in (centro, polanco, both)}

    seen = t.listed(MANAGER)
    assert centro["id"] in seen and polanco["id"] not in seen
    assert both["id"] in seen, "seen, with only the locations the manager has"
    assert t.read(both["id"], MANAGER).json()["location_ids"] == [str(CENTRO)]
    assert error(t.read(polanco["id"], MANAGER))[:2] == (404, "not_found")
    assert polanco["id"] in t.listed(OWNER)

    for person in (polanco, both):
        for method, url, body in (
            ("PATCH", f"{STAFF}/{person['id']}", {"display_name": "Otro"}),
            ("DELETE", f"{STAFF}/{person['id']}", None),
            ("PUT", f"{STAFF}/{person['id']}/pin", {"pin": t.new_pin()}),
        ):
            r = t.call(method, url, MANAGER, json=body)
            assert error(r)[:2] == (404, "not_found"), (method, person["display_name"])
    r = t.call(
        "PATCH",
        f"{STAFF}/{centro['id']}",
        MANAGER,
        json={"location_ids": [str(CENTRO), str(POLANCO)]},
    )
    assert error(r)[:2] == (404, "not_found"), (
        "a manager cannot send a person to a location they lack"
    )
    assert {p["id"]: t.snapshot_of(p["id"]) for p in (centro, polanco, both)} == frozen

    outsider = t.create(
        {"display_name": t.name("Fuera"), "role": "cashier", "location_ids": [str(POLANCO)]},
        MANAGER,
    )
    ghost = t.create(
        {"display_name": t.name("Fuera"), "role": "cashier", "location_ids": [str(uuid4())]},
        MANAGER,
    )
    assert error(outsider)[:2] == (404, "not_found")
    assert outsider.json()["error"]["message"] == ghost.json()["error"]["message"]
    assert t.count(t.name("Fuera")) == 0


def test_another_tenants_people_and_locations_are_404_and_stay_as_they_were(t: Team) -> None:
    mine = t.person(pin_code=t.new_pin())
    theirs = str(t.person2)
    for method, url, body in (
        ("GET", f"{STAFF}/{theirs}", None),
        ("PATCH", f"{STAFF}/{theirs}", {"display_name": "Mía", "is_active": False}),
        ("DELETE", f"{STAFF}/{theirs}", None),
        ("PUT", f"{STAFF}/{theirs}/pin", {"pin": t.new_pin()}),
    ):
        r = t.call(method, url, OWNER, json=body)
        assert error(r)[:2] == (404, "not_found"), (method, url)
    assert theirs not in t.listed(OWNER, "&include_inactive=true")
    for made in (
        {"display_name": "Mía", "role": "cashier", "location_ids": [str(t.location2)]},
        {"display_name": "Mía", "role": "cashier", "location_ids": [str(CENTRO), str(t.location2)]},
    ):
        assert error(t.create(made))[:2] == (404, "not_found")
    frozen = t.snapshot_of(mine["id"])
    r = t.call("PATCH", f"{STAFF}/{mine['id']}", json={"location_ids": [str(t.location2)]})
    assert error(r)[:2] == (404, "not_found")
    assert t.snapshot_of(mine["id"]) == frozen
    assert t.snapshot_of(t.person2) == t.person2_before
    assert t.count("Mía") == 0


def test_adding_a_location_removes_the_pin_and_removing_one_keeps_it(t: Team) -> None:
    typed = t.new_pin()
    ana = t.person(pin_code=typed)
    r = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"location_ids": [str(CENTRO), str(POLANCO)]})
    assert r.status_code == 200 and r.json()["has_pin"] is False
    assert t.lookups(ana["id"]) == {CENTRO: None, POLANCO: None}
    assert t.row(ana["id"])[4:] == (None, None, None, None)
    assert t.audits(ana["id"]) == ["staff.created", "staff.updated"]
    after = t.m.qr.one(
        "select after from public.audit_log where entity_id = %s and action = 'staff.updated'",
        (UUID(ana["id"]),),
    )
    assert after["pin_cleared"] == "locations_changed" and after["has_pin"] is False

    assert t.put_pin(ana["id"], typed).status_code == 204
    assert t.lookups(ana["id"]) == {
        CENTRO: SECRETS.pin_lookup(CENTRO, typed),
        POLANCO: SECRETS.pin_lookup(POLANCO, typed),
    }
    r = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"location_ids": [str(POLANCO)]})
    assert (r.status_code, r.json()["has_pin"], r.json()["location_ids"]) == (
        200,
        True,
        [str(POLANCO)],
    )
    assert set(t.lookups(ana["id"])) == {POLANCO}
    version = r.json()["version"]
    same = t.call("PATCH", f"{STAFF}/{ana['id']}", json={"location_ids": [str(POLANCO)]})
    assert same.json()["version"] == version and t.audits(ana["id"]).count("staff.updated") == 2


def _as(conn: psycopg.Connection[Any], user: UUID, role: str) -> None:
    claims = json.dumps(
        {
            "role": "authenticated",
            "tenant_id": str(TENANT),
            "app_user_id": str(user),
            "app_role": role,
            "session": "account",
            "location_ids": None,
            "sub": str(uuid4()),
        }
    )
    conn.execute("set local role authenticated")
    conn.execute("select set_config('request.jwt.claims', %s, true)", (claims,))


def test_two_managers_creating_the_same_pin_at_once_leave_one_person(db_url: str, t: Team) -> None:
    """Two connections, two managers, one PIN, one location: one creates, the other is told the
    PIN is taken (the second waits for the first's locks, then finds the PIN)."""
    shared = t.new_pin()
    one_manager, other_manager = t.m.qr.cashier("manager"), t.m.qr.cashier("manager")
    results: dict[str, str] = {}
    ids = {"first": uuid4(), "second": uuid4()}
    t.ids.extend(ids.values())  # cleaned up whatever happens

    def make(who: str, user: UUID, role: str, conn: psycopg.Connection[Any], wait: bool) -> None:
        _as(conn, user, role)
        material = _derive(SECRETS, TENANT, ids[who], [CENTRO], shared)
        row = conn.execute(
            "select outcome from app.create_staff(%s::jsonb, %s, %s, %s, %s, %s, %s, %s)",
            (
                json.dumps({"display_name": t.name(who), "role": "cashier"}),
                ids[who],
                [CENTRO],
                *material.args(),
            ),
        ).fetchone()
        assert row is not None
        results[who] = row[0]
        if wait:
            time.sleep(0.5)  # holds its locks a while: the other must queue behind them
        conn.commit()

    with psycopg.connect(db_url) as one, psycopg.connect(db_url) as two:
        first = threading.Thread(target=make, args=("first", one_manager, "manager", one, True))
        second = threading.Thread(
            target=make, args=("second", other_manager, "manager", two, False)
        )
        first.start()
        time.sleep(0.2)
        second.start()
        first.join(10)
        second.join(10)
    assert sorted(results.values()) == ["created", "pin_taken"], results
    rows = t.m.qr.one(
        "select count(*) from public.staff_location where location_id = %s and pin_lookup = %s"
        " and staff_is_active",
        (CENTRO, SECRETS.pin_lookup(CENTRO, shared)),
    )
    assert rows == 1
