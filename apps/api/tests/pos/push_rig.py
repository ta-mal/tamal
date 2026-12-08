"""TM-162: what the POS database tests share: paired devices, people with PINs, documents built
the way a correct device builds them, and a push.

The rows a rig makes are committed (the push commits) and removed at the end as the database
owner with triggers off, since the POS tables, the audit log and the PIN sessions refuse deletes.
The locations' counters keep the numbers taken (they only go up).

The server secret of docs/tamal/02-data-model.md section 3.6 is not built yet (#141, #157), so
here a device's verifier key is a hash of its salt and a "sealed" pin key is one byte and the key.
"""

import datetime as dt
import hashlib
import secrets
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import psycopg
from pos_documents import priced

from mermia_api.pos.push_apply import apply_push
from mermia_api.pos.push_store import PushDevice
from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest, PushResponse, as_json

Conn = psycopg.Connection[Any]

T0 = dt.datetime(2026, 12, 3, 14, 0, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
NONE = p.LineAmounts(gross=0, discount=0, net=0, tax=0)
PAIRED = T0 - dt.timedelta(days=30)
"""When the rig's devices were paired, unless a test says otherwise."""


def at(minutes: float) -> dt.datetime:
    return T0 + dt.timedelta(minutes=minutes)


def verifier_key(salt: bytes) -> bytes:
    return hashlib.sha256(b"push tests: verifier key" + salt).digest()


def proof_keys(device: PushDevice, sealed: Mapping[UUID, bytes]) -> dict[UUID, bytes]:
    """The test stand-in for the server secret: open the sealed keys, derive the device's key."""
    key = verifier_key(device.verifier_key_salt)
    return {who: pin.proof_key(key, box[1:]) for who, box in sealed.items()}


@dataclass
class Rig:
    conn: Conn
    db_url: str
    tenant: UUID
    here: UUID
    there: UUID
    item: UUID
    devices: list[UUID] = field(default_factory=list)
    salts: dict[UUID, bytes] = field(default_factory=dict)
    pin_keys: dict[UUID, bytes] = field(default_factory=dict)
    staff: list[UUID] = field(default_factory=list)

    # Setup ------------------------------------------------------------------------------------

    def device(self, location: UUID | None = None, *, paired_at: dt.datetime = PAIRED) -> UUID:
        """A device paired at `location` (here by default), at a pinned instant: the sales facts
        are projected only from the location's first pairing on (TM-291)."""
        loc = location or self.here
        user = self.conn.execute("select id from public.app_user order by id limit 1").fetchone()
        assert user is not None
        row = self.conn.execute(
            """insert into public.pos_device (id, tenant_id, location_id, name, platform,
                                              app_version, folio_prefix, token_hash, paired_by,
                                              paired_at)
               values (%s, %s, %s, 'Caja prueba', 'android', '1.0.0', %s, %s, %s, %s)
               returning verifier_key_salt""",
            (
                device_id := uuid4(),
                self.tenant,
                loc,
                secrets.token_hex(3).upper(),
                secrets.token_hex(32),
                user[0],
                paired_at,
            ),
        ).fetchone()
        self.conn.commit()
        assert row is not None
        self.devices.append(device_id)
        self.salts[device_id] = bytes(row[0])
        return device_id

    def person(self, role: str, *, linked: bool = True) -> UUID:
        """A person with a POS role and a PIN, linked to here."""
        key = secrets.token_bytes(32)
        person = uuid4()
        self.conn.execute(
            """insert into public.staff (id, tenant_id, display_name, pos_role, pin_salt,
                                         pin_key_sealed, pin_iterations, pin_digits)
               values (%s, %s, 'Prueba', %s, %s, %s, 100000, 4)""",
            (person, self.tenant, role, secrets.token_bytes(16), b"\x01" + key),
        )
        if linked:
            self.conn.execute(
                "insert into public.staff_location (tenant_id, staff_id, location_id) "
                "values (%s, %s, %s)",
                (self.tenant, person, self.here),
            )
        self.conn.commit()
        self.staff.append(person)
        self.pin_keys[person] = key
        return person

    def cleanup(self) -> None:
        self.conn.rollback()
        with psycopg.connect(self.db_url) as admin:
            admin.execute("set session_replication_role = replica")
            ids = list(self.devices)
            orders = [
                r[0]
                for r in admin.execute(
                    "select id from public.pos_order where device_id = any(%s)", (ids,)
                )
            ]
            # the sales facts of these orders and their gaps (TM-291), then the POS batches and
            # source left empty
            admin.execute("delete from public.pos_sales_gap where order_id = any(%s)", (orders,))
            tickets = [
                r[0]
                for r in admin.execute(
                    """select t.id from public.sale_ticket t
                       join public.source s on s.id = t.source_id and s.kind = 'mermia_pos'
                       where t.tenant_id = %s and t.external_id = any(%s)""",
                    (self.tenant, [str(o) for o in orders]),
                )
            ]
            for table in ("payment", "sale_line"):
                admin.execute(f"delete from public.{table} where ticket_id = any(%s)", (tickets,))
            admin.execute("delete from public.sale_ticket where id = any(%s)", (tickets,))
            admin.execute(
                """delete from public.import_batch b
                   using public.source s
                   where s.id = b.source_id and s.kind = 'mermia_pos' and s.tenant_id = %s
                     and not exists (select 1 from public.sale_ticket t where t.batch_id = b.id)""",
                (self.tenant,),
            )
            admin.execute(
                """delete from public.source s
                   where s.tenant_id = %s and s.kind = 'mermia_pos' and not exists (
                     select 1 from public.import_batch b where b.source_id = s.id)""",
                (self.tenant,),
            )
            for table in ("pos_order_event", "pos_payment", "pos_order_line", "pos_check"):
                admin.execute(f"delete from public.{table} where order_id = any(%s)", (orders,))
            admin.execute("delete from public.pos_order where id = any(%s)", (orders,))
            for table in ("pos_shift", "pos_cash_movement", "pos_pin_session", "pos_push_key"):
                admin.execute(f"delete from public.{table} where device_id = any(%s)", (ids,))
            admin.execute(
                "delete from public.audit_log where after ->> '_pushed_by_device' = any(%s)",
                ([str(i) for i in ids],),
            )
            admin.execute("delete from public.pos_device where id = any(%s)", (ids,))
            admin.execute(
                "delete from public.staff_location where staff_id = any(%s)", (self.staff,)
            )
            admin.execute("delete from public.staff where id = any(%s)", (self.staff,))

    # Documents --------------------------------------------------------------------------------

    def session(self, device: UUID, who: UUID, started: dt.datetime) -> p.PinSession:
        """What `device` writes when `who` types their PIN on it."""
        key = pin.proof_key(verifier_key(self.salts[device]), self.pin_keys[who])
        session_id = uuid4()
        message = pin.session_message(session_id, who, device, started)
        return p.PinSession(
            id=session_id,
            staff_id=who,
            device_id=device,
            started_at=started,
            proof=pin.prove(key, message),
        )

    def line(
        self,
        device: UUID,
        check: UUID,
        by: UUID,
        *,
        price: int = 2800,
        qty: str = "1",
        t: float = 0,
    ) -> p.OrderLine:
        return p.OrderLine(
            id=uuid4(),
            menu_item_id=self.item,
            name="Taco prueba",
            qty=Decimal(qty),
            price=price,
            tax_rate=Decimal("0.16"),
            check_id=check,
            created_at=at(t),
            created_by=by,
            device_id=device,
            amounts=NONE,
        )

    def order(
        self,
        device: UUID,
        by: UUID,
        lines: Sequence[p.OrderLine] = (),
        *,
        check: UUID | None = None,
        t: float = 0,
        **header: Any,
    ) -> p.Order:
        """An order opened on `device` by `by`, its amounts computed as a device computes them."""
        fields: dict[str, Any] = {
            "id": uuid4(),
            "location_id": self.here,
            "business_date": T0.date(),
            "folio": "T-" + secrets.token_hex(4),
            "channel": p.OrderChannel.dine_in,
            "status": p.OrderStatus.open,
            "opened_at": T0,
            "opened_by": by,
            "assigned_to": by,
            "device_id": device,
            "updated_at": at(t),
            "checks": [p.Check(id=check or uuid4(), seq=1, status=p.CheckStatus.open, totals=ZERO)],
            "lines": list(lines),
            "totals": ZERO,
        }
        return priced(p.Order.model_validate(fields | header))

    def push(
        self,
        device: UUID,
        *,
        orders: Iterable[p.Order] = (),
        shifts: Iterable[p.Shift] = (),
        cash: Iterable[p.CashMovement] = (),
        sessions: Iterable[p.PinSession] = (),
        raw_orders: Iterable[dict[str, Any]] = (),
        key: str | None = None,
        sent: dt.datetime = T0,
        location: UUID | None = None,
        conn: Conn | None = None,
    ) -> PushResponse:
        """One push from `device`, on the rig's connection or on `conn`."""
        request = PushRequest(
            device_id=device,
            location_id=location or self.location_of(device),
            sent_at=sent,
            orders=[*as_json(orders), *raw_orders],
            shifts=as_json(shifts),
            cash_movements=as_json(cash),
            pin_sessions=as_json(sessions),
        )
        return apply_push(
            conn or self.conn,
            device,
            request,
            received_at=sent,
            proof_keys=proof_keys,
            idempotency_key=key,
        )

    def location_of(self, device: UUID) -> UUID:
        row = self.conn.execute(
            "select location_id from public.pos_device where id = %s", (device,)
        ).fetchone()
        self.conn.rollback()
        assert row is not None
        return UUID(str(row[0]))

    # Reading back -----------------------------------------------------------------------------

    def stored(self, order_id: UUID) -> p.Order | None:
        row = self.conn.execute(
            "select app.pos_order_document(%s, %s)::text", (self.tenant, order_id)
        ).fetchone()
        self.conn.rollback()
        return None if row is None or row[0] is None else p.Order.model_validate_json(row[0])

    def count(self, sql: str, *args: object) -> int:
        row = self.conn.execute(sql, args).fetchone()
        self.conn.rollback()
        assert row is not None
        return int(row[0])

    def head(self, location: UUID | None = None) -> int:
        return self.count("select app.sync_head(%s, %s)", self.tenant, location or self.here)
