"""#1764 ("personal-al-momento", proposed, recommended default; waiter loop r37): the mock's team
as Personal leaves it, so a person a manager adds reaches the tablets, and one given up
(dado de baja) leaves them, as on the real server.

- The demo's four people (Marisol, Beto, Ana, Chuy) are fixed: a change to one of them is
  echoed, never kept (`demo.STAFF`), so a browser test cannot take a demo person away from the
  others.
- A person made with `POST /v1/staff` is kept, with their PIN, and so is what is done to them
  later: an edit, a new PIN, `DELETE` (dado de baja: `is_active` false). Each change gets the
  next number of the sequence (`PosState._next`), so the next pull of every device carries it:
  a member as an upsert (a PIN verifier made for the device that pulls), anyone else as a
  deleted id, as the real `app.pos_sync_members` does.
- A member is active and works at the demo location. A PIN session, a push and `GET /v1/me`
  know only members: one given up gets no token, and a token they had stops working (`401`).
- Kept people live in the caller's `X-Mock-Scope`: a browser test adds people only it sees,
  on the back office and on the tablets of its own browser. No header: the shared team, for a
  person trying the mock by hand.

The PIN itself never leaves here: a device gets its verifier, `GET /v1/staff` says `has_pin`.
"""

import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from uuid import UUID, uuid4

from tamal_contracts import identity as i
from tamal_contracts import pin
from tamal_contracts.permissions import Permission, Role, pin_session_permissions
from tamal_contracts.sync import Changes
from tamal_mock_api import demo


@dataclass(frozen=True, slots=True)
class _Pin:
    """What the server keeps of a PIN: its salt and its key (never the digits)."""

    salt: bytes
    key: bytes
    digits: int


def _pin_of(digits: str, salt: bytes) -> _Pin:
    return _Pin(salt, pin.pin_key(digits, salt, pin.MIN_ITERATIONS), len(digits))


MOST_SCOPES = 1000
"""#1768: the scopes that added people the mock keeps at once (a browser test's scope lives
for one test; a full e2e run writes a few dozen)."""

_DEMO_PINS = {
    uid: _pin_of(demo.PINS[uid], demo.uid(f"salt:{key}").bytes)
    for key, uid in demo.STAFF_KEYS.items()
}


@dataclass(slots=True)
class _Kept:
    """The people one scope added: their rows, PINs and the number of each one's last change."""

    rows: dict[UUID, i.Staff] = field(default_factory=dict)
    pins: dict[UUID, _Pin] = field(default_factory=dict)
    marks: dict[UUID, int] = field(default_factory=dict)


class Roster:
    def __init__(self, next_seq: Callable[[], int]) -> None:
        self._next = next_seq
        self._scopes: dict[str | None, _Kept] = {}

    def _kept(self, scope: str | None) -> _Kept:
        """A scope's people to write to: made on its first added person. #1768: at most
        `MOST_SCOPES` are kept; a new one drops the scope that added a person least recently.
        The shared team (no header, people added by hand) is never dropped."""
        kept = self._scopes.pop(scope, None) or _Kept()
        self._scopes[scope] = kept  # the newest add goes last
        while len(self._scopes) > MOST_SCOPES:
            oldest = next((s for s in self._scopes if s is not None), None)
            if oldest is None:
                break
            del self._scopes[oldest]
        return kept

    def _seen(self, scope: str | None) -> _Kept:
        """A scope's people to read: a scope that added nobody keeps nothing (a read of any
        header value never grows the mock's memory)."""
        return self._scopes.get(scope) or _Kept()

    # What Personal writes ---------------------------------------------------------------------

    def rows(self, scope: str | None) -> list[i.Staff]:
        """Everyone `GET /v1/staff` lists: the demo's people, then the ones this scope added."""
        return [*demo.STAFF, *self._seen(scope).rows.values()]

    def add(self, scope: str | None, body: i.StaffCreate) -> i.Staff:
        row = i.Staff(
            id=uuid4(),
            display_name=body.display_name,
            role=body.role,
            location_ids=body.location_ids,
            is_active=True,
            has_pin=body.pin is not None,
            version=1,
            editable=True,
        )
        kept = self._kept(scope)
        kept.rows[row.id] = row
        if body.pin is not None:
            kept.pins[row.id] = _pin_of(body.pin, secrets.token_bytes(pin.SALT_BYTES))
        kept.marks[row.id] = self._next()
        return row

    def change(self, scope: str | None, row: i.Staff) -> None:
        """An edit (already settled: a PIN the change cleared says `has_pin` false). A demo
        person's is echoed, not kept."""
        kept = self._seen(scope)
        if row.id not in kept.rows:
            return
        kept.rows[row.id] = row
        if not row.has_pin:
            kept.pins.pop(row.id, None)
        kept.marks[row.id] = self._next()

    def give_up(self, scope: str | None, row: i.Staff) -> None:
        """`DELETE /v1/staff/{id}`: dado de baja. Their history keeps their name."""
        kept = self._seen(scope)
        if row.id not in kept.rows:
            return
        old = kept.rows[row.id]
        kept.rows[row.id] = old.model_copy(update={"is_active": False, "version": old.version + 1})
        kept.marks[row.id] = self._next()

    def set_pin(self, scope: str | None, staff_id: UUID, digits: str) -> None:
        kept = self._seen(scope)
        old = kept.rows.get(staff_id)
        if old is None:
            return
        kept.pins[staff_id] = _pin_of(digits, secrets.token_bytes(pin.SALT_BYTES))
        kept.rows[staff_id] = old.model_copy(update={"has_pin": True, "version": old.version + 1})
        kept.marks[staff_id] = self._next()

    # What a device of the location is given and checked against --------------------------------

    def _pins(self, scope: str | None) -> dict[UUID, _Pin]:
        return {**_DEMO_PINS, **self._seen(scope).pins}

    def member(self, scope: str | None, staff_id: UUID) -> i.Staff | None:
        """The person, if they may enter on a device of the location now: active and working
        there. Anyone else (given up, moved, unknown) is None."""
        row = next((r for r in self.rows(scope) if r.id == staff_id), None)
        if row is None or not row.is_active or demo.LOC not in row.location_ids:
            return None
        return row

    def members(self, scope: str | None) -> list[i.Staff]:
        return [r for r in self.rows(scope) if self.member(scope, r.id) is not None]

    def _pos(self, row: i.Staff, verifier_key: bytes, scope: str | None) -> i.PosStaff:
        held = self._pins(scope).get(row.id) if row.has_pin else None
        verifier = (
            None
            if held is None
            else i.PinVerifier(
                digits=held.digits,
                iterations=pin.MIN_ITERATIONS,
                salt_b64=pin.b64(held.salt),
                hash_b64=pin.b64(pin.verifier_hash(verifier_key, held.key)),
            )
        )
        return i.PosStaff(
            id=row.id,
            display_name=row.display_name,
            role=row.role,
            permissions=pin_session_permissions(row.role),  # in by PIN (#648)
            is_active=row.is_active,
            pin=verifier,
        )

    def pos_staff(self, verifier_key: bytes, scope: str | None) -> list[i.PosStaff]:
        """The staff as one device gets them: every verifier made with that device's key."""
        return [self._pos(row, verifier_key, scope) for row in self.members(scope)]

    def proof_keys(self, verifier_key: bytes, scope: str | None) -> dict[UUID, bytes]:
        """Each member's proof key on this device: what a PIN session is checked against."""
        pins = self._pins(scope)
        return {
            row.id: pin.proof_key(verifier_key, pins[row.id].key)
            for row in self.members(scope)
            if row.has_pin and row.id in pins
        }

    def permissions(self, scope: str | None) -> dict[UUID, frozenset[Permission]]:
        """What each member may do in by PIN: who a push names and what they may do."""
        return {row.id: frozenset(pin_session_permissions(row.role)) for row in self.members(scope)}

    def people(self, scope: str | None) -> dict[UUID, tuple[str, Role]]:
        """Everyone ever on the scope's team, with name and role (a person given up too)."""
        return {row.id: (row.display_name, row.role) for row in self.rows(scope)}

    def names(self) -> dict[UUID, str]:
        """Everyone ever on any scope's team by name: what a report names (a person given up
        keeps their name in the history; ids are never shared)."""
        found = {row.id: row.display_name for row in demo.STAFF}
        for kept in self._scopes.values():
            found |= {row.id: row.display_name for row in kept.rows.values()}
        return found

    # What the pull carries ------------------------------------------------------------------------

    def marks(self, scope: str | None) -> dict[UUID, int]:
        """The number of each kept person's last change."""
        return dict(self._seen(scope).marks)

    def changes(
        self, ids: list[UUID], verifier_key: bytes, scope: str | None
    ) -> Changes[i.PosStaff]:
        """A pull's staff part for these people: a member as an upsert, anyone else deleted."""
        upserts: list[i.PosStaff] = []
        deleted: list[UUID] = []
        for staff_id in ids:
            row = self.member(scope, staff_id)
            if row is None:
                deleted.append(staff_id)
            else:
                upserts.append(self._pos(row, verifier_key, scope))
        return Changes[i.PosStaff](upserts=upserts, deleted_ids=deleted)
