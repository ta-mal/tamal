"""#678 (proposed): after `app.rename_device`, the route reads the device's QR id
(`pairing_code_id`) from `public.pos_device`. The row policy already keeps that read in the
caller's tenant; the query names the caller's tenant too, a second safeguard that holds even
where the policy does not (a connection that bypasses it)."""

import datetime as dt
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import pytest

from mermia_api.v1 import device_admin
from tamal_contracts import identity as i

TENANT = uuid4()
DEVICE = uuid4()
LOCATION = uuid4()
NOW = dt.datetime(2026, 12, 13, 12, 0, tzinfo=dt.UTC)


@dataclass
class _Result:
    row: tuple[Any, ...] | None

    def fetchone(self) -> tuple[Any, ...] | None:
        return self.row


@dataclass
class _Conn:
    """Answers `app.rename_device` and the QR id read; keeps every statement it was given."""

    calls: list[tuple[str, tuple[Any, ...]]] = field(default_factory=list)

    def execute(self, sql: str, args: tuple[Any, ...] = ()) -> _Result:
        self.calls.append((sql, tuple(args)))
        if "app.rename_device" in sql:
            row = ("Caja 1", DEVICE, "Barra", LOCATION, "android", "1.0.0", "C", NOW, uuid4())
            return _Result((*row, None, None))
        if "pairing_code_id" in sql:
            return _Result((uuid4(),))
        return _Result(None)


@dataclass
class _Caller:
    tenant_id: UUID


@dataclass
class _Session:
    conn: _Conn
    caller: _Caller

    def require(self, permission: object) -> None:
        return None


def test_the_qr_id_read_after_a_rename_names_the_callers_tenant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(device_admin, "audit", lambda *a, **k: None)
    s = _Session(_Conn(), _Caller(TENANT))
    device = device_admin.rename_device(DEVICE, i.DeviceUpdate(name="Barra"), s)  # type: ignore[arg-type]
    assert device.name == "Barra"
    (read,) = [(sql, args) for sql, args in s.conn.calls if "pairing_code_id" in sql]
    sql, args = read
    assert "tenant_id" in sql, sql
    assert TENANT in args and DEVICE in args
