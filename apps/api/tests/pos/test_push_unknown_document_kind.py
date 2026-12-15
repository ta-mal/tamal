"""TM-923: a row kind of `app.pos_push_documents` this API does not know (a migration landed
before the API) never breaks a push. Its id is held as `broken` (the server keeps the document as
it is and the push refuses that id), never skipped as if the server held nothing: a skipped id
would be written as new, over a document this API cannot read. Only the kind name is logged."""

import logging
from typing import Any
from uuid import UUID

from mermia_api.pos.push_store import load_documents

DEVICE = UUID("f9230000-0000-7000-8000-000000000001")
ORDER = UUID("f9230000-0000-7000-8000-0000000000a1")
FUTURE = UUID("f9230000-0000-7000-8000-0000000000d1")
ELSEWHERE = UUID("f9230000-0000-7000-8000-0000000000e1")
SECRET_VALUE = "row-data-that-must-not-be-logged"


class _Result:
    def __init__(self, rows: list[tuple[Any, ...]]) -> None:
        self._rows = rows

    def fetchall(self) -> list[tuple[Any, ...]]:
        return self._rows


class _Conn:
    def __init__(self, rows: list[tuple[Any, ...]]) -> None:
        self._rows = rows

    def execute(self, *_args: Any, **_kwargs: Any) -> _Result:
        return _Result(self._rows)


def test_unknown_kind_is_held_as_broken_and_only_its_name_is_logged(caplog: Any) -> None:
    conn = _Conn(
        [
            ("elsewhere", ELSEWHERE, None),
            ("kitchen_ticket", FUTURE, SECRET_VALUE),
        ]
    )
    with caplog.at_level(logging.WARNING):
        stored = load_documents(
            conn,  # type: ignore[arg-type]
            DEVICE,
            orders=[ORDER, FUTURE],
            shifts=[],
            cash_movements=[],
            pin_sessions=[],
        )
    assert stored.broken == frozenset({FUTURE})  # refused, not written over
    assert stored.elsewhere == frozenset({ELSEWHERE})
    assert stored.orders == {}
    assert "kitchen_ticket" in caplog.text
    assert SECRET_VALUE not in caplog.text
    assert str(FUTURE) not in caplog.text
