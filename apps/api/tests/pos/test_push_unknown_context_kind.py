"""TM-922: a row kind of `app.pos_push_context` this API does not know (a migration landed before
the API) is skipped, with only its kind name logged, and never breaks a push."""

import base64
import datetime as dt
import logging
from typing import Any
from uuid import UUID

from mermia_api.pos.push_store import load_known

DEVICE = UUID("f9220000-0000-7000-8000-000000000001")
ITEM = UUID("f9220000-0000-7000-8000-0000000000a1")
STAFF = UUID("f9220000-0000-7000-8000-0000000000b1")
TABLE = UUID("f9220000-0000-7000-8000-0000000000c1")
FUTURE = UUID("f9220000-0000-7000-8000-0000000000d1")
STATION = UUID("f9220000-0000-7000-8000-0000000000e1")
SECRET_VALUE = "row-data-that-must-not-be-logged"


class _Result:
    def __init__(self, rows: list[tuple[Any, ...]]) -> None:
        self._rows = rows

    def fetchall(self) -> list[tuple[Any, ...]]:
        return self._rows


class _Conn:
    def __init__(self, rows: list[tuple[Any, ...]]) -> None:
        self._rows = rows

    def execute(self, sql: str, *_args: Any, **_kwargs: Any) -> _Result:
        # #1811: the location's stations are a read of their own (`app.pos_push_stations`).
        if "pos_push_stations" in sql:
            return _Result([(STATION,)])
        return _Result(self._rows)


def test_unknown_kind_is_skipped_and_only_its_name_is_logged(
    caplog: Any,
) -> None:
    pin = base64.b64encode(b"sealed").decode()
    conn = _Conn(
        [
            ("menu_item", ITEM, ""),
            ("staff", STAFF, "waiter"),
            ("pin", STAFF, pin),
            ("table", TABLE, ""),
            ("kitchen_station", FUTURE, SECRET_VALUE),
        ]
    )
    now = dt.datetime(2026, 12, 15, tzinfo=dt.UTC)
    with caplog.at_level(logging.WARNING):
        known = load_known(conn, DEVICE, [ITEM], now, now)  # type: ignore[arg-type]
    assert known.menu_item_ids == frozenset({ITEM})
    assert set(known.staff) == {STAFF}
    assert known.table_ids == frozenset({TABLE})
    assert known.sealed_pin_keys == {STAFF: b"sealed"}
    assert known.station_ids == frozenset({STATION})
    assert "kitchen_station" in caplog.text
    assert SECRET_VALUE not in caplog.text
    assert str(FUTURE) not in caplog.text
