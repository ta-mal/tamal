"""#593: a connection that drops mid-request is a failure that goes away by itself: `503` with
`Retry-After` on the POS routes and the PIN token lookup, not a `500` (`pos_device.transient`).
The database tests drop a real connection (`tests/pos/test_pin_session_tokens_593_db.py`); this
covers psycopg's word for a statement sent on a connection already dropped."""

import psycopg

from mermia_api.v1.pos_device import transient


def test_a_statement_on_a_dropped_connection_is_transient() -> None:
    assert transient(psycopg.OperationalError("the connection is lost"))
    assert transient(
        psycopg.OperationalError(
            "consuming input failed: server closed the connection unexpectedly"
        )
    )
    assert not transient(psycopg.OperationalError("password authentication failed"))
